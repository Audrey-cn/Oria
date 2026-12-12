import {
  completeBotTaskLeaseIfActive,
  getBotPermissionPolicy,
  markBotTaskLeaseInUse,
  subscribeBotPermissionPolicies,
  type BotFullAccessLease,
} from './botPermissionPolicy';
import {
  botLeaseRecovery,
  forgetBotLeaseTarget,
  trackBotLeaseTarget,
} from './botPermissionRuntime';
import type { BotBackendConfig } from './botBackendConfig';
import type { CliAgentBotApi, CliAgentEvent } from '../../../types/electron-api-features';
import type { BotAttachment } from './botAttachments';
import type { BotMessage } from './types';

type CliEngine = 'codex-cli' | 'claude-code';
export interface CliBotThread {
  messages: BotMessage[];
  running: boolean;
  stopping: boolean;
  error: string | null;
  runId: string | null;
  engine: CliEngine | null;
  profile: string | null;
}
interface ActiveRun {
  bridge: CliAgentBotApi;
  botKey?: string;
  lease?: BotFullAccessLease;
  leasedRunId?: string;
  workspaceWrite?: boolean;
  engine: CliEngine;
  assistantId: string;
  runId: string | null;
  stopped: boolean;
  settled: boolean;
  queued: CliAgentEvent[];
  ready: Promise<void>;
  started: () => void;
  finished: Promise<void>;
  finish: () => void;
  stopRequest?: Promise<boolean>;
  timer?: ReturnType<typeof setTimeout>;
}
interface SendInput {
  botKey?: string;
  profile: string | null;
  text: string;
  backend: BotBackendConfig & { engine: CliEngine };
  attachments?: readonly BotAttachment[];
}

const STORAGE_KEY = 'new-cc-cli-bot-transcripts:v1';
const MAX_BYTES = 512 * 1024;
const threads = new Map<string, CliBotThread>();
const runs = new Map<string, ActiveRun>();
const pendingStarts = new Map<string, { profile: string | null }>();
const listeners = new Set<(threadId: string) => void>();
const removingProfiles = new Set<string | null>();
let restored = false;
let bridgeSubscription: (() => void) | undefined;
let counter = 0;
const emptyThread = (): CliBotThread => ({
  messages: [],
  running: false,
  stopping: false,
  error: null,
  runId: null,
  engine: null,
  profile: null,
});
const failure = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** Bound the durable record, including JSON escaping and non-ASCII text. */
function bounded(thread: CliBotThread) {
  const saved = {
    profile: thread.profile,
    engine: thread.engine,
    messages: thread.messages.slice(-200),
  };
  const bytes = () => new TextEncoder().encode(JSON.stringify(saved)).length;
  while (saved.messages.length > 1 && bytes() > MAX_BYTES) saved.messages.shift();
  if (saved.messages.length && bytes() > MAX_BYTES) {
    const message = saved.messages[0];
    let low = 0;
    let high = message.text.length;
    while (low < high) {
      const length = Math.ceil((low + high) / 2);
      saved.messages[0] = { ...message, text: message.text.slice(-length) };
      if (bytes() > MAX_BYTES) high = length - 1;
      else low = length;
    }
    saved.messages[0] = { ...message, text: low ? message.text.slice(-low) : '' };
  }
  return saved;
}
function restore() {
  if (restored) return;
  restored = true;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const [id, value] of Object.entries(parsed)) {
      if (!id.startsWith('cli-bot:') || !value || typeof value !== 'object') continue;
      const entry = value as Record<string, unknown>;
      if (!Array.isArray(entry.messages)) continue;
      const messages: BotMessage[] = entry.messages.flatMap((item: unknown) => {
        if (!item || typeof item !== 'object') return [];
        const message = item as Record<string, unknown>;
        if (
          typeof message.id !== 'string' ||
          typeof message.text !== 'string' ||
          !['user', 'assistant', 'system'].includes(String(message.role))
        )
          return [];
        return [
          {
            id: message.id,
            role: message.role as BotMessage['role'],
            text: message.text,
            pending: false,
            ...(message.kind === 'context-archive' ? { kind: 'context-archive' as const } : {}),
            ...(typeof message.timestamp === 'string' ? { timestamp: message.timestamp } : {}),
          },
        ];
      });
      const thread: CliBotThread = {
        ...emptyThread(),
        messages,
        profile: typeof entry.profile === 'string' ? entry.profile : null,
        engine:
          entry.engine === 'codex-cli' || entry.engine === 'claude-code' ? entry.engine : null,
      };
      threads.set(id, { ...thread, messages: bounded(thread).messages });
    }
  } catch {
    /* Storage may be unavailable, corrupt, or over quota. */
  }
}
function persist() {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(Object.fromEntries([...threads].map(([id, thread]) => [id, bounded(thread)])))
    );
  } catch {
    /* A storage failure must not stop a live CLI process. */
  }
}
function publish(id: string, thread: CliBotThread) {
  threads.set(id, thread);
  persist();
  listeners.forEach((listener) => listener(id));
}
function getThread(id: string): CliBotThread {
  restore();
  return threads.get(id) ?? emptyThread();
}
function settle(id: string, run: ActiveRun, error: string | null = null) {
  if (run.settled) return;
  run.settled = true;
  if (run.leasedRunId) forgetBotLeaseTarget('cli', run.leasedRunId);
  clearTimeout(run.timer);
  if (runs.get(id) === run) {
    runs.delete(id);
    if (run.botKey && run.lease?.mode === 'until-task-end') {
      const { lease } = getBotPermissionPolicy(run.botKey);
      if (lease?.mode === 'until-task-end' && lease.grantedAt === run.lease.grantedAt)
        completeBotTaskLeaseIfActive(run.botKey);
    }
    const thread = getThread(id);
    publish(id, {
      ...thread,
      running: false,
      stopping: false,
      runId: null,
      error,
      messages: thread.messages.map((message) =>
        message.id === run.assistantId ? { ...message, pending: false } : message
      ),
    });
  }
  run.finish();
}
function receive(event: CliAgentEvent) {
  const run = runs.get(event.sessionKey);
  if (!run || run.settled || event.engine !== run.engine) return;
  if (!run.runId) {
    run.queued.push(event);
    return;
  }
  if (event.runId !== run.runId) return;
  const id = event.sessionKey;
  if (event.type === 'done') settle(id, run);
  else if (event.type === 'error')
    settle(id, run, event.error || event.text || 'CLI Bot execution failed. / CLI Bot 执行失败。');
  else if (event.type === 'delta' && event.text) {
    const thread = getThread(id);
    const existing = thread.messages.some((message) => message.id === run.assistantId);
    publish(id, {
      ...thread,
      messages: existing
        ? thread.messages.map((message) =>
            message.id === run.assistantId
              ? { ...message, text: message.text + event.text }
              : message
          )
        : [
            ...thread.messages,
            { id: run.assistantId, role: 'assistant', text: event.text, pending: true },
          ],
    });
  }
}
function subscribeToBridge(): CliAgentBotApi | undefined {
  const bridge = typeof window !== 'undefined' ? window.electronAPI?.cliAgentBot : undefined;
  if (!bridge?.run || !bridge.cancel || !bridge.onEvent) return undefined;
  if (!bridgeSubscription) bridgeSubscription = bridge.onEvent(receive);
  return bridge;
}
function promptWithHistory(messages: BotMessage[], text: string) {
  const boundary = messages.findLastIndex((message) => message.kind === 'context-archive');
  const history = messages
    .slice(Math.max(boundary + 1, messages.length - 12))
    .map(({ role, text }) => JSON.stringify({ role, text }));
  while (history.length && history.join('\n').length > 24_000) history.shift();
  return history.length
    ? `Previous conversation turns (JSON records):\n<conversation-history>\n${history.join('\n')}\n</conversation-history>\n\nNew user message:\n${text}`
    : text;
}
async function send(id: string, input: SendInput): Promise<boolean> {
  if (runs.has(id) || pendingStarts.has(id) || removingProfiles.has(input.profile)) return false;
  if (input.botKey) {
    // Stop can arrive during permission recovery, before a process or run ID exists.
    const start = { profile: input.profile };
    pendingStarts.set(id, start);
    try {
      await botLeaseRecovery;
      if (pendingStarts.get(id) !== start) return false;
    } finally {
      if (pendingStarts.get(id) === start) pendingStarts.delete(id);
    }
  }
  const previous = getThread(id);
  if (input.attachments?.length) {
    publish(id, {
      ...previous,
      error:
        'CLI Bots do not support attachments yet. Remove attachments to send. / CLI Bot 暂不支持附件，请移除附件后发送。',
    });
    return false;
  }
  if (!input.text.trim()) return false;
  let bridge: CliAgentBotApi | undefined;
  try {
    bridge = subscribeToBridge();
  } catch (cause) {
    publish(id, { ...previous, error: failure(cause) });
    return false;
  }
  if (!bridge) {
    publish(id, {
      ...previous,
      error: 'CLI Bot bridge unavailable. Restart the app. / CLI Bot 桥接不可用，请重启应用。',
    });
    return false;
  }
  const policy = input.botKey ? getBotPermissionPolicy(input.botKey) : null;
  const lease = policy?.lease ?? undefined;
  const permissionMode =
    policy?.posture === 'supervised' ? 'read-only' : input.backend.permissionMode;
  const ready = deferred();
  const finished = deferred();
  const token = `${Date.now()}:${++counter}`;
  const run: ActiveRun = {
    bridge,
    botKey: input.botKey,
    lease,
    leasedRunId: lease ? crypto.randomUUID() : undefined,
    workspaceWrite: !!input.backend.cwd && permissionMode !== 'read-only',
    engine: input.backend.engine,
    assistantId: `cli:${token}`,
    runId: null,
    stopped: false,
    settled: false,
    queued: [],
    ready: ready.promise,
    started: ready.resolve,
    finished: finished.promise,
    finish: finished.resolve,
  };
  runs.set(id, run);
  if (run.botKey) markBotTaskLeaseInUse(run.botKey);
  publish(id, {
    ...previous,
    profile: input.profile,
    engine: run.engine,
    running: true,
    stopping: false,
    error: null,
    runId: null,
    messages: [...previous.messages, { id: `local:${token}`, role: 'user', text: input.text }],
  });
  try {
    if (run.stopped) {
      settle(id, run);
      return false;
    }
    const runInput = {
      engine: run.engine,
      prompt: promptWithHistory(previous.messages, input.text),
      sessionKey: id,
      cwd: input.backend.cwd,
      permissionMode,
      ...(lease &&
        run.leasedRunId && {
          permissionLease:
            lease.mode === 'ttl'
              ? { ...lease, runId: run.leasedRunId }
              : { mode: lease.mode, runId: run.leasedRunId },
        }),
      ...(!policy && input.backend.permissionPosture
        ? { permissionPosture: input.backend.permissionPosture }
        : {}),
    };
    if (run.botKey && run.leasedRunId)
      trackBotLeaseTarget({ engine: 'cli', botKey: run.botKey, id: run.leasedRunId });
    const receipt = await bridge.run(runInput);
    if (!receipt.ok) {
      settle(id, run, receipt.error);
      return false;
    }
    run.runId = receipt.runId;
    if (run.settled) {
      // A pending invoke can resolve after the stop timeout. Still cancel that process.
      if (run.stopped) await bridge.cancel(receipt.runId);
      return false;
    }
    publish(id, { ...getThread(id), runId: receipt.runId });
    run.queued.splice(0).forEach(receive);
    return !run.stopped;
  } catch (cause) {
    settle(id, run, failure(cause));
    return false;
  } finally {
    run.started();
  }
}
async function stop(id: string): Promise<boolean> {
  if (pendingStarts.delete(id)) return true;
  const run = runs.get(id);
  if (!run) return true;
  if (run.stopRequest) return run.stopRequest;
  run.stopped = true;
  publish(id, { ...getThread(id), stopping: true, error: null });
  run.timer = setTimeout(
    () =>
      settle(
        id,
        run,
        'CLI Bot stop timeout; exit was not confirmed. / CLI Bot 停止超时，尚未确认进程退出。'
      ),
    5000
  );
  const request = (async () => {
    try {
      if (!run.runId && !run.leasedRunId) await Promise.race([run.ready, run.finished]);
      const runId = run.runId ?? run.leasedRunId;
      if (run.settled || !runId) return true;
      const receipt = await Promise.race([run.bridge.cancel(runId), run.finished.then(() => null)]);
      if (receipt && !receipt.ok)
        throw new Error('CLI Bot cancel request rejected. / CLI Bot 取消请求被拒绝，请重试停止。');
      return true;
    } catch (cause) {
      if (!run.settled) {
        clearTimeout(run.timer);
        run.stopped = false;
        publish(id, { ...getThread(id), stopping: false, error: failure(cause) });
      }
      return false;
    }
  })();
  run.stopRequest = request;
  const accepted = await request;
  if (!accepted) run.stopRequest = undefined;
  return accepted;
}
subscribeBotPermissionPolicies(() => {
  for (const [id, run] of runs) {
    if (!run.botKey || run.stopped) continue;
    const { posture, lease } = getBotPermissionPolicy(run.botKey);
    const sameLease =
      run.lease?.mode === 'ttl'
        ? lease?.mode === 'ttl' && lease.expiresAt === run.lease.expiresAt
        : run.lease?.mode === 'until-task-end' &&
          lease?.mode === 'until-task-end' &&
          lease.grantedAt === run.lease.grantedAt;
    // CLI sandbox and approval flags are fixed for the lifetime of the process.
    if (run.lease ? !sameLease : posture === 'supervised' && run.workspaceWrite) void stop(id);
  }
});

function archiveContext(id: string, divider: BotMessage) {
  const thread = getThread(id);
  if (runs.has(id) || pendingStarts.has(id)) return false;
  if (thread.messages.at(-1)?.kind !== 'context-archive')
    publish(id, { ...thread, error: null, messages: [...thread.messages, divider] });
  return true;
}

function clear(id: string) {
  restore();
  if (runs.has(id) || pendingStarts.has(id)) return;
  threads.delete(id);
  persist();
  listeners.forEach((listener) => listener(id));
}
async function removeProfile(profile: string | null): Promise<boolean> {
  restore();
  if (removingProfiles.has(profile)) return false;
  removingProfiles.add(profile);
  try {
    for (const [id, start] of pendingStarts) {
      if (start.profile === profile) pendingStarts.delete(id);
    }
    const ids = [...threads].filter(([, thread]) => thread.profile === profile).map(([id]) => id);
    for (const id of ids) {
      const run = runs.get(id);
      if (run && !(await stop(id))) return false;
      if (run) await run.finished;
    }
    ids.forEach(clear);
    return true;
  } finally {
    removingProfiles.delete(profile);
  }
}

export const cliBotRuntime = {
  subscribe(listener: (threadId: string) => void) {
    restore();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getThread,
  send,
  stop,
  archiveContext,
  clear,
  removeProfile,
};

/** Dispose renderer-owned resources without deleting durable transcripts. */
export function resetCliBotRuntime() {
  bridgeSubscription?.();
  bridgeSubscription = undefined;
  for (const run of runs.values()) {
    clearTimeout(run.timer);
    run.settled = true;
    run.started();
    run.finish();
  }
  runs.clear();
  pendingStarts.clear();
  threads.clear();
  listeners.clear();
  removingProfiles.clear();
  restored = false;
}
