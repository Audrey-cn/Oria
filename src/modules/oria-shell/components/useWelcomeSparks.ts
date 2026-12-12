import { useCallback, useEffect, useRef, useState } from 'react';
import type { DreamRunStatus, DreamSpark } from '../../../types/electron-api-features';

const DAY = 24 * 60 * 60 * 1000;
const READ_TIMEOUT_MS = 5000;
type SourceState = 'loading' | 'ready' | 'error';

async function readSnapshot() {
  const vault = window.electronAPI?.memoryVault;
  if (vault?.getDreamSnapshot) return vault.getDreamSnapshot();
  return { sparks: await vault?.listSparks?.(), lastRun: undefined };
}

function recent(sparks: DreamSpark[], now: number) {
  return sparks.filter((spark) => {
    const age = now - Date.parse(spark.createdAt);
    return (
      (spark.mode === 'light-model' || spark.mode === 'research-brief') &&
      spark.id &&
      !spark.dismissed &&
      spark.actionPrompt?.trim() &&
      age >= 0 &&
      age < DAY
    );
  });
}

export function useWelcomeSparks(enabled: boolean) {
  const [items, setItems] = useState<DreamSpark[]>([]);
  const [lastRun, setLastRun] = useState<DreamRunStatus>();
  const [state, setState] = useState<SourceState>('loading');
  const cancelRead = useRef<(() => void) | null>(null);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    // IPC may never settle. Release a superseded read immediately and let only
    // the current one publish data or report a timeout.
    cancelRead.current?.();
    const interrupted = Promise.withResolvers<undefined>();
    const cancel = () => interrupted.resolve(undefined);
    cancelRead.current = cancel;
    const timer = window.setTimeout(cancel, READ_TIMEOUT_MS);
    // Keep a settled row stable across focus changes and background notifications.
    setState((previous) => (previous === 'ready' ? previous : 'loading'));
    try {
      const snapshot = await Promise.race([readSnapshot(), interrupted.promise]);
      if (cancelRead.current !== cancel) return;
      const list = snapshot?.sparks;
      if (!Array.isArray(list)) throw new Error('Spark list unavailable');
      setLastRun(snapshot?.lastRun);
      const sorted = recent(list, Date.now()).sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      );
      const seen = new Set<string>();
      setItems(
        sorted.filter((spark) => {
          if (seen.has(spark.id)) return false;
          seen.add(spark.id);
          return true;
        })
      );
      setState('ready');
    } catch {
      if (cancelRead.current === cancel) setState('error');
    } finally {
      window.clearTimeout(timer);
      if (cancelRead.current === cancel) cancelRead.current = null;
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) {
      setItems([]);
      setLastRun(undefined);
      setState('loading');
      return;
    }
    void refresh();
    const unsubscribe = window.electronAPI?.memoryVault?.onDreamChanged?.(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      cancelRead.current?.();
      cancelRead.current = null;
      unsubscribe?.();
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, refresh]);
  useEffect(() => {
    if (!items.length || !enabled) return;
    const expires = Date.parse(items[items.length - 1].createdAt) + DAY;
    const timer = window.setTimeout(
      () => {
        setItems((current) => recent(current, Date.now()));
        void refresh();
      },
      Math.max(0, expires - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [enabled, items, refresh]);
  return { sparks: enabled ? items : [], state, refresh, lastRun };
}
