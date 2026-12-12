import { useEffect, useState } from 'react';

type ShipInfoResult = Awaited<ReturnType<NonNullable<ElectronAPI['gitPanel']>['shipInfo']>>;

interface CachedPr {
  at: number;
  pr: ShipInfoResult['pr'];
}

const PR_STALE_MS = 60_000;
const cache = new Map<string, CachedPr>();
const inFlight = new Map<string, Promise<ShipInfoResult['pr']>>();

function fetchPr(sessionId: string): Promise<ShipInfoResult['pr']> {
  const existing = inFlight.get(sessionId);
  if (existing) return existing;
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.gitPanel?.shipInfo;
  if (!bridge) return Promise.resolve(null);
  const pending = bridge({ sessionId })
    .then((result) => result?.pr ?? null)
    .catch(() => null)
    .finally(() => {
      inFlight.delete(sessionId);
    });
  inFlight.set(sessionId, pending);
  return pending;
}

/**
 * The session's pull request for the sidebar row, fetched through the typed
 * `gitPanel.shipInfo` bridge (workspace-lease scoped in main). Module-level
 * cache + in-flight dedupe keep sidebar renders from stacking gh calls; the
 * bridge is optional and failures degrade to "no PR" without surfacing errors.
 */
export function useSessionPullRequest(sessionId: string): ShipInfoResult['pr'] {
  const [pr, setPr] = useState<ShipInfoResult['pr']>(() => cache.get(sessionId)?.pr ?? null);

  useEffect(() => {
    if (!sessionId) return undefined;
    const cached = cache.get(sessionId);
    if (cached && Date.now() - cached.at < PR_STALE_MS) {
      setPr(cached.pr);
      return undefined;
    }
    let cancelled = false;
    void fetchPr(sessionId).then((next) => {
      if (cancelled) return;
      cache.set(sessionId, { at: Date.now(), pr: next });
      setPr(next);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  return pr;
}
