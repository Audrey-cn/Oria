import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import type { BotStreamMotionState } from '../model/botMotion';
import type { BotLanguage } from '../model/types';

const LIVE_STATES: readonly BotStreamMotionState[] = [
  'thinking',
  'executing',
  'awaiting-approval',
  'collaborating',
  'overnight',
  'previewing',
  'inspecting',
  'searching',
  'handoff',
];

const STATUS_TEXT: Partial<Record<BotStreamMotionState, Record<BotLanguage, string>>> = {
  thinking: { zh: '理一下思路…', en: 'Thinking…' },
  executing: { zh: '正在执行工具…', en: 'Running tools…' },
  'awaiting-approval': { zh: '等你确认…', en: 'Awaiting approval…' },
  collaborating: { zh: '正在与团队成员协作…', en: 'Collaborating with teammates…' },
  overnight: { zh: '过夜托管中…', en: 'Running overnight…' },
  previewing: { zh: '正在预览…', en: 'Previewing…' },
  inspecting: { zh: '正在查看…', en: 'Inspecting…' },
  searching: { zh: '正在检索…', en: 'Searching…' },
  handoff: { zh: '正在交接任务…', en: 'Handing off…' },
};

type OriaCoreToolBridge = Pick<ElectronAPI['oriaCore'], 'onEvent'>;
interface BotToolNameSource {
  names: Map<string, Map<string, string>>;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
  prune: (
    sessionId: string,
    activeToolIds: readonly string[] | undefined,
    running: boolean
  ) => void;
}
const toolNameSources = new WeakMap<OriaCoreToolBridge, BotToolNameSource>();
const emptySubscribe = () => () => {};
const emptySnapshot = () => 0;

/** One observer per bridge retains only live tools, including while surfaces are unmounted. */
function botToolNameSource(bridge: OriaCoreToolBridge): BotToolNameSource {
  const existing = toolNameSources.get(bridge);
  if (existing) return existing;
  const names = new Map<string, Map<string, string>>();
  const subscribers = new Set<() => void>();
  let version = 0;
  let unsubscribe: (() => void) | undefined;
  const detachWhenIdle = () => {
    if (!subscribers.size && !names.size) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  };
  const changed = () => {
    version += 1;
    subscribers.forEach((listener) => listener());
    detachWhenIdle();
  };
  const attach = () => {
    if (unsubscribe) return;
    try {
      unsubscribe = bridge.onEvent((event) => {
        const payload =
          event.payload && typeof event.payload === 'object'
            ? (event.payload as Record<string, unknown>)
            : {};
        const sessionId = event.session_id;
        if (!sessionId) return;
        // Child tool events can carry a parent envelope; they do not own its status.
        if (
          [payload.session_id, payload.sessionId].some(
            (owner) => typeof owner === 'string' && owner !== sessionId
          )
        )
          return;
        if (
          [
            'message.start',
            'message.complete',
            'turn.completed',
            'turn.error',
            'error',
            'host.runtime-exit',
          ].includes(event.type)
        ) {
          if (names.delete(sessionId)) changed();
          return;
        }
        if (event.type !== 'tool.start' && event.type !== 'tool.complete') return;
        const id = typeof payload.tool_id === 'string' ? payload.tool_id.trim() : '';
        if (!id) return;
        const current = names.get(sessionId);
        if (event.type === 'tool.complete') {
          if (!current?.delete(id)) return;
          if (!current.size) names.delete(sessionId);
          changed();
          return;
        }
        const rawName = payload.name ?? payload.tool_name ?? payload.toolName;
        const name = typeof rawName === 'string' ? rawName.trim() : '';
        if (!name || current?.get(id) === name) return;
        const next = current ?? new Map<string, string>();
        next.set(id, name);
        names.set(sessionId, next);
        changed();
      });
    } catch {
      // Naming is optional; the conversation controller owns bridge diagnostics and retry.
      unsubscribe = undefined;
    }
  };
  const source: BotToolNameSource = {
    names,
    getSnapshot: () => version,
    subscribe: (listener) => {
      subscribers.add(listener);
      attach();
      return () => {
        subscribers.delete(listener);
        detachWhenIdle();
      };
    },
    prune: (sessionId, activeToolIds, running) => {
      const current = names.get(sessionId);
      if (!current) return;
      const active = new Set(running ? activeToolIds : []);
      let removed = false;
      for (const id of current.keys()) {
        if (!active.has(id)) {
          current.delete(id);
          removed = true;
        }
      }
      if (!current.size) names.delete(sessionId);
      if (removed) changed();
    },
  };
  toolNameSources.set(bridge, source);
  return source;
}

/** Current names survive session switches, without hydrating completed tool history. */
export function useBotActiveToolName(
  sessionId: string | null | undefined,
  activeToolIds: readonly string[] | undefined,
  running: boolean
): string | null {
  const bridge = window.electronAPI?.oriaCore;
  const source =
    sessionId && typeof bridge?.onEvent === 'function' ? botToolNameSource(bridge) : null;
  useSyncExternalStore(
    source?.subscribe ?? emptySubscribe,
    source?.getSnapshot ?? emptySnapshot,
    emptySnapshot
  );
  useEffect(() => {
    if (sessionId) source?.prune(sessionId, activeToolIds, running);
  }, [source, sessionId, activeToolIds, running]);
  if (!running || !sessionId) return null;
  const names = source?.names.get(sessionId);
  for (const id of [...(activeToolIds ?? [])].reverse()) {
    const name = names?.get(id);
    if (name) return name;
  }
  return null;
}

/** Compact live strip above the composer, with zero height when idle. */
export function BotLiveStatusStrip({
  motionState,
  language,
  streamingReply = false,
  activeToolName,
  handoffTarget,
  icon,
  profile,
}: {
  motionState: BotStreamMotionState;
  language: BotLanguage;
  streamingReply?: boolean;
  activeToolName?: string | null;
  handoffTarget?: string | null;
  icon?: ReactNode;
  profile?: string | null;
}) {
  const active = LIVE_STATES.includes(motionState);
  const timed = active && motionState !== 'awaiting-approval' && motionState !== 'listening';
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!timed) return;
    setElapsed(0);
    const startedAt = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAt) / 1000)),
      1000
    );
    return () => window.clearInterval(timer);
  }, [timed]);
  if (!active || motionState === 'listening') return null;
  const tool = activeToolName?.trim();
  const target = handoffTarget?.trim();
  const isToolState = ['executing', 'previewing', 'inspecting', 'searching', 'handoff'].includes(
    motionState
  );
  const isWriting = !isToolState && timed && streamingReply;
  const text =
    motionState === 'handoff' && target
      ? language === 'zh'
        ? `正在交接给 ${target}…`
        : `Handing off to ${target}…`
      : isToolState && tool
        ? language === 'zh'
          ? `正在调用 ${tool}…`
          : `Running ${tool}…`
        : isWriting
          ? language === 'zh'
            ? '正在回复…'
            : 'Writing reply…'
          : STATUS_TEXT[motionState]?.[language];
  const mascotState = isToolState ? 'tool' : isWriting ? 'writing' : 'thinking';
  return (
    <div
      data-bot-live-status
      role="status"
      className="bot-live-strip"
      data-motion-state={motionState}
    >
      {icon ?? <OriaThinkingMascot profile={profile} state={mascotState} size={16} />}
      <span className="bot-live-strip-text">
        {text}
        {timed && <time aria-hidden="true"> · {elapsed}s</time>}
      </span>
    </div>
  );
}
