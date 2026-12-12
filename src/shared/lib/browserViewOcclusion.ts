import { useLayoutEffect, useSyncExternalStore } from 'react';

let leaseCount = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of [...listeners]) listener();
}

/** Hide the native browser until every independently mounted overlay releases. */
export function acquireBrowserViewOcclusion(): () => void {
  leaseCount += 1;
  if (leaseCount === 1) notify();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    leaseCount -= 1;
    if (leaseCount === 0) notify();
  };
}

export function subscribeBrowserViewOcclusion(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getBrowserViewOccluded(): boolean {
  return leaseCount > 0;
}

/** Layout cleanup also balances React StrictMode's repeated setup and teardown. */
export function useBrowserViewOcclusion(active: boolean): void {
  useLayoutEffect(() => {
    if (active) return acquireBrowserViewOcclusion();
    return undefined;
  }, [active]);
}

export function useIsBrowserViewOccluded(): boolean {
  return useSyncExternalStore(subscribeBrowserViewOcclusion, getBrowserViewOccluded, () => false);
}
