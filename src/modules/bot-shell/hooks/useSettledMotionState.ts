import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BotStreamMotionState } from '../model/botMotion';

const MIN_VISUAL_MS = 420;
const IMMEDIATE = new Set<BotStreamMotionState>([
  'idle',
  'error',
  'delivered',
  'listening',
  'awaiting-approval',
]);
const reducedMotionSnapshot = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
const subscribeReducedMotion = (listener: () => void) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia('(prefers-reduced-motion: reduce)');
  query.addEventListener?.('change', listener);
  return () => query.removeEventListener?.('change', listener);
};

/** One shared visual state for the header and live strip; runtime state stays immediate. */
export function useSettledMotionState(
  motionState: BotStreamMotionState,
  ownerKey?: string | null
): BotStreamMotionState {
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    reducedMotionSnapshot,
    () => false
  );
  const [visual, setVisual] = useState({ value: motionState, ownerKey });
  const shownAt = useRef(Date.now());
  const reset = visual.ownerKey !== ownerKey;
  useEffect(() => {
    if (!reset && visual.value === motionState) return;
    const showLatest = () => {
      shownAt.current = Date.now();
      setVisual({ value: motionState, ownerKey });
    };
    const remaining = MIN_VISUAL_MS - (Date.now() - shownAt.current);
    if (
      reset ||
      reducedMotion ||
      IMMEDIATE.has(motionState) ||
      IMMEDIATE.has(visual.value) ||
      remaining <= 0
    ) {
      showLatest();
      return;
    }
    const timer = window.setTimeout(showLatest, remaining);
    return () => window.clearTimeout(timer);
  }, [motionState, ownerKey, visual, reset, reducedMotion]);
  return reset || reducedMotion || IMMEDIATE.has(motionState) ? motionState : visual.value;
}
