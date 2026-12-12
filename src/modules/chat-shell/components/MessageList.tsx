import { ActivityProfileContext } from '../../../shared/ui/OriaThinkingMascot';
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AnimatePresence } from 'motion/react';
import { MESSAGE_WINDOWING_MIN_COUNT, useMessageWindowing } from './useMessageWindowing';
import { ScrollFade } from '../../../shared/ui';
import {
  UsageWelcomeDashboard,
  type WelcomePromptWorkspace,
} from '../../../features/usage-tracking';
import {
  isNearScrollBottom,
  isNearScrollTop,
  isScrollable,
  useMainScrollController,
} from './useMainScrollController';
import { MessageJumpToLatestButton } from './MessageJumpToLatestButton';
import { MessageRows, computeSuppressedOriaCoreMessageIds } from './MessageRows';
import type { EditAndRegenerate } from './MessageBubble';
import { ThreadFindBar } from './ThreadFindBar';
import { UserMessageNavigationRail } from './UserMessageNavigationRail';
import {
  claimChatThreadFind,
  isSettingsFindClaimed,
} from '../../../shared/hooks/thread-find-claim';
import { findThreadMatchMessageIds, stepThreadFindMatch } from '../model/thread-find-state';
import type {
  SubagentActivityChipGroup,
  SubagentActivityMessageGroup,
} from './SubagentActivityChips';
import { MessageSelectionOverlay } from './MessageSelectionOverlay';
import { useMessageSelectionOverlay } from '../hooks/useMessageSelectionOverlay';
import type { ChatMessage, MessageSource, ProjectItem } from '../../../entities/session';
import type { RunBlock as RunBlockData } from '../../../entities/run';
import type { RunThreadView } from '../../../features/run-activity';
import type { AppSettings } from '../../../types';
import type { WorkspaceTarget } from './workspaceNavigation';
import type { TurnOutcomeIndex } from '../../../entities/run';
import { ProposalDecisionContext } from './ProposalDecisionContext';
import { isInternalOriaCoreCallback } from '../model/internalOriaCoreCallbacks';

interface ActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

export interface MessageListProps {
  chatMaxWidth?: string;
  /** Right padding (px) reserved for the floating progress window; keeps the scrollbar far-right. */
  contentRightInset?: number;
  sessionId: string;
  messages: ChatMessage[];
  isResponding: boolean;
  isStreaming: boolean;
  /** 首轮会话创建/提交期间禁止闪回欢迎页，即使消息历史短暂为空。 */
  suppressWelcome?: boolean;
  streamingText: string;
  streamingSource?: MessageSource;
  bottomInset?: number;
  timelineTail?: ReactNode;
  language: AppSettings['language'];
  heroVisual?: ReactNode;
  selectedProject?: ProjectItem;
  onSelectPrompt?: (prompt: string, workspace?: WelcomePromptWorkspace) => void;
  onOpenWorkspace?: () => void;
  onSwitchToBots?: () => void;
  activeToolCall?: ActiveToolCall | null;
  isPendingApproval?: boolean;
  onApprove?: () => void;
  onReject?: () => void;
  approvalPlacements?: Record<string, { toolId: string } | { standalone: true }>;
  renderApprovalCard?: (approvalId: string) => ReactNode;
  runBlocks?: RunBlockData[];
  turnOutcomeIndex?: TurnOutcomeIndex;
  runThreadView?: RunThreadView;
  subagentActivityGroups?: SubagentActivityMessageGroup[];
  liveSubagentActivity?: SubagentActivityChipGroup | null;
  onOpenSubagent?: (id: string, displayName: string) => void;
  liveThinkingText?: string | null;
  liveThinkingStartedAt?: number | null;
  liveTurnSegments?:
    import('../../../shared/lib/oria-core/oriaCoreTurnSegments').OriaCoreTurnSegment[] | null;
  oriaCoreTurnPresentation?: boolean;
  oriaCoreProfile?: string | null;
  onOpenSkillPreview?: (skill: { name: string; path: string; content: string }) => void;
  focusMessageId?: string;
  focusNonce?: number;
  /** Step ids to scroll the main output to (Codex-style scroll-to-step). */
  focusStepIds?: string[];
  focusStepNonce?: number;
  expandedItemState?: Record<string, boolean>;
  onSelectDiffFile?: (filePath: string) => void;
  onOpenChanges?: () => void;
  onOpenPreview?: (filePath?: string) => void;
  onOpenProgress?: () => void;
  onOpenTerminal?: () => void;
  onFocusRunSteps?: (stepIds: string[], options?: { openTimeline?: boolean }) => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  onOpenSession?: (sessionId: string) => void;
  proposalApplyWorkspaceRoot?: string;
  onSubmitProposalDecision?: (promptText: string) => void | Promise<void>;
  onAddSelectedText?: (text: string, messageId: string) => void;
  onEditAndRegenerate?: EditAndRegenerate;
  onApplyPlan?: (id: string) => void;
  onExpandedItemChange?: (id: string, expanded: boolean) => void;
  /** Codex "branch to new chat"：以该消息为界分叉出新会话。 */
  onBranchToNewChat?: (messageId: string) => void;
  /** Mount the Codex-style floating user-message navigation rail (shown when ≥4 user messages). */
  showUserMessageNavigationRail?: boolean;
  /** T-1 cursor pagination: load older messages (prepend). */
  onLoadMore?: () => void | Promise<boolean>;
  /** T-1 cursor pagination: whether older messages remain. */
  hasMoreMessages?: boolean;
}

const MESSAGE_HIGHLIGHT_MS = 1400;

function MessageListComponent({
  chatMaxWidth = 'var(--thread-content-max-width)',
  contentRightInset = 0,
  sessionId,
  messages: unfilteredMessages,
  isResponding,
  isStreaming,
  suppressWelcome = false,
  streamingText,
  streamingSource,
  bottomInset = 176,
  timelineTail,
  language,
  heroVisual,
  selectedProject,
  onSelectPrompt,
  onOpenWorkspace,
  onSwitchToBots,
  oriaCoreProfile,
  onOpenSkillPreview,
  activeToolCall,
  isPendingApproval,
  onApprove,
  onReject,
  approvalPlacements,
  renderApprovalCard,
  runBlocks = [],
  turnOutcomeIndex,
  runThreadView,
  focusMessageId,
  focusNonce,
  focusStepIds,
  focusStepNonce,
  expandedItemState = {},
  onSelectDiffFile,
  onOpenChanges,
  onOpenPreview,
  onOpenProgress,
  onOpenTerminal,

  onFocusRunSteps: _onFocusRunSteps,
  onNavigateWorkspace,
  onOpenSession,
  proposalApplyWorkspaceRoot,
  onSubmitProposalDecision,
  onAddSelectedText,
  onEditAndRegenerate,
  onApplyPlan,
  onExpandedItemChange,
  onBranchToNewChat,
  showUserMessageNavigationRail = false,
  subagentActivityGroups,
  liveSubagentActivity,
  onOpenSubagent,
  liveThinkingText,
  liveThinkingStartedAt = null,
  liveTurnSegments = null,
  oriaCoreTurnPresentation = false,
  onLoadMore,
  hasMoreMessages,
}: MessageListProps) {
  const messages = useMemo(
    () => unfilteredMessages.filter((message) => !isInternalOriaCoreCallback(message)),
    [unfilteredMessages]
  );
  const endRef = useRef<HTMLDivElement | null>(null);
  const turnsRef = useRef<HTMLDivElement | null>(null);
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const measuredRowRefs = useRef<Record<string, HTMLDivElement>>({});
  const rowResizeObserverRef = useRef<ResizeObserver | null>(null);
  const rowHeightsRef = useRef<Record<string, number>>({});
  const previousAutoSessionIdRef = useRef(sessionId);
  const previousMessageCountRef = useRef(messages.length);
  const latestMessageCountRef = useRef(messages.length);
  const hasMessagesRef = useRef(messages.length > 0);
  // T-1 cursor pagination: track prepend for scroll-position preservation
  const prependSnapshotRef = useRef<{ firstId: string | null; scrollHeight: number } | null>(null);
  const loadMoreInFlightRef = useRef(false);
  const loadMoreWaitingRef = useRef(false);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState('');
  const [highlightedStepId, setHighlightedStepId] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findActiveMessageId, setFindActiveMessageId] = useState<string | null>(null);
  const [findScrollNonce, setFindScrollNonce] = useState(0);
  const [findFocusToken, setFindFocusToken] = useState(0);
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;
  const [measurementVersion, setMeasurementVersion] = useState(0);
  const latestUserMessageId = useMemo(
    () =>
      messages.findLast((message) => message.role === 'user' && !message.midTurnSteer)?.id ?? null,
    [messages]
  );
  const latestMessage = messages.at(-1);
  const hasActiveTurn =
    isResponding || isStreaming || (latestMessage?.role === 'user' && !latestMessage.midTurnSteer);
  const [runwayTurn, setRunwayTurn] = useState<{ sessionId: string; messageId: string } | null>(
    null
  );
  const [runwayHeight, setRunwayHeight] = useState(0);
  const runwayMessageId =
    latestUserMessageId &&
    (hasActiveTurn ||
      (runwayTurn?.sessionId === sessionId && runwayTurn.messageId === latestUserMessageId))
      ? latestUserMessageId
      : null;
  useLayoutEffect(() => {
    if (latestUserMessageId && hasActiveTurn) {
      setRunwayTurn((current) =>
        current?.sessionId === sessionId && current.messageId === latestUserMessageId
          ? current
          : { sessionId, messageId: latestUserMessageId }
      );
    } else {
      setRunwayTurn((current) => (current?.sessionId === sessionId ? current : null));
    }
  }, [hasActiveTurn, latestUserMessageId, sessionId]);
  const hasMessages = messages.length > 0;
  const mainScroll = useMainScrollController({
    sessionId,
    hasMessages,
    bottomInset,
    contentRightInset,
  });
  const {
    scrollTop,
    viewportHeight,
    showJumpToLatest,
    hasUnseenLatest,
    jumpButtonBottom,
    followLatestRef,
    handleScroll: handleMainScroll,
    markAwayFromLatest,
    markNewOutputAvailable,
    restoreSessionScroll,
    scheduleLiveFollowToLatest,
    scrollRef,
    contentRef,
    scrollToLatest,
    setLatestVisible,
  } = mainScroll;

  useLayoutEffect(() => {
    latestMessageCountRef.current = messages.length;
    hasMessagesRef.current = messages.length > 0;
  });

  const {
    selectionOverlay,
    clearSelectionOverlay,
    scheduleSelectionOverlayUpdate,
    handleAddSelectedText,
  } = useMessageSelectionOverlay({
    scrollRef,
    messageCount: messages.length,
    sessionId,
    onAddSelectedText,
    onSelectionApplied: () => scrollToLatest('smooth'),
  });

  const updateMeasuredRowHeight = useCallback((messageId: string, node: HTMLElement) => {
    const nextHeight = Math.ceil(node.getBoundingClientRect().height);
    if (nextHeight <= 0) return;

    const previousHeight = rowHeightsRef.current[messageId];
    if (Math.abs((previousHeight ?? 0) - nextHeight) <= 1) return;

    rowHeightsRef.current[messageId] = nextHeight;
    setMeasurementVersion((version) => version + 1);
  }, []);

  const assignMessageNode = useCallback(
    (messageId: string, node: HTMLDivElement | null) => {
      const previousNode = measuredRowRefs.current[messageId];
      if (previousNode && previousNode !== node) {
        rowResizeObserverRef.current?.unobserve(previousNode);
      }

      if (!node) {
        delete messageRefs.current[messageId];
        delete measuredRowRefs.current[messageId];
        return;
      }

      messageRefs.current[messageId] = node;
      measuredRowRefs.current[messageId] = node;
      rowResizeObserverRef.current?.observe(node);
      updateMeasuredRowHeight(messageId, node);
    },
    [updateMeasuredRowHeight]
  );

  const handleScroll = useCallback(() => {
    clearSelectionOverlay();
    handleMainScroll();
    // T-1 cursor pagination: trigger load-more when near scroll top
    if (onLoadMore && hasMoreMessages && !loadMoreInFlightRef.current) {
      const el = scrollRef.current;
      if (el && isNearScrollTop(el)) {
        const firstMsg = messages[0];
        const snapshot = { firstId: firstMsg?.id ?? null, scrollHeight: el.scrollHeight };
        prependSnapshotRef.current = snapshot;
        loadMoreInFlightRef.current = true;
        const pending = onLoadMore();
        if (pending) {
          loadMoreWaitingRef.current = true;
          const finish = (appended: boolean) => {
            if (prependSnapshotRef.current !== snapshot) return;
            loadMoreWaitingRef.current = false;
            if (!appended) {
              prependSnapshotRef.current = null;
              loadMoreInFlightRef.current = false;
            }
          };
          void pending.then(finish, () => finish(false));
        }
      }
    }
  }, [clearSelectionOverlay, handleMainScroll, onLoadMore, hasMoreMessages, messages, scrollRef]);

  // T-1 cursor pagination: preserve scroll position after prepend
  useLayoutEffect(() => {
    const snap = prependSnapshotRef.current;
    if (!snap) return;
    const el = scrollRef.current;
    if (!el) {
      prependSnapshotRef.current = null;
      loadMoreInFlightRef.current = false;
      loadMoreWaitingRef.current = false;
      return;
    }
    const firstMsg = messages[0];
    if (loadMoreWaitingRef.current && (firstMsg?.id ?? null) === snap.firstId) {
      snap.scrollHeight = el.scrollHeight;
      return;
    }
    if (firstMsg && firstMsg.id !== snap.firstId) {
      // New messages were prepended — adjust scroll to keep position
      const heightDelta = el.scrollHeight - snap.scrollHeight;
      if (heightDelta > 0) {
        el.scrollTop += heightDelta;
      }
    }
    prependSnapshotRef.current = null;
    loadMoreInFlightRef.current = false;
    loadMoreWaitingRef.current = false;
  }, [messages, scrollRef]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver((entries) => {
      entries.forEach((entry) => {
        const node = entry.target as HTMLElement;
        const messageId = node.dataset.messageId;
        if (messageId) {
          updateMeasuredRowHeight(messageId, node);
        }
      });
    });

    rowResizeObserverRef.current = observer;
    Object.values(measuredRowRefs.current).forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
      rowResizeObserverRef.current = null;
    };
  }, [updateMeasuredRowHeight]);

  const suppressedMessageIds = useMemo(
    () =>
      computeSuppressedOriaCoreMessageIds(
        messages,
        Boolean(oriaCoreTurnPresentation),
        isResponding
      ),
    [oriaCoreTurnPresentation, isResponding, messages]
  );
  const hasLiveRunActivity = Boolean(
    isResponding || activeToolCall || runThreadView?.hasActivity || runBlocks.length
  );
  const messageWindowing = useMessageWindowing({
    enabled: messages.length >= MESSAGE_WINDOWING_MIN_COUNT && !hasLiveRunActivity,
    measurementVersion,
    messages,
    rowHeights: rowHeightsRef.current,
    scrollTop,
    viewportHeight,
    suppressedMessageIds,
  });
  const isMessageWindowingEnabled = messageWindowing.enabled;
  const getWindowedMessageOffset = messageWindowing.getOffsetForMessage;

  const measureLatestTurnRunway = useCallback(() => {
    const turns = turnsRef.current;
    const anchor = runwayMessageId ? messageRefs.current[runwayMessageId] : null;
    if (!runwayMessageId || !turns || viewportHeight <= 0) {
      setRunwayHeight(0);
      return;
    }
    const offset = getWindowedMessageOffset(runwayMessageId);
    const turnHeight =
      isMessageWindowingEnabled && typeof offset === 'number'
        ? messageWindowing.totalHeight - offset
        : anchor
          ? turns.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top
          : 0;
    // Keep a short active answer above the composer, then consume the runway
    // as this turn grows. Earlier turns retain their natural row heights.
    const availableHeight = Math.max(0, viewportHeight - bottomInset);
    const nextHeight = Math.round(Math.min(144, Math.max(0, availableHeight * 0.72 - turnHeight)));
    setRunwayHeight((current) => (current === nextHeight ? current : nextHeight));
  }, [
    bottomInset,
    getWindowedMessageOffset,
    isMessageWindowingEnabled,
    messageWindowing.totalHeight,
    runwayMessageId,
    viewportHeight,
  ]);

  useLayoutEffect(() => {
    measureLatestTurnRunway();
    const turns = turnsRef.current;
    if (!turns || !runwayMessageId || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measureLatestTurnRunway);
    observer.observe(turns);
    return () => observer.disconnect();
  }, [measureLatestTurnRunway, runwayMessageId]);

  const userMessages = useMemo(
    () => messages.filter((message) => message.role === 'user'),
    [messages]
  );

  useLayoutEffect(() => {
    previousMessageCountRef.current = latestMessageCountRef.current;
    previousAutoSessionIdRef.current = sessionId;

    return restoreSessionScroll({ skip: Boolean(focusMessageId) });
  }, [focusMessageId, restoreSessionScroll, sessionId]);

  const scrollToMessageAndFlash = useCallback(
    (messageId: string, behavior: ScrollBehavior = 'smooth') => {
      const element = scrollRef.current;
      if (!element) return;

      if (isMessageWindowingEnabled) {
        const offsetTop = getWindowedMessageOffset(messageId);
        if (typeof offsetTop === 'number') {
          element.scrollTo({
            top: Math.max(0, offsetTop - element.clientHeight * 0.28),
            behavior,
          });
          if (isScrollable(element) && !isNearScrollBottom(element)) markAwayFromLatest();
          setHighlightedMessageId(messageId);

          if (highlightTimerRef.current) {
            clearTimeout(highlightTimerRef.current);
          }
          highlightTimerRef.current = setTimeout(() => {
            setHighlightedMessageId((current) => (current === messageId ? '' : current));
            highlightTimerRef.current = null;
          }, MESSAGE_HIGHLIGHT_MS);
          return;
        }
      }

      const target = messageRefs.current[messageId];
      if (!target) return;

      target.scrollIntoView({ behavior, block: 'center' });
      if (isScrollable(element) && !isNearScrollBottom(element)) markAwayFromLatest();
      setHighlightedMessageId(messageId);

      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMessageId((current) => (current === messageId ? '' : current));
        highlightTimerRef.current = null;
      }, MESSAGE_HIGHLIGHT_MS);
    },
    [getWindowedMessageOffset, isMessageWindowingEnabled, markAwayFromLatest, scrollRef]
  );

  const handleRailNavigate = useCallback(
    (messageId: string, behavior?: ScrollBehavior) => {
      scrollToMessageAndFlash(messageId, behavior);
    },
    [scrollToMessageAndFlash]
  );

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!focusMessageId || !sessionId || !element) return undefined;

    const frame = window.requestAnimationFrame(() => scrollToMessageAndFlash(focusMessageId));
    return () => window.cancelAnimationFrame(frame);
  }, [focusMessageId, focusNonce, scrollToMessageAndFlash, scrollRef, sessionId]);

  // Codex-style scroll-to-step: when a run step is focused (e.g. from the
  // progress popover or a thread item), scroll the main output to that step's
  // run block and flash it, instead of only highlighting the popover row.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !focusStepIds?.length) return undefined;

    const frame = window.requestAnimationFrame(() => {
      let target: HTMLElement | null = null;
      for (const stepId of focusStepIds) {
        const escaped =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(stepId)
            : stepId.replace(/"/g, '\\"');
        const node = element.querySelector<HTMLElement>(`[data-run-step-id="${escaped}"]`);
        if (node) {
          target = node;
          break;
        }
      }
      if (!target) return;

      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (isScrollable(element) && !isNearScrollBottom(element)) markAwayFromLatest();
      const stepId = target.dataset.runStepId ?? '';
      setHighlightedStepId(stepId);

      if (stepHighlightTimerRef.current) {
        clearTimeout(stepHighlightTimerRef.current);
      }
      stepHighlightTimerRef.current = setTimeout(() => {
        setHighlightedStepId((current) => (current === stepId ? '' : current));
        stepHighlightTimerRef.current = null;
      }, MESSAGE_HIGHLIGHT_MS);
    });

    return () => window.cancelAnimationFrame(frame);
    // focusStepNonce drives re-focus even when the ids are unchanged.
  }, [focusStepNonce, focusStepIds, markAwayFromLatest, scrollRef]);

  const threadFindMatchIds = useMemo(
    () => findThreadMatchMessageIds(messages, findQuery, language),
    [messages, findQuery, language]
  );
  const findActiveIndex = useMemo(() => {
    if (!findActiveMessageId) return 0;
    const index = threadFindMatchIds.indexOf(findActiveMessageId);
    return index === -1 ? 0 : index + 1;
  }, [findActiveMessageId, threadFindMatchIds]);

  const handleFindQueryChange = useCallback(
    (value: string) => {
      setFindQuery(value);
      setFindActiveMessageId(findThreadMatchMessageIds(messages, value, language)[0] ?? null);
    },
    [messages, language]
  );

  const handleFindStep = useCallback(
    (forward: boolean) => {
      setFindActiveMessageId((current) =>
        stepThreadFindMatch(threadFindMatchIds, current, forward)
      );
      setFindScrollNonce((nonce) => nonce + 1);
    },
    [threadFindMatchIds]
  );

  const closeThreadFind = useCallback(() => {
    setFindOpen(false);
    setFindQuery('');
    setFindActiveMessageId(null);
  }, []);

  useLayoutEffect(() => {
    if (!findActiveMessageId || !sessionId) return undefined;
    const frame = window.requestAnimationFrame(() => scrollToMessageAndFlash(findActiveMessageId));
    return () => window.cancelAnimationFrame(frame);
  }, [findActiveMessageId, findScrollNonce, scrollToMessageAndFlash, sessionId]);

  // While the thread list is mounted it owns Cmd/Ctrl+F; the global
  // FindInPageBar yields via the shared claim.
  useEffect(() => claimChatThreadFind(), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isMod = event.metaKey || event.ctrlKey;
      const isFind = isMod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
      if (event.defaultPrevented || ((isFind || event.key === 'Escape') && isSettingsFindClaimed()))
        return;
      if (isFind) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (findOpenRef.current) {
          setFindFocusToken((token) => token + 1);
        } else {
          setFindOpen(true);
        }
        return;
      }
      if (event.key === 'Escape' && findOpenRef.current && !isMod) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeThreadFind();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeThreadFind]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !sessionId) return;

    if (previousAutoSessionIdRef.current !== sessionId) {
      previousAutoSessionIdRef.current = sessionId;
      previousMessageCountRef.current = messages.length;
      return;
    }

    const previousMessageCount = previousMessageCountRef.current;
    const messageCountIncreased = messages.length > previousMessageCount;
    previousMessageCountRef.current = messages.length;

    const lastMessage = messages[messages.length - 1];
    const userJustSent = messageCountIncreased && lastMessage?.role === 'user';
    // Follow is released by user intent, not by content growth crossing 64px.
    // A new user turn explicitly opts back in; other output respects reading.
    const shouldFollowLatest = userJustSent || followLatestRef.current;

    // Only follow on new message rows to avoid streaming-time scroll jitter.
    if (shouldFollowLatest && messageCountIncreased) {
      scrollToLatest(userJustSent ? 'smooth' : 'auto');
      return;
    }

    if (messageCountIncreased) {
      markNewOutputAvailable();
    }
  }, [followLatestRef, markNewOutputAvailable, messages, scrollRef, scrollToLatest, sessionId]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !sessionId) return undefined;

    const hasLiveOutput = Boolean(
      isResponding ||
      streamingText ||
      activeToolCall ||
      runThreadView?.hasActivity ||
      runBlocks.length
    );
    if (!hasLiveOutput) return undefined;

    const shouldFollowLatest = followLatestRef.current;
    if (!shouldFollowLatest) {
      if (hasMessagesRef.current || isResponding) {
        markNewOutputAvailable();
      }
      return undefined;
    }

    setLatestVisible();
    scheduleLiveFollowToLatest();

    return undefined;
  }, [
    activeToolCall,
    isResponding,
    markNewOutputAvailable,
    runBlocks,
    runThreadView,
    scheduleLiveFollowToLatest,
    followLatestRef,
    scrollRef,
    sessionId,
    setLatestVisible,
    streamingText,
  ]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
      if (stepHighlightTimerRef.current) {
        clearTimeout(stepHighlightTimerRef.current);
      }
    },
    []
  );

  const _activeToolCoveredByRunActivity = Boolean(
    activeToolCall &&
    (runThreadView?.items.some(
      (item) =>
        item.status === 'running' &&
        (item.title === activeToolCall.toolName || item.toolName === activeToolCall.toolName)
    ) ||
      runBlocks.some(
        (block) =>
          block.kind === 'tool' &&
          block.status === 'running' &&
          block.title === activeToolCall.toolName
      ))
  );

  const _shouldPlaceLiveBlocksBeforeFinalAnswer =
    Boolean(runThreadView?.hasActivity || runBlocks.length) &&
    !isResponding &&
    messages.length > 0 &&
    messages[messages.length - 1]?.role === 'assistant';

  const empty = {
    zh: {
      progress: '\u8fd0\u884c\u8fdb\u5ea6',
      running: '\u6b63\u5728\u6267\u884c',
      complete: '\u5df2\u5b8c\u6210',
      error: '\u9700\u8981\u5904\u7406',
      steps: '\u4e2a\u6b65\u9aa4',
      sourceNewccNative: 'Oria \u539f\u751f',
      sourceFallback: '\u5907\u7528\u901a\u9053',
      sourcePreview: '\u6d4f\u89c8\u5668\u9884\u89c8',
      jumpLatest: '\u6eda\u52a8\u5230\u6700\u65b0\u6d88\u606f',
      newOutput: '\u6709\u65b0\u8f93\u51fa',
      addToChat: '\u6dfb\u52a0\u5230\u804a\u5929',
      firstTurnPending: '\u6b63\u5728\u7b49\u5f85 Oria Core \u54cd\u5e94\u2026',
    },
    en: {
      progress: 'Progress',
      running: 'Running',
      complete: 'Complete',
      error: 'Needs attention',
      steps: 'steps',
      sourceNewccNative: 'Oria Native',
      sourceFallback: 'Fallback',
      sourcePreview: 'Browser preview',
      jumpLatest: 'Scroll to latest message',
      newOutput: 'New output',
      addToChat: 'Add to chat',
      firstTurnPending: 'Waiting for Oria Core\u2026',
    },
  }[language === 'zh' ? 'zh' : 'en'];

  return (
    <div data-message-list-shell className="relative min-h-0 flex-1 overflow-hidden">
      {/* D17 顶部渐隐：Codex _MainContentTopFade 16px、z-20、滚动显现
        （MainContentTopFade h-16px opacity 0 默认；NC 以 scrollTop>0 驱动 visible）。 */}
      <ScrollFade edge="top" size={16} visible={scrollTop > 0} zIndexClassName="z-20" />
      <section
        key={sessionId}
        data-message-scroll
        ref={scrollRef}
        tabIndex={0}
        onScroll={handleScroll}
        onMouseUp={scheduleSelectionOverlayUpdate}
        onKeyUp={scheduleSelectionOverlayUpdate}
        className="oria-thread-switch-fade h-full min-h-0 w-full overflow-y-auto bg-app [overflow-anchor:none] focus:outline-none"
        style={{ paddingRight: contentRightInset || undefined }}
      >
        <AnimatePresence>
          {selectionOverlay && (
            <MessageSelectionOverlay
              key="message-selection"
              selection={selectionOverlay}
              label={empty.addToChat}
              onAdd={handleAddSelectedText}
            />
          )}
        </AnimatePresence>
        <div
          data-message-list-content
          ref={contentRef}
          className="message-list-fade mx-auto flex min-h-full w-full flex-col pt-8"
          style={{ maxWidth: chatMaxWidth, paddingBottom: bottomInset }}
        >
          {!hasMessages && !timelineTail && !isResponding && !suppressWelcome && !isStreaming ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-6 pb-32">
              <div className="flex w-full justify-center [--thread-content-max-width:100%]">
                <UsageWelcomeDashboard
                  language={language === 'zh' ? 'zh' : 'en'}
                  heroVisual={heroVisual}
                  recentProjectName={selectedProject?.name}
                  recentProjectWorkspace={
                    selectedProject
                      ? {
                          projectId: selectedProject.id,
                          workspacePath: selectedProject.rootPath,
                          workspaceName: selectedProject.name,
                        }
                      : undefined
                  }
                  onSelectPrompt={onSelectPrompt}
                  onOpenWorkspace={onOpenWorkspace}
                  onSwitchToBots={onSwitchToBots}
                />
              </div>
            </div>
          ) : !hasMessages && !timelineTail && (isResponding || suppressWelcome || isStreaming) ? (
            <div
              data-first-turn-pending
              role="status"
              aria-live="polite"
              className="flex flex-1 flex-col items-center justify-center gap-3 pb-32 text-sm text-text-400"
            >
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-border-hairline border-t-text-300" />
              <span>{empty.firstTurnPending}</span>
            </div>
          ) : (
            <>
              <ActivityProfileContext.Provider
                value={oriaCoreProfile && oriaCoreProfile !== 'default' ? oriaCoreProfile : null}
              >
                <ProposalDecisionContext.Provider
                  value={{
                    onSubmitDecision: onSubmitProposalDecision,
                    disabled: isResponding || isStreaming,
                  }}
                >
                  <div
                    ref={turnsRef}
                    data-message-turns
                    className="flex min-w-0 flex-col [--thread-content-max-width:100%]"
                  >
                    <MessageRows
                      sessionId={sessionId}
                      messages={messages}
                      isResponding={isResponding}
                      isStreaming={isStreaming}
                      streamingText={streamingText}
                      streamingSource={streamingSource}
                      language={language}
                      selectedProject={selectedProject}
                      activeToolCall={activeToolCall}
                      isPendingApproval={isPendingApproval}
                      runBlocks={runBlocks}
                      turnOutcomeIndex={turnOutcomeIndex}
                      runThreadView={runThreadView}
                      subagentActivityGroups={subagentActivityGroups}
                      liveSubagentActivity={liveSubagentActivity}
                      onOpenSubagent={onOpenSubagent}
                      liveThinkingText={liveThinkingText}
                      liveThinkingStartedAt={liveThinkingStartedAt}
                      liveTurnSegments={liveTurnSegments}
                      oriaCoreTurnPresentation={oriaCoreTurnPresentation}
                      onOpenProgress={onOpenProgress}
                      expandedItemState={expandedItemState}
                      highlightedMessageId={highlightedMessageId}
                      highlightedStepId={highlightedStepId}
                      windowingEnabled={messageWindowing.enabled}
                      windowedRows={messageWindowing.rows}
                      totalHeight={messageWindowing.totalHeight}
                      copy={empty}
                      onAssignMessageNode={assignMessageNode}
                      onApprove={onApprove}
                      onReject={onReject}
                      approvalPlacements={approvalPlacements}
                      renderApprovalCard={renderApprovalCard}
                      onSelectDiffFile={onSelectDiffFile}
                      onOpenChanges={onOpenChanges}
                      onOpenPreview={onOpenPreview}
                      onOpenTerminal={onOpenTerminal}
                      onNavigateWorkspace={onNavigateWorkspace}
                      onOpenSession={onOpenSession}
                      proposalApplyWorkspaceRoot={proposalApplyWorkspaceRoot}
                      oriaCoreProfile={oriaCoreProfile}
                      onOpenSkillPreview={onOpenSkillPreview}
                      onEditAndRegenerate={onEditAndRegenerate}
                      onApplyPlan={onApplyPlan}
                      onExpandedItemChange={onExpandedItemChange}
                      onBranchToNewChat={onBranchToNewChat}
                    />
                  </div>
                </ProposalDecisionContext.Provider>
              </ActivityProfileContext.Provider>
              {timelineTail}
              {runwayMessageId && (
                <div
                  data-latest-turn-runway={runwayMessageId}
                  aria-hidden="true"
                  className="shrink-0"
                  style={{ minHeight: runwayHeight }}
                />
              )}
              {!messageWindowing.enabled && <div ref={endRef} />}
            </>
          )}
        </div>
      </section>
      {showJumpToLatest && hasMessages && (
        <MessageJumpToLatestButton
          bottom={jumpButtonBottom}
          hasUnseenLatest={hasUnseenLatest}
          jumpLabel={empty.jumpLatest}
          newOutputLabel={empty.newOutput}
          onClick={() => scrollToLatest('smooth')}
        />
      )}
      {findOpen && (
        <ThreadFindBar
          language={language}
          query={findQuery}
          matchCount={threadFindMatchIds.length}
          activeIndex={findActiveIndex}
          focusToken={findFocusToken}
          onQueryChange={handleFindQueryChange}
          onStep={handleFindStep}
          onClose={closeThreadFind}
        />
      )}
      {showUserMessageNavigationRail && (
        <UserMessageNavigationRail
          messages={userMessages}
          language={language}
          scrollRef={scrollRef}
          onNavigate={handleRailNavigate}
        />
      )}
    </div>
  );
}

export const MessageList = memo(MessageListComponent);
