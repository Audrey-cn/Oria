/**
 * DS Bot-style frame-coalescing stream batcher for high-frequency token deltas.
 * - Foreground: coalesces bursts via requestAnimationFrame (with 250ms safety fallback).
 * - Background (document.hidden): uses a 250ms timer to avoid starved rAF queues.
 * - Control events (complete/stop/approval/error): flush immediately via flushNow().
 */
export interface StreamBatcher<T> {
  enqueue: (item: T) => void;
  flushNow: () => void;
  dispose: () => void;
  pendingCount: () => number;
}

export function createBotStreamBatcher<T>(
  onFlush: (items: T[]) => void,
  options: { fallbackMs?: number } = {}
): StreamBatcher<T> {
  const fallbackMs = options.fallbackMs ?? 250;
  let queue: T[] = [];
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const cancelScheduled = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const flushNow = () => {
    cancelScheduled();
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    onFlush(batch);
  };

  const schedule = () => {
    if (disposed || rafId !== null || timerId !== null) return;
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (!hidden && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        flushNow();
      });
      timerId = setTimeout(() => {
        timerId = null;
        flushNow();
      }, fallbackMs);
    } else {
      timerId = setTimeout(() => {
        timerId = null;
        flushNow();
      }, fallbackMs);
    }
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && !document.hidden && queue.length > 0) {
      flushNow();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return {
    enqueue(item: T) {
      if (disposed) return;
      queue.push(item);
      schedule();
    },
    flushNow,
    dispose() {
      disposed = true;
      cancelScheduled();
      queue = [];
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    },
    pendingCount() {
      return queue.length;
    },
  };
}
