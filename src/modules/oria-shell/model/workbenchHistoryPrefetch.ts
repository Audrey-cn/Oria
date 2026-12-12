import type { OriaCoreSessionView } from './types';

type CoreApi = Window['electronAPI']['oriaCore'];
type Page = Awaited<ReturnType<NonNullable<CoreApi['prefetchHistoryWindow']>>>;
const reads = new WeakMap<CoreApi, Map<string, Promise<Page | undefined>>>();

export function invalidateWorkbenchHistoryPrefetch(api: CoreApi) {
  reads.delete(api);
}

export function workbenchHistoryKey(session: OriaCoreSessionView) {
  return JSON.stringify([
    session.sessionId,
    session.profile,
    session.storedSessionId,
    session.updatedAt,
  ]);
}

// Share only pending, read-only IPCs in the same renderer. A focus refresh or
// retry must see a fresh page, and foreground reads still require activation.
export function prefetchWorkbenchHistory(
  api: CoreApi,
  sessionId: string,
  key: string
): Promise<Page | undefined> | undefined {
  if (!api.prefetchHistoryWindow) return;
  const pending = reads.get(api) ?? new Map<string, Promise<Page | undefined>>();
  reads.set(api, pending);
  const existing = pending.get(key);
  if (existing) return existing;

  // Match the welcome evidence deadline so a stalled IPC cannot monopolize a
  // warmup batch or be reused indefinitely on subsequent focus events.
  let timeout: ReturnType<typeof setTimeout>;
  const request = Promise.race([
    api.prefetchHistoryWindow({ sessionId }),
    new Promise<undefined>((resolve) => {
      timeout = setTimeout(() => resolve(undefined), 5000);
    }),
  ])
    .then((page) => (reads.get(api) === pending ? page : undefined))
    .finally(() => {
      clearTimeout(timeout);
      pending.delete(key);
    });
  pending.set(key, request);
  return request;
}

// The first page can join the welcome panel's pending read. Give rendering and
// foreground IPC a turn before each subsequent preview, including across batches.
export function createHistoryWarmupQueue() {
  let first = true;
  let running = false;
  let cancelled = false;
  let cancelIdle: (() => void) | undefined;
  const waiting: Array<{ read: () => Promise<void>; done: () => void }> = [];

  const pump = () => {
    if (cancelled || running || cancelIdle || !waiting.length) return;
    const start = () => {
      cancelIdle = undefined;
      const next = waiting.shift();
      if (!next || cancelled) return;
      running = true;
      void next
        .read()
        .catch(() => {
          // A foreground open still activates the session and retries the read.
        })
        .finally(() => {
          running = false;
          next.done();
          pump();
        });
    };
    if (first) {
      first = false;
      start();
    } else if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(start, { timeout: 1200 });
      cancelIdle = () => window.cancelIdleCallback?.(id);
    } else {
      const id = setTimeout(start, 50);
      cancelIdle = () => clearTimeout(id);
    }
  };
  return {
    run(read: () => Promise<void>): Promise<void> {
      if (cancelled) return Promise.resolve();
      return new Promise((done) => {
        waiting.push({ read, done });
        pump();
      });
    },
    cancel() {
      cancelled = true;
      cancelIdle?.();
      for (const next of waiting.splice(0)) next.done();
    },
  };
}
