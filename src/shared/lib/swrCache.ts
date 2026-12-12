import { useEffect, useReducer } from 'react';

interface SwrEntry<T> {
  value: T;
  ts: number;
}

const swrCache = new Map<string, SwrEntry<unknown>>();
const swrSubscribers = new Map<string, Set<() => void>>();
const DEFAULT_TTL_MS = 5 * 60 * 1000;

function notifySwrKey(key: string) {
  swrSubscribers.get(key)?.forEach((cb) => cb());
}

export function getSwrSnapshot<T>(key: string, ttlMs = DEFAULT_TTL_MS): T | undefined {
  const hit = swrCache.get(key) as SwrEntry<T> | undefined;
  if (hit && Date.now() - hit.ts < ttlMs) return hit.value;
  try {
    const raw = localStorage.getItem(`swr:${key}`);
    if (raw) {
      const parsed = JSON.parse(raw) as SwrEntry<T>;
      if (Date.now() - parsed.ts < ttlMs) {
        swrCache.set(key, parsed);
        return parsed.value;
      }
    }
  } catch {
    /* ignore storage errors */
  }
  return undefined;
}

export function setSwrSnapshot<T>(key: string, value: T): void {
  const entry: SwrEntry<T> = { value, ts: Date.now() };
  swrCache.set(key, entry);
  try {
    localStorage.setItem(`swr:${key}`, JSON.stringify(entry));
  } catch {
    /* ignore storage errors */
  }
  notifySwrKey(key);
}

export function invalidateSwrPrefix(prefix: string): void {
  for (const key of [...swrCache.keys()]) {
    if (key.startsWith(prefix)) {
      swrCache.delete(key);
      try {
        localStorage.removeItem(`swr:${key}`);
      } catch {
        /* ignore storage errors */
      }
      notifySwrKey(key);
    }
  }
}

export function useSwrSnapshot<T>(key: string, ttlMs?: number): T | undefined {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!swrSubscribers.has(key)) swrSubscribers.set(key, new Set());
    const set = swrSubscribers.get(key)!;
    set.add(rerender);
    return () => {
      set.delete(rerender);
    };
  }, [key]);
  return getSwrSnapshot<T>(key, ttlMs);
}
