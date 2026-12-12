import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  botProfileKey,
  cancelChiefBotFocus,
  cancelChiefPrompt,
  desktopCompanionAppearance,
  focusChiefBot,
  getBotAppearance,
  getChiefCompanionState,
  isChiefPromptReady,
  selectCompanionTarget,
  submitChiefPrompt,
  subscribeBotAppearance,
  subscribeChiefCompanion,
  type BotShellProps,
} from '../../bot-shell';
import type { MissionControlState } from './useMissionControlState';
import {
  type CompanionChiefPrompt,
  type CompanionEngineStatus,
  type CompanionMissionOutcome,
  type CompanionMissionRequest,
  type CompanionMissionSnapshot,
} from '../../../../electron/shared/companion';
import { useAppStore } from '../../../stores/useAppStore';
import { resolveAppearanceAccentPreset } from '../../../shared/settings-schema';
import './companion-motion.css';

function botApprovalItemId(kind: 'bot' | 'group', origin: string, approvalId: string): string {
  return `${kind}-approval:${origin}:${approvalId}`;
}

async function handleMissionAction(
  action: CompanionMissionRequest,
  state: MissionControlState
): Promise<CompanionMissionOutcome> {
  const chief = getChiefCompanionState();
  const botApproval = chief?.pendingApprovals?.find(
    ({ id, kind, origin }) =>
      action.itemId === botApprovalItemId(kind, origin, id) &&
      action.sessionId === chief.activeTargetSessionId &&
      action.approvalId === id
  );
  if (botApproval) {
    if (action.action === 'inspect') return 'succeeded';
    const choice = action.action === 'approve' ? 'once' : 'deny';
    if (!botApproval.choices.includes(choice) || (botApproval.summary?.length ?? 0) > 4096)
      return 'stale';
    if ((await botApproval.respond(choice)) === true) return 'succeeded';
    // Direct Bot responses return false for expired or already resolved items.
    // Group controllers also use false for a temporarily unavailable room.
    return botApproval.kind === 'bot' ? 'stale' : 'failed';
  }
  const item = action.approvalId
    ? state.needsReview.find(
        (i) =>
          i.kind === 'approval' &&
          i.id === action.itemId &&
          i.id === `approval:${action.approvalId}` &&
          i.sessionId === action.sessionId
      )
    : state.delivered.find((i) => i.id === action.itemId && i.sessionId === action.sessionId);
  if (!item) return 'stale';
  if (action.action === 'inspect') {
    if (item.openArtifact) {
      try {
        await item.openArtifact();
        return 'succeeded';
      } catch {
        // The artifact may have moved. Its verified source is still useful.
      }
    }
    if (!item.inspect) return 'failed';
    await item.inspect();
    return 'succeeded';
  }
  if (item.kind !== 'approval' || (item.summary?.length ?? 0) > 4096) return 'stale';
  const decide = action.action === 'approve' ? item.approve : item.reject;
  if (!decide) return 'stale';
  return (await decide()) ?? 'failed';
}

export function useCompanionBridge(
  state: MissionControlState,
  enabled: boolean,
  reduceMotion: boolean,
  engineStatus?: CompanionEngineStatus,
  openBotTarget?: (target: NonNullable<BotShellProps['pendingBotTarget']>) => void
) {
  const brandTheme = useAppStore((store) => store.settings.brandTheme);
  const accentPreset = useAppStore((store) => resolveAppearanceAccentPreset(store.settings));
  const textContrast = useAppStore((store) => store.settings.textContrast ?? 'high');
  const surfaceMaterial = useAppStore((store) => store.settings.surfaceMaterial ?? 'matte');
  const current = useRef(state);
  current.current = state;
  const openBotTargetRef = useRef(openBotTarget);
  openBotTargetRef.current = openBotTarget;
  const [active, setActive] = useState(false);
  const [appearanceVersion, setAppearanceVersion] = useState(0);
  const chief = useSyncExternalStore(subscribeChiefCompanion, getChiefCompanionState);
  useEffect(() => subscribeBotAppearance(() => setAppearanceVersion((v) => v + 1)), []);
  useEffect(() => {
    const api = window.electronAPI?.companion;
    if (!api || api.surface !== 'main') return;
    const offRestoreMode = api.onRestoreMode?.((mode, target) => {
      cancelChiefBotFocus();
      if (mode !== 'bots') return;
      if (!target) {
        focusChiefBot();
        return;
      }
      openBotTargetRef.current?.({
        ...(target.kind === 'group'
          ? { groupId: target.roomId }
          : { botId: botProfileKey(target.profileId) }),
        drawerTab: 'chat',
      });
    });
    const offTarget = api.onTargetSelected?.(selectCompanionTarget);
    type Request = {
      controller: AbortController;
      target: CompanionChiefPrompt['target'];
      submission?: Promise<boolean>;
    };
    const requests = new Map<string, Request>();
    const offPrompt = api.onChiefPrompt?.(({ id, ...prompt }) => {
      const request: Request = {
        controller: new AbortController(),
        target: prompt.target,
      };
      requests.set(id, request);
      void (async () => {
        if (!isChiefPromptReady()) {
          await api.ackChiefPrompt(id, 'unavailable');
          return;
        }
        if (!(await api.ackChiefPrompt(id, 'claim')) || request.controller.signal.aborted) return;
        request.submission = submitChiefPrompt(prompt, request.controller.signal).catch(
          () => false
        );
        const accepted = await request.submission;
        if (!request.controller.signal.aborted)
          await api.ackChiefPrompt(id, accepted ? 'submitted' : 'failed');
      })()
        .catch(() => {})
        .finally(() => requests.delete(id));
    });
    const offCancel = api.onCancelChiefPrompt?.(({ id, sessionId, target }) => {
      const request = id ? requests.get(id) : undefined;
      if (!request) {
        void cancelChiefPrompt(sessionId, target);
        return;
      }
      request.controller.abort();
      // If submission has already started, wait for admission before interrupting.
      void request.submission?.then((accepted) => {
        if (accepted) return cancelChiefPrompt(undefined, request.target ?? target);
      });
    });
    let ready: boolean | undefined;
    const syncReady = () => {
      const next = isChiefPromptReady();
      if (ready === next) return;
      ready = next;
      void api.setChiefRelayReady?.(next).catch(() => {});
    };
    const offChief = subscribeChiefCompanion(syncReady);
    syncReady();
    return () => {
      offRestoreMode?.();
      offPrompt?.();
      offTarget?.();
      offCancel?.();
      for (const { controller } of requests.values()) controller.abort();
      offChief();
      void api.setChiefRelayReady?.(false).catch(() => {});
    };
  }, []);
  useEffect(() => {
    const api = window.electronAPI?.companion;
    if (!api || api.surface !== 'main') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let animatedHero: HTMLElement | undefined;
    const clear = () => {
      animatedHero?.classList.remove('oria-home-dive-arrival');
      animatedHero = undefined;
      if (timer) clearTimeout(timer);
    };
    const offCollapse = api.onGenieCollapse(() => {
      setActive(true);
      clear();
    });
    const offDive = api.onHomeDive(() => {
      clear();
      if (reduceMotion) return;
      const hero = document.querySelector<HTMLElement>('.bot-card--hero .bot-orb--hero');
      if (!hero?.getClientRects().length) return;
      animatedHero = hero;
      void hero.offsetWidth;
      hero.classList.add('oria-home-dive-arrival');
      timer = setTimeout(clear, 500);
    });
    const offApproval = api.onApprovalAction((action) => {
      // Claim first so an expired or replayed IPC event cannot run a decision.
      void (async () => {
        if (!(await api.ackMissionAction(action.requestId, 'claim'))) return;
        const outcome = await handleMissionAction(action, current.current).catch(
          () => 'failed' as const
        );
        await api.ackMissionAction(action.requestId, outcome);
      })().catch(() => {
        // The owning process expires the request and blocks uncertain resubmissions.
      });
    });
    return () => {
      offCollapse();
      offDive();
      offApproval();
      clear();
    };
  }, [reduceMotion]);
  const serialized = JSON.stringify({
    running: state.inProgress.map(({ id, title, summary }) => ({
      id,
      title: title.slice(0, 512),
      detail: summary?.slice(0, 4096) || undefined,
      status: 'running' as const,
    })),
    approvals: state.needsReview
      .filter((i) => i.kind === 'approval')
      .map(({ id, title, summary, sessionId, approve, reject }) => ({
        id,
        sessionId,
        decisions:
          (summary?.length ?? 0) > 4096
            ? []
            : [...(approve ? ['approve'] : []), ...(reject ? ['reject'] : [])],
        title: title.slice(0, 512),
        detail: summary?.slice(0, 4096) || undefined,
        status: 'pending-approval' as const,
        approvalId: id.slice('approval:'.length),
        restoreMode: 'workbench' as const,
      })),
    delivered: state.delivered.map(({ id, title, summary, sessionId }) => ({
      id,
      sessionId,
      restoreMode: 'workbench',
      title: title.slice(0, 512),
      detail: summary?.slice(0, 4096) || undefined,
      status: 'delivered' as const,
    })),
  });
  useLayoutEffect(() => {
    const api = window.electronAPI?.companion;
    if (!api || api.surface !== 'main') return;
    const items = JSON.parse(serialized) as {
      running: CompanionMissionSnapshot['items'];
      approvals: CompanionMissionSnapshot['items'];
      delivered: CompanionMissionSnapshot['items'];
    };
    const bot = getBotAppearance(null);
    const botApprovals: CompanionMissionSnapshot['items'] = (chief?.pendingApprovals ?? []).map(
      ({ id, kind, title, summary, origin, choices }) => ({
        id: botApprovalItemId(kind, origin, id),
        sessionId: chief?.activeTargetSessionId,
        decisions:
          (summary?.length ?? 0) > 4096
            ? []
            : choices.map((choice) =>
                choice === 'once' ? ('approve' as const) : ('reject' as const)
              ),
        title: title.slice(0, 512),
        detail: summary?.slice(0, 4096) || undefined,
        status: 'pending-approval',
        approvalId: id,
        restoreMode: 'bots',
      })
    );
    const approvals = [...botApprovals, ...items.approvals];
    void api
      .updateMissionState({
        theme: { brandTheme, accentPreset, textContrast, surfaceMaterial, reduceMotion },
        runningCount: items.running.length,
        pendingApprovalCount: approvals.length,
        deliveredCount: items.delivered.length,
        items: [...approvals, ...items.running, ...items.delivered].slice(0, 500),
        chiefBotAppearance: desktopCompanionAppearance(bot),
        engineStatus,
        chiefSessionId: chief?.sessionId,
        chiefConversation: chief?.conversation ?? [],
        chiefTurnState: chief?.turnState ?? { status: 'idle' },
        targets: chief?.targets,
        activeTargetId: chief?.activeTargetId,
        activeTargetSessionId: chief?.activeTargetSessionId,
        activeTargetConversation: chief?.activeTargetConversation,
        activeTargetTurnState: chief?.activeTargetTurnState,
      })
      .catch(() => {});
  }, [
    serialized,
    enabled,
    active,
    appearanceVersion,
    engineStatus,
    chief,
    brandTheme,
    accentPreset,
    textContrast,
    surfaceMaterial,
    reduceMotion,
  ]);
}
