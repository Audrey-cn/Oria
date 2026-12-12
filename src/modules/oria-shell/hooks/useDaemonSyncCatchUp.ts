import { useCallback, useEffect, useRef, useState } from 'react';
import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';

const CURSOR_KEY = 'oria:daemon-sync:cursor:v1';
const WAKE_DEBOUNCE_MS = 100;
type SyncApi = NonNullable<ElectronAPI['daemonSync']>;
type SyncMode = Awaited<ReturnType<SyncApi['status']>>['mode'];

function readCursor(): number {
  try {
    const raw = readMigratedStorageItem(CURSOR_KEY, CURSOR_KEY);
    const value = raw === null ? 0 : Number(raw);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function useDaemonSyncCatchUp(options: { onFullReconcileNeeded?: () => void } = {}) {
  const [unreadBySession, setUnreadBySession] = useState<Record<string, number>>({});
  const [latestSeq, setLatestSeq] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [mode, setMode] = useState<SyncMode | null>(null);
  const cursor = useRef<number | null>(null);
  const reconcile = useRef(options.onFullReconcileNeeded);
  reconcile.current = options.onFullReconcileNeeded;
  const pendingReads = useRef(new Set<string>());

  useEffect(() => {
    const api = window.electronAPI?.daemonSync;
    if (!api) return;
    if (cursor.current === null) cursor.current = readCursor();
    let disposed = false;
    let running = false;
    let wakePending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (running) {
        wakePending = true;
        return;
      }
      running = true;
      try {
        do {
          wakePending = false;
          const status = api.status().catch(() => null);
          let more = true;
          let sawTruncation = false;
          while (more && !disposed) {
            const sinceSeq = cursor.current ?? 0;
            const result = await api.catchUp({ sinceSeq });
            if (disposed) return;
            setLatestSeq(result.latestSeq);
            sawTruncation ||= result.truncated;
            setUnreadBySession(
              Object.fromEntries(
                Object.entries(result.unreadBySession).map(([id, count]) => [
                  id,
                  pendingReads.current.has(id) ? 0 : count,
                ])
              )
            );
            const last = result.events.at(-1)?.seq;
            const next = last ?? result.latestSeq;
            if (next > sinceSeq) {
              cursor.current = next;
              try {
                writeMigratedStorageItem(CURSOR_KEY, String(next));
              } catch {
                /* Keep the in-memory cursor. */
              }
            }
            more = last !== undefined && last > sinceSeq && last < result.latestSeq;
          }
          if (!disposed) {
            setTruncated(sawTruncation);
            if (sawTruncation) reconcile.current?.();
            const currentStatus = await status;
            if (!disposed && currentStatus) setMode(currentStatus.mode);
          }
        } while (wakePending && !disposed);
      } catch {
        // Retry from the last successful cursor on the next wake.
      } finally {
        running = false;
      }
    };
    const wake = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void run();
      }, WAKE_DEBOUNCE_MS);
    };
    void run();
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
    };
  }, []);

  const markSessionRead = useCallback(async (sessionId: string) => {
    const api = window.electronAPI?.daemonSync;
    if (!api) return;
    pendingReads.current.add(sessionId);
    setUnreadBySession((previous) => ({ ...previous, [sessionId]: 0 }));
    try {
      await api.markRead({ sessionId });
    } finally {
      pendingReads.current.delete(sessionId);
    }
  }, []);

  return { unreadBySession, latestSeq, truncated, mode, markSessionRead };
}
