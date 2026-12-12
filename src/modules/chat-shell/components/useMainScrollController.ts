import { captureReadingRow, scrollTopForReadingRow } from '@/shared/lib/readingScrollAnchor';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

// B6-1（契约 2026-08-29-thread-batch5 §3）：Codex thread-scroll-layout near-bottom
// 阈值 be=64px（E1）；NC 96px 对齐为 64。quick-chat 按钮 sr=8 属 free-scroll 上下文
// （无自动跟随），与 NC 主线程跟随语义不同源，不迁移（备案见 backlog）。
export const MAIN_SCROLL_BOTTOM_THRESHOLD_PX = 64;

const scrollPositions = new Map<string, number>();
export function readConversationScroll(key: string) {
  return scrollPositions.get(key);
}
export function writeConversationScroll(key: string, value: number | undefined) {
  scrollPositions.delete(key);
  if (value === undefined) return;
  scrollPositions.set(key, value);
  if (scrollPositions.size > 100) scrollPositions.delete(scrollPositions.keys().next().value!);
}

// T-1 batch-7 gap prefetch：Codex proximityThresholdPx=800
export const MAIN_SCROLL_TOP_THRESHOLD_PX = 800;

export interface ScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

interface UseMainScrollControllerParams {
  sessionId: string;
  hasMessages: boolean;
  bottomInset: number;
  contentRightInset?: number;
  bottomThreshold?: number;
}

export function distanceFromBottom(metrics: ScrollMetrics) {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight);
}

export function isNearScrollBottom(
  metrics: ScrollMetrics,
  threshold = MAIN_SCROLL_BOTTOM_THRESHOLD_PX
) {
  return distanceFromBottom(metrics) <= threshold;
}

export function isScrollable(element: HTMLElement | null): boolean {
  return Boolean(element && element.scrollHeight - element.clientHeight > 2);
}

// T-1 batch-7 gap prefetch：detect scroll near top for loading older messages
export function isNearScrollTop(metrics: ScrollMetrics, threshold = MAIN_SCROLL_TOP_THRESHOLD_PX) {
  return metrics.scrollTop <= threshold;
}

export function scrollTopForDistanceFromBottom(metrics: ScrollMetrics, distance: number) {
  return Math.max(0, metrics.scrollHeight - metrics.clientHeight - Math.max(0, distance));
}

export function useMainScrollController({
  sessionId,
  hasMessages,
  bottomInset,
  contentRightInset = 0,
  bottomThreshold = MAIN_SCROLL_BOTTOM_THRESHOLD_PX,
}: UseMainScrollControllerParams) {
  const scrollRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const followLatestRef = useRef(true);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticScrollTopRef = useRef(0);
  const programmaticScrollBehaviorRef = useRef<ScrollBehavior>('auto');
  const userScrollDirectionRef = useRef<'up' | 'down' | null>(null);
  const pointerDownRef = useRef(false);
  const interactionVersionRef = useRef(0);
  const liveFollowFrameRef = useRef<number | null>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const readingRowRef = useRef<ReturnType<typeof captureReadingRow>>(null);
  const lastKnownScrollTopRef = useRef(0);
  const previousBottomInsetRef = useRef(bottomInset);
  const previousRightInsetRef = useRef(contentRightInset);
  const previousViewportWidthRef = useRef<number | null>(null);
  const previousViewportHeightRef = useRef(0);
  const hasMessagesRef = useRef(hasMessages);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [hasUnseenLatest, setHasUnseenLatest] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const jumpButtonBottom = Math.max(112, bottomInset - 48);

  useLayoutEffect(() => {
    hasMessagesRef.current = hasMessages;
  }, [hasMessages]);

  const cancelPendingScroll = useCallback(() => {
    if (resizeFrameRef.current !== null) {
      window.cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = null;
    }
    if (liveFollowFrameRef.current !== null) {
      window.cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
  }, []);

  const writeProgrammaticScroll = useCallback((top: number, behavior?: ScrollBehavior) => {
    const element = scrollRef.current;
    if (!element) return;
    isProgrammaticScrollRef.current = true;
    programmaticScrollBehaviorRef.current = behavior ?? 'auto';
    if (behavior) element.scrollTo({ top, behavior });
    else element.scrollTop = top;
    // Auto scrolling is synchronous. Smooth scrolling can emit intermediate
    // positions until scrollend; explicit user input always interrupts it.
    programmaticScrollTopRef.current = element.scrollTop;
  }, []);

  const storeCurrentScrollPosition = useCallback(() => {
    const element = scrollRef.current;
    if (!element || !sessionId) return;
    lastKnownScrollTopRef.current = element.scrollTop;
    if (isScrollable(element)) writeConversationScroll(sessionId, element.scrollTop);
  }, [sessionId]);

  const updateViewportState = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    setViewportHeight(element.clientHeight);
    setScrollTop(element.scrollTop);
  }, []);

  const isNearBottom = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return true;
    return isNearScrollBottom(element, bottomThreshold);
  }, [bottomThreshold]);

  const isNearTop = useCallback((threshold = MAIN_SCROLL_TOP_THRESHOLD_PX) => {
    const element = scrollRef.current;
    if (!element) return false;
    return isNearScrollTop(element, threshold);
  }, []);

  const setLatestVisible = useCallback(() => {
    followLatestRef.current = true;
    userScrollDirectionRef.current = null;
    setShowJumpToLatest(false);
    setHasUnseenLatest(false);
  }, []);

  const markAwayFromLatest = useCallback(
    (options: { unseen?: boolean } = {}) => {
      if (!isScrollable(scrollRef.current)) return;
      cancelPendingScroll();
      interactionVersionRef.current += 1;
      followLatestRef.current = false;
      readingRowRef.current = captureReadingRow(scrollRef.current!, '[data-message-id]');
      isProgrammaticScrollRef.current = false;
      userScrollDirectionRef.current = 'up';
      if (hasMessagesRef.current) {
        setShowJumpToLatest(true);
      }
      setHasUnseenLatest(Boolean(options.unseen));
    },
    [cancelPendingScroll]
  );

  const markNewOutputAvailable = useCallback(() => {
    if (hasMessagesRef.current) {
      setShowJumpToLatest(true);
      setHasUnseenLatest(true);
    }
  }, []);

  const scrollToLatest = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      const element = scrollRef.current;
      if (!element) return;

      if (behavior !== 'smooth' && !followLatestRef.current) return;
      // Following is intent, not a distance check: a newly rendered tool/code
      // block may already have moved the bottom hundreds of pixels away.
      const nearBottom = isNearScrollBottom(element, bottomThreshold);
      setLatestVisible();
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      writeProgrammaticScroll(
        element.scrollHeight,
        nearBottom || reducedMotion ? 'auto' : behavior
      );
      storeCurrentScrollPosition();
      updateViewportState();
    },
    [
      bottomThreshold,
      setLatestVisible,
      storeCurrentScrollPosition,
      updateViewportState,
      writeProgrammaticScroll,
    ]
  );

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element || !sessionId) return;

    const delta = element.scrollTop - lastKnownScrollTopRef.current;
    const programmatic =
      isProgrammaticScrollRef.current &&
      (programmaticScrollBehaviorRef.current === 'smooth' ||
        Math.abs(element.scrollTop - programmaticScrollTopRef.current) <= 1);
    lastKnownScrollTopRef.current = element.scrollTop;
    setScrollTop(element.scrollTop);
    if (isScrollable(element)) writeConversationScroll(sessionId, element.scrollTop);

    const passiveBottomClamp =
      !pointerDownRef.current &&
      userScrollDirectionRef.current !== 'up' &&
      isNearScrollBottom(element, 4);
    if ((!programmatic || pointerDownRef.current) && delta < -1 && !passiveBottomClamp) {
      markAwayFromLatest();
      return;
    }
    if (!programmatic && Math.abs(delta) > 1) {
      // Positive layout movement must not cancel the next following frame.
      // Readers away from the latest still own pending resize restoration.
      if (!followLatestRef.current) {
        cancelPendingScroll();
        readingRowRef.current = captureReadingRow(element, '[data-message-id]');
      }
      isProgrammaticScrollRef.current = false;
      if (userScrollDirectionRef.current !== 'up' || pointerDownRef.current) {
        userScrollDirectionRef.current = 'down';
      }
    }

    // Late scrollTo events, or a resize with an unchanged scrollTop, cannot
    // revoke follow intent or undo an explicit upward gesture near the bottom.
    if (userScrollDirectionRef.current !== 'up' && isNearScrollBottom(element, bottomThreshold)) {
      setLatestVisible();
    }
  }, [bottomThreshold, cancelPendingScroll, markAwayFromLatest, sessionId, setLatestVisible]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    let touchY: number | null = null;
    let pointerY = 0;
    let scrollbarPointer = false;
    const recordDirection = (up: boolean) => {
      if (isProgrammaticScrollRef.current && programmaticScrollBehaviorRef.current === 'smooth') {
        element.scrollTo({ top: element.scrollTop, behavior: 'auto' });
      }
      isProgrammaticScrollRef.current = false;
      if (up) markAwayFromLatest();
      else if (!isScrollable(element) || isNearScrollBottom(element, bottomThreshold)) {
        setLatestVisible();
      } else userScrollDirectionRef.current = 'down';
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0) recordDirection(event.deltaY < 0);
    };
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY;
      if (nextY === undefined) return;
      if (touchY !== null && nextY !== touchY) recordDirection(nextY > touchY);
      touchY = nextY;
    };
    const onTouchEnd = () => {
      touchY = null;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerDownRef.current = true;
      pointerY = event.clientY;
      const rect = element.getBoundingClientRect();
      const gutter = Math.max(16, element.offsetWidth - element.clientWidth);
      scrollbarPointer =
        event.target === element &&
        (event.clientX >= rect.right - gutter || event.clientX <= rect.left + gutter);
      if (
        scrollbarPointer &&
        event.clientY <
          rect.top + (element.scrollTop / Math.max(1, element.scrollHeight)) * element.clientHeight
      ) {
        recordDirection(true);
      }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (pointerDownRef.current && scrollbarPointer && event.clientY !== pointerY) {
        recordDirection(event.clientY < pointerY);
      }
      pointerY = event.clientY;
    };
    const onPointerUp = () => {
      pointerDownRef.current = false;
      scrollbarPointer = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]'))
        return;
      if (
        ['ArrowUp', 'PageUp', 'Home'].includes(event.key) ||
        (event.key === ' ' && event.shiftKey)
      ) {
        recordDirection(true);
      } else if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
        recordDirection(false);
      }
    };
    const onScrollEnd = () => {
      isProgrammaticScrollRef.current = false;
    };
    element.addEventListener('wheel', onWheel, { passive: true });
    element.addEventListener('pointerdown', onPointerDown, { passive: true });
    element.addEventListener('touchstart', onTouchStart, { passive: true });
    element.addEventListener('touchmove', onTouchMove, { passive: true });
    element.addEventListener('touchend', onTouchEnd);
    element.addEventListener('touchcancel', onTouchEnd);
    element.addEventListener('keydown', onKeyDown);
    element.addEventListener('scrollend', onScrollEnd);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('touchstart', onTouchStart);
      element.removeEventListener('touchmove', onTouchMove);
      element.removeEventListener('touchend', onTouchEnd);
      element.removeEventListener('touchcancel', onTouchEnd);
      element.removeEventListener('keydown', onKeyDown);
      element.removeEventListener('scrollend', onScrollEnd);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      onPointerUp();
    };
  }, [bottomThreshold, markAwayFromLatest, sessionId, setLatestVisible]);

  const restoreSessionScroll = useCallback(
    (options: { skip?: boolean } = {}) => {
      const element = scrollRef.current;
      if (!element || !sessionId) return undefined;

      const interactionVersion = interactionVersionRef.current;
      {
        if (options.skip || interactionVersion !== interactionVersionRef.current) return;

        const storedPosition = readConversationScroll(sessionId);
        if (typeof storedPosition === 'number') {
          const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
          writeProgrammaticScroll(Math.min(storedPosition, maxScrollTop));
          lastKnownScrollTopRef.current = element.scrollTop;
          updateViewportState();
          if (isNearScrollBottom(element, bottomThreshold)) {
            setLatestVisible();
            return;
          }
          followLatestRef.current = false;
          readingRowRef.current = captureReadingRow(element, '[data-message-id]');
          userScrollDirectionRef.current = 'up';
          setShowJumpToLatest(hasMessagesRef.current);
          setHasUnseenLatest(false);
          return;
        }

        writeProgrammaticScroll(element.scrollHeight);
        lastKnownScrollTopRef.current = element.scrollTop;
        updateViewportState();
        setLatestVisible();
      }

      return undefined;
    },
    [bottomThreshold, sessionId, setLatestVisible, updateViewportState, writeProgrammaticScroll]
  );

  const scheduleLiveFollowToLatest = useCallback(() => {
    if (liveFollowFrameRef.current !== null) {
      return;
    }
    liveFollowFrameRef.current = window.requestAnimationFrame(() => {
      liveFollowFrameRef.current = null;
      const element = scrollRef.current;
      if (!element || !followLatestRef.current) return;
      writeProgrammaticScroll(element.scrollHeight, 'auto');
      storeCurrentScrollPosition();
      updateViewportState();
    });
  }, [storeCurrentScrollPosition, updateViewportState, writeProgrammaticScroll]);

  const preserveScrollAfterWidthChange = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const savedTop = lastKnownScrollTopRef.current;
    const followLatest = followLatestRef.current;
    const readingRow = readingRowRef.current;
    const restore = () => {
      writeProgrammaticScroll(
        followLatest ? element.scrollHeight : scrollTopForReadingRow(element, readingRow, savedTop)
      );
      storeCurrentScrollPosition();
      updateViewportState();
    };
    // ResizeObserver runs after reflow. Restore before paint, then once more
    // after measured message rows/windowing have committed their new heights.
    restore();
    if (resizeFrameRef.current !== null) window.cancelAnimationFrame(resizeFrameRef.current);
    resizeFrameRef.current = window.requestAnimationFrame(() => {
      resizeFrameRef.current = null;
      restore();
    });
  }, [storeCurrentScrollPosition, updateViewportState, writeProgrammaticScroll]);

  useLayoutEffect(() => {
    const previousInset = previousRightInsetRef.current;
    previousRightInsetRef.current = contentRightInset;
    if (previousInset !== contentRightInset) preserveScrollAfterWidthChange();
  }, [contentRightInset, preserveScrollAfterWidthChange]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;

    const previousInset = previousBottomInsetRef.current;
    previousBottomInsetRef.current = bottomInset;
    if (previousInset === bottomInset) return undefined;

    const shouldFollow = followLatestRef.current;
    if (!shouldFollow) return undefined;

    const frame = window.requestAnimationFrame(() => scrollToLatest('auto'));
    return () => window.cancelAnimationFrame(frame);
  }, [bottomInset, bottomThreshold, scrollToLatest]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;

    const updateAfterResize = () => {
      const previousHeight = previousViewportHeightRef.current;
      const previousWidth = previousViewportWidthRef.current;
      const shouldFollow = followLatestRef.current;
      previousViewportHeightRef.current = element.clientHeight;
      previousViewportWidthRef.current = element.clientWidth;
      if (previousWidth !== null && previousWidth !== element.clientWidth) {
        preserveScrollAfterWidthChange();
      } else {
        updateViewportState();
        if (previousHeight > 0 && previousHeight !== element.clientHeight && shouldFollow) {
          scheduleLiveFollowToLatest();
        }
      }

      if (
        !isScrollable(element) ||
        (userScrollDirectionRef.current !== 'up' && isNearScrollBottom(element, bottomThreshold))
      ) {
        setLatestVisible();
      }
    };

    previousViewportHeightRef.current = element.clientHeight;
    previousViewportWidthRef.current = element.clientWidth;
    updateViewportState();
    if (typeof ResizeObserver === 'undefined') return cancelPendingScroll;

    const observer = new ResizeObserver((entries) => {
      updateAfterResize();
      if (followLatestRef.current && entries.some((entry) => entry.target === contentRef.current)) {
        scheduleLiveFollowToLatest();
      }
    });
    observer.observe(element);
    if (contentRef.current) observer.observe(contentRef.current);

    return () => {
      observer.disconnect();
      cancelPendingScroll();
    };
  }, [
    bottomThreshold,
    cancelPendingScroll,
    preserveScrollAfterWidthChange,
    scheduleLiveFollowToLatest,
    sessionId,
    setLatestVisible,
    updateViewportState,
  ]);

  useEffect(
    () => () => {
      cancelPendingScroll();
    },
    [cancelPendingScroll]
  );

  return {
    scrollRef,
    contentRef,
    scrollTop,
    viewportHeight,
    showJumpToLatest,
    hasUnseenLatest,
    jumpButtonBottom,
    followLatestRef,
    handleScroll,
    isNearBottom,
    isNearTop,
    markAwayFromLatest,
    markNewOutputAvailable,
    restoreSessionScroll,
    scheduleLiveFollowToLatest,
    scrollToLatest,
    setLatestVisible,
    storeCurrentScrollPosition,
  };
}
