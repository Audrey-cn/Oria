import { useLayoutEffect, useRef, type MutableRefObject } from 'react';
import type { BotPendingPrompt } from '../model/botInteractiveCards';
import { useBotTimelineViewport } from './useBotTimelineViewport';
import type { BotShellController } from './useBotShell';

function visibleTurnText(turn: Element) {
  return (turn.querySelector('.bot-message-text') ?? turn).textContent;
}

export interface UseBotTimelineScrollOptions {
  controller: BotShellController;
  conversationKey: string;
  isVisible: boolean;
  stageCanvasOpen: boolean;
  pendingPrompt: BotPendingPrompt | null;
  revealReplyOnCloseRef: MutableRefObject<boolean>;
}

export function useBotTimelineScroll({
  controller: c,
  conversationKey,
  isVisible,
  stageCanvasOpen,
  pendingPrompt,
  revealReplyOnCloseRef,
}: UseBotTimelineScrollOptions) {
  const visible = isVisible && !stageCanvasOpen;
  const ready =
    !!c.thread.messages.length || !(c.thread.loading || (c.activeSessionId && !c.thread.loaded));
  const viewport = useBotTimelineViewport(`bot-timeline:${conversationKey}`, visible, ready);
  const { timeline, restoredTimeline, following } = viewport;
  const latestAssistantNode = useRef<HTMLDivElement>(null);
  const measuredHeight = useRef(0);
  const warmReadingPosition = useRef<{
    container: HTMLDivElement;
    turn?: Element;
    turnText?: string | null;
    turnAnchor?: string | null;
    offset: number;
    distanceFromEnd: number;
  } | null>(null);
  // The warm page contains only the tail. Capture the reader's visible turn before
  // the full read prepends older rows, including scrolls during a slow ownership claim.
  useLayoutEffect(() => {
    const node = timeline.current;
    if (!c.activeHistoryPrefetched || !isVisible || stageCanvasOpen || !node) return;
    const capture = () => {
      if (following.current) {
        warmReadingPosition.current = null;
        return;
      }
      const top = node.getBoundingClientRect().top;
      const turn = Array.from(node.querySelectorAll('.bot-turn')).find(
        (row) => row.getBoundingClientRect().bottom > top
      );
      warmReadingPosition.current = {
        container: node,
        turn,
        turnText: turn && visibleTurnText(turn),
        turnAnchor: turn?.getAttribute('data-turn-anchor'),
        offset: turn ? turn.getBoundingClientRect().top - top : 0,
        distanceFromEnd: node.scrollHeight - node.scrollTop,
      };
    };
    capture();
    node.addEventListener('scroll', capture, { passive: true });
    return () => node.removeEventListener('scroll', capture);
  }, [c.activeHistoryPrefetched, conversationKey, isVisible, stageCanvasOpen, following, timeline]);

  const lastScrollContent = useRef({
    key: conversationKey,
    count: c.thread.messages.length,
    draftLen: c.thread.draft.length,
    pending: !!pendingPrompt,
    prefetched: c.activeHistoryPrefetched,
    historyRevision: c.thread.historyRevision,
  });

  useLayoutEffect(() => {
    const prev = lastScrollContent.current;
    const next = {
      key: conversationKey,
      count: c.thread.messages.length,
      draftLen: c.thread.draft.length,
      pending: !!pendingPrompt,
      prefetched: c.activeHistoryPrefetched,
      historyRevision: c.thread.historyRevision,
    };
    lastScrollContent.current = next;

    const node = timeline.current;
    if (!isVisible || stageCanvasOpen || !node || restoredTimeline.current !== node) return;
    const previousHeight = measuredHeight.current;
    measuredHeight.current = node.scrollHeight;
    const sameConversation = prev.key === next.key;
    const replacedWarmPage = prev.prefetched && !next.prefetched;
    if (sameConversation && (replacedWarmPage || prev.historyRevision !== next.historyRevision)) {
      const saved = warmReadingPosition.current;
      warmReadingPosition.current = null;
      if (following.current && (replacedWarmPage || previousHeight !== node.scrollHeight)) {
        node.scrollTop = node.scrollHeight;
      } else if (replacedWarmPage && saved?.container === node) {
        // Legacy history can omit row IDs. React may reuse the old DOM node for
        // a completely different turn when those index-based keys shift.
        let anchor = saved.turn;
        if (
          anchor &&
          (!saved.turnAnchor ||
            !node.contains(anchor) ||
            anchor.getAttribute('data-turn-anchor') !== saved.turnAnchor ||
            visibleTurnText(anchor) !== saved.turnText)
        ) {
          const matches = Array.from(node.querySelectorAll('.bot-turn')).filter(
            (turn) =>
              (!saved.turnAnchor || turn.getAttribute('data-turn-anchor') === saved.turnAnchor) &&
              visibleTurnText(turn) === saved.turnText
          );
          anchor = matches.length === 1 ? matches[0] : undefined;
        }
        if (anchor) {
          node.scrollTop +=
            anchor.getBoundingClientRect().top - node.getBoundingClientRect().top - saved.offset;
        } else {
          node.scrollTop = node.scrollHeight - saved.distanceFromEnd;
        }
      }
      return;
    }
    const revealReply = revealReplyOnCloseRef.current;
    revealReplyOnCloseRef.current = false;
    if (revealReply) {
      const reply = latestAssistantNode.current;
      if (reply) {
        following.current = false;
        node.scrollTop += reply.getBoundingClientRect().top - node.getBoundingClientRect().top;
      }
      return;
    }
    if (
      following.current &&
      sameConversation &&
      (prev.count !== next.count ||
        prev.draftLen !== next.draftLen ||
        prev.pending !== next.pending ||
        previousHeight !== node.scrollHeight)
    ) {
      node.scrollTop = node.scrollHeight;
    }
  }, [
    stageCanvasOpen,
    conversationKey,
    isVisible,
    c.activeHistoryPrefetched,
    c.thread.historyRevision,
    c.thread.loaded,
    c.thread.loading,
    c.thread.messages.length,
    c.thread.draft,
    c.running,
    c.pendingApprovals?.length,
    c.taskRecoveries?.length,
    pendingPrompt,
    revealReplyOnCloseRef,
    following,
    restoredTimeline,
    timeline,
  ]);

  return { ...viewport, latestAssistantNode };
}
