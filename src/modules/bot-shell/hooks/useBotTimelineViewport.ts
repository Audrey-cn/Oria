import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { captureReadingRow, scrollTopForReadingRow } from '@/shared/lib/readingScrollAnchor';
import { readConversationScroll, writeConversationScroll } from '../../chat-shell';

/** The transcript and composer share a column. Either can resize without a message event. */
export function useBotTimelineViewport(key: string, visible: boolean, ready: boolean) {
  const timeline = useRef<HTMLDivElement>(null);
  const restoredTimeline = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const lastTop = useRef(0);
  const viewportHeight = useRef(0);
  const [scrolledAway, setScrolledAway] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const syncPosition = useCallback(
    (node: HTMLDivElement, follow: boolean) => {
      following.current = follow;
      lastTop.current = node.scrollTop;
      // A reader can return to the bottom after resizing in history. Keep
      // both measurements together so a status-only render does not repin.
      viewportHeight.current = node.clientHeight;
      setScrolledAway(!follow);
      setShowJumpToBottom(!follow && node.scrollHeight - node.clientHeight - node.scrollTop > 160);
      writeConversationScroll(key, follow ? undefined : node.scrollTop);
    },
    [key]
  );

  useLayoutEffect(() => {
    const node = timeline.current;
    if (!visible || !ready || !node) return;
    const saved = readConversationScroll(key);
    node.scrollTop = saved ?? node.scrollHeight;
    restoredTimeline.current = node;
    syncPosition(node, saved === undefined);
    const messages = node.firstElementChild;
    let width = messages?.clientWidth;
    const capture = () =>
      captureReadingRow(node, '.bot-messages > .bot-turn, .bot-messages > .bot-message');
    let readingRow = saved === undefined ? null : capture();
    const pinTail = () => {
      node.scrollTop = node.scrollHeight;
      lastTop.current = node.scrollTop;
      viewportHeight.current = node.clientHeight;
    };
    const onScroll = () => {
      if (restoredTimeline.current !== node) return;
      // A passive clamp can arrive after the column has already rewrapped,
      // before ResizeObserver runs. Wheel and keyboard gestures release first.
      if (
        following.current &&
        lastTop.current > 0 &&
        (width !== messages?.clientWidth || viewportHeight.current !== node.clientHeight)
      ) {
        pinTail();
      }
      const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
      // A resize can increase distance without an upward scroll. Preserve follow intent.
      const follow =
        distance <= 1 ||
        (following.current && node.scrollTop >= lastTop.current && lastTop.current > 0);
      syncPosition(node, follow);
      if (!follow && width === messages?.clientWidth) readingRow = capture();
    };
    const releaseFollow = () => {
      if (node.scrollHeight > node.clientHeight) {
        syncPosition(node, false);
        readingRow = capture();
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) releaseFollow();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target !== node) return;
      if (
        ['ArrowUp', 'PageUp', 'Home'].includes(event.key) ||
        (event.key === ' ' && event.shiftKey)
      )
        releaseFollow();
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    node.addEventListener('wheel', onWheel, { passive: true });
    node.addEventListener('keydown', onKeyDown);
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (restoredTimeline.current !== node) return;
            if (following.current) {
              pinTail();
            } else {
              if (width !== messages?.clientWidth && readingRow) {
                node.scrollTop = scrollTopForReadingRow(node, readingRow, lastTop.current);
              }
              syncPosition(node, false);
            }
            width = messages?.clientWidth;
          });
    observer?.observe(node);
    if (messages) observer?.observe(messages);
    return () => {
      observer?.disconnect();
      node.removeEventListener('scroll', onScroll);
      node.removeEventListener('wheel', onWheel);
      node.removeEventListener('keydown', onKeyDown);
      restoredTimeline.current = null;
    };
  }, [key, visible, ready, syncPosition]);

  // An input can shrink and grow again in the same frame. In that case the
  // browser clamps scrollTop but reports no net change to ResizeObserver.
  // Record each committed composer layout while the reader follows the tail.
  useLayoutEffect(() => {
    const node = restoredTimeline.current;
    if (!node || !following.current || viewportHeight.current === node.clientHeight) return;
    viewportHeight.current = node.clientHeight;
    node.scrollTop = node.scrollHeight;
    lastTop.current = node.scrollTop;
  });

  const jumpToLatest = () => {
    const node = timeline.current;
    if (!node || restoredTimeline.current !== node) return;
    const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth';
    syncPosition(node, true);
    node.focus({ preventScroll: true });
    if (node.scrollTo) node.scrollTo({ top: node.scrollHeight, behavior });
    else node.scrollTop = node.scrollHeight;
  };

  return { timeline, restoredTimeline, following, scrolledAway, showJumpToBottom, jumpToLatest };
}
