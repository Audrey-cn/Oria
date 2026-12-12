import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  dismissCompanionPip,
  getCompanionPipState,
  subscribeCompanionPipState,
} from '@/shared/events/companionPipState';

export interface WorkspaceTakeoverState {
  active: boolean;
  source: 'browser' | 'cua-desktop' | null;
  targetLabel: string;
  actionLabel?: string;
  cursor?: { x: number; y: number } | null;
  thumbnailDataUrl?: string;
  url?: string;
  frameUrl?: string;
  activityId?: string;
  endpointKey?: string;
  title?: string;
  manual?: boolean;
  running?: boolean;
}

type Activity = Partial<BrowserAgentActivityEvent> & {
  active?: boolean;
  aiActive?: boolean;
  label?: string;
  actionLabel?: string;
  targetLabel?: string;
  x?: number;
  y?: number;
  thumbnailDataUrl?: string;
};

const idle: WorkspaceTakeoverState = { active: false, source: null, targetLabel: '' };

function updateActivity(
  previous: WorkspaceTakeoverState,
  source: NonNullable<WorkspaceTakeoverState['source']>,
  event: Activity
): WorkspaceTakeoverState {
  const active =
    event.active ??
    event.aiActive ??
    (event.phase && event.phase === 'running' && event.controlOwner !== 'user');
  if (active === false) return idle;
  if (!active && !previous.active) return previous;
  return {
    ...previous,
    active: true,
    source,
    activityId: event.id ?? previous.activityId,
    targetLabel: event.targetLabel || event.url || previous.targetLabel,
    actionLabel: event.label ?? event.actionLabel ?? event.tool ?? previous.actionLabel,
    url: event.url ?? previous.url,
    cursor:
      typeof event.x === 'number' && typeof event.y === 'number'
        ? { x: event.x, y: event.y }
        : previous.cursor,
    thumbnailDataUrl: event.thumbnailDataUrl ?? previous.thumbnailDataUrl,
  };
}

export function useWorkspaceTakeover() {
  const [browser, setBrowser] = useState(idle);
  const [computerUse, setComputerUse] = useState(idle);
  const [pythonDesktop, setPythonDesktop] = useState(idle);
  const companion = useSyncExternalStore(subscribeCompanionPipState, getCompanionPipState);
  const [stoppedCompanion, setStoppedCompanion] = useState<typeof companion>();
  const [autoPipEnabled, setAutoPipEnabled] = useState(() => {
    try {
      return readMigratedStorageItem('oria:auto-pip-enabled', 'newcc:auto-pip-enabled') !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      writeMigratedStorageItem(
        'oria:auto-pip-enabled',
        String(autoPipEnabled),
        'newcc:auto-pip-enabled'
      );
    } catch {
      /* Storage may be unavailable. */
    }
  }, [autoPipEnabled]);

  useEffect(() => {
    const receiveBrowser = (event: Activity) =>
      setBrowser((previous) => updateActivity(previous, 'browser', event));
    const api = window.electronAPI;
    const unsubscribe = api?.browser?.onAgentActivity?.(receiveBrowser);
    const offComputerUse = api?.computerUse?.onStateChanged?.((state) => {
      // Browser runtime activity already arrives on its dedicated stream.
      if (!state.isActive || ('source' in state && state.source === 'browser')) {
        setComputerUse(idle);
        return;
      }
      setComputerUse({
        active: true,
        source: 'cua-desktop',
        targetLabel: 'Computer Use',
        actionLabel: state.action ?? undefined,
        thumbnailDataUrl: state.screenshotUrl ?? undefined,
        activityId: `computer-use:${state.startedAt}`,
      });
    });
    const activeTools = new Map<
      string,
      {
        sessionId: string;
        generation: number | undefined;
        state: WorkspaceTakeoverState;
      }
    >();
    const offOriaCore = api?.oriaCore?.onEvent?.((event) => {
      const generation =
        'execution_generation' in event && typeof event.execution_generation === 'number'
          ? event.execution_generation
          : undefined;
      const sessionId = event.session_id;
      if (event.type === 'host.runtime-exit') {
        activeTools.clear();
      } else if (!sessionId) {
        return;
      } else if (
        ['message.complete', 'turn.complete', 'turn.completed', 'turn.error', 'error'].includes(
          event.type
        )
      ) {
        for (const [id, tool] of activeTools) {
          if (
            tool.sessionId === sessionId &&
            (generation === undefined || tool.generation === generation)
          )
            activeTools.delete(id);
        }
      } else if (event.type === 'tool.start' || event.type === 'tool.complete') {
        const payload = event.payload as { name?: unknown; tool_id?: unknown } | undefined;
        if (typeof payload?.name !== 'string' || typeof payload.tool_id !== 'string') return;
        const name = payload.name;
        if (name !== 'computer_use' && !name.startsWith('computer_use_')) return;
        const id = JSON.stringify([sessionId, generation, payload.tool_id]);
        if (event.type === 'tool.start') {
          activeTools.set(id, {
            sessionId,
            generation: generation,
            state: {
              active: true,
              source: 'cua-desktop',
              targetLabel: 'Computer Use',
              actionLabel: name,
              activityId: id,
            },
          });
        } else {
          activeTools.delete(id);
        }
      } else {
        return;
      }
      setPythonDesktop(Array.from(activeTools.values()).at(-1)?.state ?? idle);
    });
    return () => {
      unsubscribe?.();
      offComputerUse?.();
      offOriaCore?.();
    };
  }, []);

  useEffect(() => {
    const capture = window.electronAPI?.browser?.captureScreenshot;
    if (!browser.active || !autoPipEnabled || !capture) return;
    let disposed = false;
    let timer: number;
    async function poll() {
      try {
        const result = await capture!({ url: browser.url ?? '', purpose: 'thumbnail' });
        if (!disposed && result.ok && result.imageDataUrl) {
          setBrowser((previous) =>
            previous.active
              ? {
                  ...previous,
                  thumbnailDataUrl: result.imageDataUrl,
                  frameUrl: result.url,
                  targetLabel: previous.targetLabel || result.url,
                }
              : previous
          );
        }
      } catch {
        /* A navigating tab can temporarily have no frame. */
      }
      if (!disposed) timer = window.setTimeout(poll, 1500);
    }
    void poll();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [browser.active, browser.url, autoPipEnabled]);

  const companionVisible = companion.active && companion !== stoppedCompanion;
  const state: WorkspaceTakeoverState =
    companionVisible && (companion.manual || !browser.active)
      ? { ...companion, source: 'cua-desktop' }
      : browser.active
        ? browser
        : pythonDesktop.active
          ? pythonDesktop
          : computerUse.active
            ? computerUse
            : idle;
  // A stop receipt may arrive after another activity has taken the foreground.
  const clear = useCallback(() => {
    if (state.source === 'browser') {
      setBrowser((current) => (current.activityId === state.activityId ? idle : current));
    } else if (state.endpointKey && companion.active) {
      setStoppedCompanion(companion);
      if (companion.manual) dismissCompanionPip(companion);
    } else {
      setPythonDesktop((current) => (current.activityId === state.activityId ? idle : current));
      setComputerUse((current) => (current.activityId === state.activityId ? idle : current));
    }
  }, [state.source, state.endpointKey, state.activityId, companion]);
  return { ...state, autoPipEnabled, setAutoPipEnabled, clear };
}
