import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import type { ChatMessage } from '../../../entities/session';

const STORAGE_KEY = 'oria:session-history:v1';
const LEGACY_STORAGE_KEY = 'hermes.session-history.v1';
const CAPACITY = 30;
const SNAPSHOT_LIMIT = 450_000;
const SESSION_SNAPSHOT_LIMIT = 128_000;
const MESSAGE_LIMIT = 100;
const TEXT_LIMIT = 32_000;
const DATE_MARKER = '__oriaCoreHistoryDate';

const messagesBySession = new Map<string, ChatMessage[]>();
let snapshotOwner: Storage | null | undefined;
let writeTimer: ReturnType<typeof setTimeout> | undefined;

interface PrewarmRequest {
  controller: AbortController;
  superseded: boolean;
}

// Only active requests need a write fence; this cannot grow with session history.
const pendingRequests = new Map<string, Set<PrewarmRequest>>();

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isMessage(value: unknown): value is ChatMessage {
  return (
    record(value) &&
    typeof value.id === 'string' &&
    (value.role === 'user' || value.role === 'assistant') &&
    typeof value.content === 'string' &&
    value.timestamp instanceof Date &&
    Number.isFinite(value.timestamp.getTime()) &&
    (value.thinking === undefined ||
      (record(value.thinking) && typeof value.thinking.text === 'string')) &&
    ['planSteps', 'runBlocks', 'reactions', 'turnSegments'].every(
      (key) => value[key] === undefined || Array.isArray(value[key])
    ) &&
    (value.toolCall === undefined ||
      (record(value.toolCall) &&
        typeof value.toolCall.toolName === 'string' &&
        record(value.toolCall.input)))
  );
}

function remember(sessionId: string, messages: ChatMessage[]): void {
  messagesBySession.delete(sessionId);
  messagesBySession.set(sessionId, messages);
  if (messagesBySession.size > CAPACITY) {
    const oldest = messagesBySession.keys().next().value;
    if (oldest !== undefined) messagesBySession.delete(oldest);
  }
}

function restoreSnapshot(): void {
  const target = storage();
  if (snapshotOwner === target) return;
  // In-memory previews, delayed writes and pending fetches must belong to
  // the same storage area. A public session ID alone is not an identity.
  if (writeTimer !== undefined) clearTimeout(writeTimer);
  writeTimer = undefined;
  messagesBySession.clear();
  for (const requests of pendingRequests.values()) {
    for (const request of requests) request.superseded = true;
  }
  pendingRequests.clear();
  snapshotOwner = target;
  if (!target) return;
  try {
    const raw = readMigratedStorageItem(STORAGE_KEY, LEGACY_STORAGE_KEY, target);
    if (!raw || raw.length > SNAPSHOT_LIMIT) return;
    const envelope: unknown = JSON.parse(raw, (_key, value: unknown) => {
      if (
        record(value) &&
        Object.keys(value).length === 1 &&
        typeof value[DATE_MARKER] === 'string'
      ) {
        const date = new Date(value[DATE_MARKER]);
        return Number.isFinite(date.getTime()) ? date : undefined;
      }
      return value;
    });
    if (!record(envelope) || envelope.version !== 1 || !Array.isArray(envelope.sessions)) return;
    for (const entry of envelope.sessions.slice(-CAPACITY)) {
      if (
        !record(entry) ||
        typeof entry.id !== 'string' ||
        !Array.isArray(entry.messages) ||
        entry.messages.length > MESSAGE_LIMIT ||
        !entry.messages.every(isMessage)
      ) {
        continue;
      }
      remember(entry.id, entry.messages);
    }
  } catch {
    // Reload previews are optional; malformed data and blocked storage are misses.
  }
}

interface SnapshotBudget {
  remainingNodes: number;
  seen: WeakSet<object>;
}

/** Clone bounded metadata without retaining attachments or touching live messages. */
function snapshotValue(value: unknown, budget: SnapshotBudget, depth = 0): unknown {
  if (--budget.remainingNodes < 0 || depth > 12) return undefined;
  if (typeof value === 'string') {
    const text = value.replace(
      /data:[^\s;,]*;base64,[A-Za-z0-9+/=\r\n]+/gi,
      '[attachment omitted]'
    );
    if (text.length > 8_192 && /^[A-Za-z0-9+/=]+$/.test(text)) return '[attachment omitted]';
    return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;
  }
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? { [DATE_MARKER]: value.toISOString() } : undefined;
  }
  if (typeof value !== 'object' || budget.seen.has(value)) return undefined;
  budget.seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 256).map((item) => snapshotValue(item, budget, depth + 1));
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    if (/base64|^(?:blob|__proto__|prototype|constructor)$/i.test(key)) continue;
    const snapshot = snapshotValue(item, budget, depth + 1);
    if (snapshot !== undefined) result[key] = snapshot;
  }
  return result;
}

function persistSnapshot(): void {
  writeTimer = undefined;
  const target = snapshotOwner;
  if (!target || storage() !== target) return;
  try {
    const entries: Array<{ id: string; messages: unknown[] }> = [];
    let size = 100;
    // Favor recently read conversations when the reload snapshot reaches its bound.
    for (const [id, messages] of [...messagesBySession].reverse()) {
      if (id.length > 1_024) continue;
      const snapshots: unknown[] = [];
      const budget = { remainingNodes: 10_000, seen: new WeakSet<object>() };
      let sessionSize = 0;
      for (const message of messages.slice(-MESSAGE_LIMIT).reverse()) {
        const snapshot = snapshotValue(message, budget);
        if (snapshot === undefined) continue;
        const messageSize = JSON.stringify(snapshot).length;
        if (sessionSize + messageSize > SESSION_SNAPSHOT_LIMIT) break;
        snapshots.unshift(snapshot);
        sessionSize += messageSize;
      }
      // A non-empty history must never restore as a known-empty conversation.
      if (messages.length > 0 && snapshots.length === 0) continue;
      const entry = { id, messages: snapshots };
      const entrySize = JSON.stringify(entry).length + 1;
      if (size + entrySize > SNAPSHOT_LIMIT) continue;
      entries.unshift(entry);
      size += entrySize;
    }
    writeMigratedStorageItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, sessions: entries }),
      LEGACY_STORAGE_KEY,
      target
    );
  } catch {
    // Quota errors and unserializable metadata cannot interrupt session switching.
  }
}

export function getCachedSessionMessages(sessionId: string): ChatMessage[] | undefined {
  restoreSnapshot();
  const messages = messagesBySession.get(sessionId);
  if (messages !== undefined) remember(sessionId, messages);
  return messages;
}

export function setCachedSessionMessages(sessionId: string, messages: ChatMessage[]): void {
  restoreSnapshot();
  for (const request of pendingRequests.get(sessionId) ?? []) request.superseded = true;
  remember(sessionId, messages);
  // Coalesce streaming updates while keeping serialization off the click path.
  if (writeTimer === undefined) writeTimer = setTimeout(persistSnapshot, 150);
}

/** A public id can be rebound by a new catalog. Its prior preview must not follow it. */
export function forgetCachedSessionMessages(sessionId: string): void {
  restoreSnapshot();
  for (const request of pendingRequests.get(sessionId) ?? []) request.superseded = true;
  if (messagesBySession.delete(sessionId) && writeTimer === undefined)
    writeTimer = setTimeout(persistSnapshot, 150);
}

export function prewarmRecentSessions(
  sessionIds: readonly string[],
  fetcher: (sessionId: string, signal: AbortSignal) => Promise<ChatMessage[]>
): () => void {
  const owner = storage();
  const queue = [...new Set(sessionIds)].slice(0, 8);
  let cancelled = false;
  let cursor = 0;
  let cancelScheduled: (() => void) | undefined;
  const running = new Map<string, PrewarmRequest>();

  const forgetRequest = (id: string, request: PrewarmRequest) => {
    const pending = pendingRequests.get(id);
    pending?.delete(request);
    if (pending?.size === 0) pendingRequests.delete(id);
  };

  const schedule = () => {
    if (cancelled || cancelScheduled || cursor >= queue.length || running.size >= 2) return;
    const pump = () => {
      cancelScheduled = undefined;
      if (cancelled || owner !== storage()) return;
      while (running.size < 2 && cursor < queue.length) {
        const id = queue[cursor++];
        if (getCachedSessionMessages(id) !== undefined) continue;
        const request = { controller: new AbortController(), superseded: false };
        running.set(id, request);
        const pending = pendingRequests.get(id) ?? new Set<PrewarmRequest>();
        pending.add(request);
        pendingRequests.set(id, pending);
        void (async () => {
          try {
            const messages = await fetcher(id, request.controller.signal);
            if (
              !cancelled &&
              owner === storage() &&
              !request.controller.signal.aborted &&
              !request.superseded
            ) {
              setCachedSessionMessages(id, messages);
            }
          } catch {
            // Read-only prewarm may fail for ownership or availability reasons.
          } finally {
            running.delete(id);
            forgetRequest(id, request);
            schedule();
          }
        })();
      }
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(pump, { timeout: 1_000 });
      cancelScheduled = () => window.cancelIdleCallback?.(idleId);
    } else {
      const timer = setTimeout(pump, 150);
      cancelScheduled = () => clearTimeout(timer);
    }
  };

  schedule();
  return () => {
    cancelled = true;
    cancelScheduled?.();
    cancelScheduled = undefined;
    for (const [id, request] of running) {
      request.controller.abort();
      forgetRequest(id, request);
    }
    running.clear();
  };
}
