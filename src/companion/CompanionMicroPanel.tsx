import { CompactSlashCommandMenu, useCompactSlashCompletion } from '../widgets/composer';
import { CompanionMissionStrip } from './CompanionMissionStrip';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Lightbulb,
  AudioLines,
  Check,
  ChevronDown,
  Mic,
  Moon,
  Pin,
  ScanEye,
  Square,
  X,
} from 'lucide-react';
import { CompanionMarkdown } from './CompanionMarkdown';
import { useCompanionDraft, type CompanionDraft } from './useCompanionDraft';
import { CompanionScreenDialog } from './CompanionScreenDialog';
import { CompanionPortrait, CompanionGroupStack } from './CompanionPortrait';
import { sanitizeBrandDisplayText } from '../shared/brand';
import { extractUserMessageDisplay, userMessageDisplayText } from '../shared/utils';
import { useQuietMode, useEnglishUi } from './companionPeek';
import {
  companionAssistantText,
  companionDraftScope,
  isCompanionTurnRunning as isRunning,
  type CompanionConversationMessage,
  type CompanionMissionSnapshot,
  type CompanionTargetRef,
  type CompanionTargetSummary,
  type CompanionTurnState,
} from '../../electron/shared/companion';
type ContextApi = {
  cancelQuickMessage?: (target?: CompanionTargetRef) => Promise<boolean>;
  selectTarget?: (target: CompanionTargetRef) => Promise<boolean>;
  sendQuickMessageWithContext?: (input: {
    message: string;
    draftScope?: string;
    imageDataUrl?: string;
    imageTitle?: string;
    target?: CompanionTargetRef;
  }) => Promise<void>;
};

function TargetAvatar({
  target,
  targets,
  variant = 'list',
}: {
  target: CompanionTargetSummary;
  targets?: CompanionTargetSummary[];
  variant?: 'list' | 'header';
}) {
  const state = target.running ? 'working' : 'idle';
  if (target.ref.kind === 'group') {
    return <CompanionGroupStack group={target} targets={targets} variant={variant} state={state} />;
  }
  return (
    <CompanionPortrait
      className={`companion-target-avatar ${target.appearance?.photoDataUrl ? 'is-photo' : 'is-vector'}`}
      appearance={target.appearance}
      profile={target.ref.kind === 'bot' ? target.ref.profileId : null}
      state={state}
    />
  );
}

type PendingPrompt = {
  id: string;
  text: string;
  scope: string;
  draft: CompanionDraft;
  previousIds: Set<string>;
};

const SCREEN_HINT_KEY = 'oria:companion:screen-hint-seen:v1';

export function CompanionMicroPanel({
  snapshot,
  fallbackTurnState,
  onSendStart,
  screenReady = true,
  expanded,
  focusRequest,
  ideaRequested = false,
  quickShortcut,
  onRestore,
  onClose,
  onSetPinned,
  dreamBubble = null,
  onMuteDreamToday,
}: {
  snapshot: CompanionMissionSnapshot | null;
  fallbackTurnState?: CompanionTurnState;
  onSendStart?: () => void;
  screenReady?: boolean;
  expanded?: boolean;
  focusRequest?: number;
  ideaRequested?: boolean;
  quickShortcut?: string | null;
  onRestore: () => void;
  onClose?: () => void;
  onSetPinned?: (pinned: boolean) => void;
  dreamBubble?: CompanionMissionSnapshot['dreamBubble'];
  onMuteDreamToday?: () => void;
}) {
  const en = useEnglishUi();
  const t = (zh: string, english: string) => (en ? english : zh);
  const language = en ? 'en' : 'zh';
  const displayPrompt = (text: string) => userMessageDisplayText(text, '', language).trim();
  const [quietMode, toggleQuietMode] = useQuietMode();
  const [pinned, setPinned] = useState(false);
  const [dismissedDreamId, setDismissedDreamId] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [screenHint, setScreenHint] = useState(
    () => localStorage.getItem(SCREEN_HINT_KEY) !== 'true'
  );
  const dismissScreenHint = () => {
    localStorage.setItem(SCREEN_HINT_KEY, 'true');
    setScreenHint(false);
  };
  const [message, setMessage] = useState('');
  const [reply, setReply] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [history, setHistory] = useState<CompanionConversationMessage[]>([]);
  const [pending, setPending] = useState<PendingPrompt | null>(null);
  const [requestedTargetId, setRequestedTargetId] = useState<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [switchError, setSwitchError] = useState('');
  const listboxId = useId();
  const pendingRef = useRef<PendingPrompt | null>(null);
  const runningPromptRef = useRef<PendingPrompt | null>(null);
  const isNearBottom = useRef(true);
  const promptCounter = useRef(0);
  const conversationRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const targets = snapshot?.targets ?? [];
  const switchable = targets.length > 1;
  const targetKinds = [
    ['chief', t('主助手', 'Chief')],
    ['bot', t('机器人', 'Bots')],
    ['group', t('群聊', 'Groups')],
  ] as const;
  // Flat option order (chief → bot → group) shared by rendering and keyboard navigation.
  const orderedTargets = targetKinds.flatMap(([kind]) =>
    targets.filter((target) => target.ref.kind === kind)
  );
  const activeTargetId = snapshot?.activeTargetId ?? 'chief';
  const scope = companionDraftScope(snapshot);
  const switchSequence = useRef(0);
  const switchingTarget = !!requestedTargetId && requestedTargetId !== activeTargetId;
  const activeTarget = targets.find((target) => target.id === activeTargetId);
  const isGroup = activeTarget?.ref.kind === 'group' || activeTargetId.startsWith('group:');
  const unavailableTarget = activeTargetId !== 'chief' && !activeTarget;
  const attachmentsBlocked = isGroup || unavailableTarget || switchingTarget;
  const {
    currentDraft,
    input,
    setInput,
    peek,
    droppedFile,
    visibleLookup,
    lookupIssue,
    readError,
    busy: readingAttachment,
    capture,
    dismissIssue,
    removeAttachment,
    readDrop,
    beginSend,
    settleSend,
  } = useCompanionDraft(scope, attachmentsBlocked, en, screenReady);
  const [zoom, setZoom] = useState(false);
  const [reviewAttachment, setReviewAttachment] = useState(false);
  useLayoutEffect(() => {
    setReviewAttachment(false);
  }, [scope, peek, droppedFile, expanded]);
  const choice = lookupIssue && 'sources' in lookupIssue ? lookupIssue : undefined;
  const closeScreenDialog = () => {
    setZoom(false);
    dismissIssue();
  };
  useLayoutEffect(() => {
    if (expanded === false) {
      setZoom(false);
      dismissIssue();
    }
  }, [expanded, dismissIssue]);
  const memberLabel = (count: number) => t(`${count}人`, `${count} members`);
  const activeConversation =
    snapshot?.activeTargetConversation ??
    (activeTargetId === 'chief' ? snapshot?.chiefConversation : undefined);
  const activeTurn =
    snapshot?.activeTargetTurnState ??
    (activeTargetId === 'chief' ? snapshot?.chiefTurnState : undefined);
  const activeSessionId =
    snapshot?.activeTargetSessionId ??
    (activeTargetId === 'chief' ? snapshot?.chiefSessionId : undefined);
  const turn =
    activeTargetId === 'chief' && (isRunning(fallbackTurnState) || !isRunning(activeTurn))
      ? (fallbackTurnState ?? activeTurn)
      : activeTurn;
  const activeRunning = isRunning(activeTurn);
  const fallbackRunning = isRunning(fallbackTurnState);
  const matchedPrompt =
    pending &&
    activeConversation?.find(
      (entry) =>
        entry.role === 'user' &&
        displayPrompt(entry.text) === displayPrompt(pending.text) &&
        !pending.previousIds.has(entry.id)
    );
  const lastAssistantId = activeConversation?.findLast((entry) => entry.role === 'assistant')?.id;
  const newAssistant =
    pending &&
    activeConversation?.some(
      (entry) => entry.role === 'assistant' && !pending.previousIds.has(entry.id)
    );
  const turnCompleted =
    !!pending &&
    !activeRunning &&
    ((matchedPrompt && !fallbackRunning) ||
      newAssistant ||
      (runningPromptRef.current === pending &&
        (activeTurn?.status === 'idle' || activeTurn?.status === 'error')));
  const sending = (!turnCompleted && !!pending) || isRunning(turn) || cancelling;
  const deliveredHistory = activeConversation
    ? history.filter(
        (entry) =>
          !activeConversation.some(
            (message) =>
              message.role === entry.role &&
              (entry.role === 'user'
                ? displayPrompt(message.text) === displayPrompt(entry.text)
                : companionAssistantText(message.text, language) ===
                  companionAssistantText(entry.text, language))
          )
      )
    : history;
  const conversation = [...(activeConversation ?? []), ...deliveredHistory];
  if (pending && !matchedPrompt && !newAssistant && !turnCompleted)
    conversation.push({ id: pending.id, role: 'user', text: pending.text });
  const lastMessage = conversation.at(-1);
  const draft = companionAssistantText(turn?.streamingText || reply, language);
  const streamingText =
    isRunning(turn) &&
    draft &&
    !(
      lastMessage?.role === 'assistant' &&
      companionAssistantText(lastMessage.text, language) === draft
    )
      ? draft
      : '';
  const displayError = readError || message || turn?.error;
  const targetName = activeTarget?.name || snapshot?.chiefBotAppearance?.name || 'Oria';
  const [listening, setListening] = useState(false);
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const slashCompletion = useCompactSlashCompletion(input, isComposerFocused, language, setInput);
  const voiceCapture = useRef<{
    api: NonNullable<ElectronAPI['voiceInput']>;
    handsFree: boolean;
    stopping: boolean;
    release: () => void;
  } | null>(null);
  const cancelVoice = useCallback(() => {
    const capture = voiceCapture.current;
    if (!capture) return;
    voiceCapture.current = null;
    capture.release();
    setListening(false);
    void capture.api.cancel?.().catch(() => {});
  }, []);
  useLayoutEffect(() => () => cancelVoice(), [activeTargetId, activeSessionId, cancelVoice]);
  useLayoutEffect(() => {
    if (voiceCapture.current?.handsFree && (currentDraft.attachment || readingAttachment))
      cancelVoice();
  }, [currentDraft.attachment, readingAttachment, cancelVoice]);
  useLayoutEffect(() => {
    if (expanded === false) cancelVoice();
  }, [expanded, cancelVoice]);
  const [showTooltip, setShowTooltip] = useState(false);
  const tooltipId = useId();
  const tooltipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasHistory = !!(conversation.length || streamingText || lookupIssue || displayError);
  const hasContent = hasHistory || visibleLookup || droppedFile || peek;
  const phase =
    turn?.status === 'tool'
      ? t('正在调用工具…', 'Using tools…')
      : turn?.status === 'streaming'
        ? t('正在生成回复…', 'Writing a reply…')
        : t('思考中…', 'Thinking…');
  const engineStatus = snapshot?.engineStatus;
  const headerStatus = quietMode
    ? t('免打扰已开启', 'Quiet mode is on')
    : sending
      ? phase
      : engineStatus === 'starting'
        ? t('引擎启动中…', 'Engine starting…')
        : engineStatus === 'ready'
          ? t('在线', 'Online')
          : t('引擎未连接', 'Engine disconnected');
  const screenAttached = visibleLookup?.ok === true;
  const hideTooltip = () => {
    clearTimeout(tooltipTimer.current);
    setShowTooltip(false);
  };
  useEffect(() => () => clearTimeout(tooltipTimer.current), []);
  const submittedRef = useRef<PendingPrompt | null>(null);
  const finishPending = useCallback(() => {
    const submitted = submittedRef.current;
    if (submitted) settleSend(submitted.scope, submitted.id);
    submittedRef.current = null;
    pendingRef.current = null;
    runningPromptRef.current = null;
    setPending(null);
    setReply('');
  }, [settleSend]);
  const rollback = useCallback(
    (error: string) => {
      const failed = pendingRef.current;
      if (failed) settleSend(failed.scope, failed.id, failed.draft);
      finishPending();
      setMessage(error);
    },
    [finishPending, settleSend]
  );
  const knownSessions = useRef(new Set<string>());
  useLayoutEffect(() => {
    if (activeSessionId) knownSessions.current.add(activeSessionId);
  }, [activeSessionId]);
  useEffect(() => {
    const agent = window.electronAPI?.agent;
    // The offline private route allocates its own engine session. A known
    // previous conversation's events must never complete the current prompt.
    const acceptsEvent = (sessionId: string) =>
      pendingRef.current?.scope === scope &&
      (!sessionId ||
        sessionId === activeSessionId ||
        (!isGroup && !knownSessions.current.has(sessionId)));
    const offDelta = agent?.onDelta?.((event) => {
      if (acceptsEvent(event.sessionId)) setReply(event.accumulated || event.delta);
    });
    const offFinish = agent?.onFinish?.((event) => {
      const prompt = pendingRef.current;
      if (!prompt || !acceptsEvent(event.sessionId)) return;
      setHistory((previous) =>
        [
          ...previous,
          { id: prompt.id, role: 'user' as const, text: prompt.text },
          ...(event.content
            ? [
                {
                  id: `${prompt.id}:reply`,
                  role: 'assistant' as const,
                  text: event.content,
                },
              ]
            : []),
        ].slice(-8)
      );
      finishPending();
    });
    const offError = agent?.onError?.((event) => {
      if (acceptsEvent(event.sessionId)) rollback(event.error);
    });
    return () => {
      offDelta?.();
      offFinish?.();
      offError?.();
    };
  }, [finishPending, rollback, scope, activeSessionId, isGroup]);
  useLayoutEffect(() => {
    if (activeRunning && pending) runningPromptRef.current = pending;
    if (turnCompleted) {
      setHistory([]);
      finishPending();
    }
  }, [activeRunning, pending, turnCompleted, finishPending]);
  const scopeVersion = useRef(0);
  useLayoutEffect(() => {
    scopeVersion.current++;
    switchSequence.current++;
    setRequestedTargetId(null);
    setHistory([]);
    setMessage('');
    setCancelling(false);
    setZoom(false);
    finishPending();
  }, [scope, finishPending]);
  useEffect(() => {
    if (deliveredHistory.length !== history.length)
      setHistory((current) => (current === history ? deliveredHistory : current));
  }, [deliveredHistory, history]);
  useLayoutEffect(() => {
    if (activeTurn?.status === 'idle' || newAssistant || lastAssistantId) setReply('');
  }, [activeTurn?.status, newAssistant, lastAssistantId]);
  useEffect(() => {
    if (!switcherOpen) return;
    const dismiss = (event: MouseEvent) => {
      if (!switcherRef.current?.contains(event.target as Node)) setSwitcherOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat
      )
        return;
      event.preventDefault();
      setSwitcherOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', dismiss);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', dismiss);
      document.removeEventListener('keydown', onKey);
    };
  }, [switcherOpen]);
  useLayoutEffect(() => {
    const list = listboxRef.current;
    const anchor = switcherRef.current;
    if (!switcherOpen || !list || !anchor) return;
    const position = () => {
      const bounds = anchor.getBoundingClientRect();
      const above = bounds.top - 13;
      const below = window.innerHeight - bounds.bottom - 13;
      list.dataset.direction = above > below ? 'up' : 'down';
      list.style.maxHeight = Math.min(260, Math.max(above, below)) + 'px';
    };
    position();
    list.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    const panel = anchor.closest('.companion-panel');
    if (panel) observer?.observe(panel);
    window.addEventListener('resize', position);
    panel?.addEventListener('animationend', position);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', position);
      panel?.removeEventListener('animationend', position);
    };
  }, [switcherOpen]);
  useEffect(() => {
    if (!switchError) return;
    const timer = setTimeout(() => setSwitchError(''), 4000);
    return () => clearTimeout(timer);
  }, [switchError]);
  const failSwitch = useCallback(
    (ticket: number) => {
      if (ticket !== switchSequence.current) return;
      switchSequence.current++;
      setRequestedTargetId(null);
      setSwitchError(
        en ? 'Switch failed. Reverted to the previous target.' : '切换失败，已恢复原对话对象'
      );
    },
    [en]
  );
  useEffect(() => {
    if (!switchingTarget) return;
    const ticket = switchSequence.current;
    const timer = setTimeout(() => failSwitch(ticket), 8000);
    return () => clearTimeout(timer);
  }, [switchingTarget, requestedTargetId, failSwitch]);
  const selectTarget = (target: CompanionTargetSummary) => {
    setSwitcherOpen(false);
    triggerRef.current?.focus();
    if (target.id === activeTargetId && !switchingTarget) return;
    cancelVoice();
    setSwitchError('');
    // selectTarget acknowledges forwarding. Only a mission snapshot confirms
    // the destination session, so never show another identity over this draft.
    const ticket = ++switchSequence.current;
    setRequestedTargetId(target.id === activeTargetId ? null : target.id);
    const api = window.electronAPI?.companion as ContextApi | undefined;
    try {
      const requested = api?.selectTarget?.(target.ref);
      if (!requested) return failSwitch(ticket);
      void requested
        .then((ok) => {
          if (!ok) failSwitch(ticket);
        })
        .catch(() => failSwitch(ticket));
    } catch {
      failSwitch(ticket);
    }
  };
  const scrollToBottom = useCallback(() => {
    const view = conversationRef.current;
    if (view && isNearBottom.current) view.scrollTop = view.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    const view = conversationRef.current;
    if (!view || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(scrollToBottom);
    observer.observe(view);
    return () => observer.disconnect();
  }, [hasHistory, scrollToBottom]);
  useEffect(() => {
    const frame = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(frame);
  }, [
    conversation.length,
    lastMessage?.id,
    lastMessage?.text,
    streamingText,
    sending,
    turn?.status,
    turn?.activeTool,
    peek,
    visibleLookup,
    displayError,
    scrollToBottom,
  ]);
  useEffect(() => {
    let frame: number;
    const revealLatest = () => {
      if (document.visibilityState === 'hidden' && !expanded) return;
      isNearBottom.current = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(scrollToBottom);
    };
    if (expanded) revealLatest();
    window.addEventListener('focus', revealLatest);
    document.addEventListener('visibilitychange', revealLatest);
    return () => {
      window.removeEventListener('focus', revealLatest);
      document.removeEventListener('visibilitychange', revealLatest);
      cancelAnimationFrame(frame);
    };
  }, [expanded, scrollToBottom]);
  const send = async (action?: string) => {
    if (
      pendingRef.current ||
      isRunning(turn) ||
      cancelling ||
      readingAttachment ||
      switchingTarget ||
      unavailableTarget ||
      choice ||
      zoom
    )
      return;
    const screen = !isGroup && visibleLookup?.ok ? visibleLookup : undefined;
    const question =
      (action ?? input).trim() ||
      (peek || screen || droppedFile
        ? t('请分析附带的内容。', 'Please analyze the attached content.')
        : '');
    if (!question) return;
    const safeTitle = peek?.title.replace(/["<>\r\n]/g, '_');
    const material = peek?.content?.replace(
      /<\/oria-attached-material>/gi,
      '&lt;/oria-attached-material>'
    );
    // Reuses the existing attachment annotation so the bubble renders a 📎 chip, not raw markup.
    const fileContext = droppedFile
      ? `\n\n[User attached file: ${(droppedFile.path || droppedFile.title).replace(/[\][\r\n]+/g, '_')}]`
      : '';
    const text =
      (!peek?.imageDataUrl && material
        ? `${question}\n\n<oria-attached-material title="${safeTitle}">\n${material}\n</oria-attached-material>`
        : question) + fileContext;
    const api = window.electronAPI?.companion as ContextApi | undefined;
    const prompt: PendingPrompt = {
      id: `companion:${++promptCounter.current}`,
      text,
      scope,
      draft: currentDraft,
      previousIds: new Set(activeConversation?.map((entry) => entry.id)),
    };
    onSendStart?.();
    isNearBottom.current = true;
    pendingRef.current = prompt;
    setPending(prompt);
    beginSend(prompt.id);
    setMessage('');
    try {
      if (api?.sendQuickMessageWithContext) {
        await api.sendQuickMessageWithContext({
          message: text,
          draftScope: scope,
          // Group sends are text-only.
          ...(isGroup
            ? {}
            : peek?.imageDataUrl
              ? { imageDataUrl: peek.imageDataUrl, imageTitle: peek.title }
              : screen
                ? { imageDataUrl: screen.dataUrl, imageTitle: screen.title }
                : {}),
          ...(activeTarget ? { target: activeTarget.ref } : {}),
        });
      } else if (
        window.electronAPI?.sendQuickMessage &&
        activeTargetId === 'chief' &&
        !currentDraft.attachment
      ) {
        await window.electronAPI.sendQuickMessage(text);
      } else {
        throw new Error();
      }
      if (pendingRef.current === prompt) submittedRef.current = prompt;
      else settleSend(scope, prompt.id);
    } catch (error) {
      if (pendingRef.current !== prompt) settleSend(scope, prompt.id, prompt.draft);
      if (pendingRef.current === prompt) {
        const heading = t('发送失败，请重试', 'Failed to send. Please try again.');
        const detail =
          error instanceof Error
            ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
            : '';
        rollback(detail ? `${heading} · ${detail}` : heading);
      }
    }
  };
  const cancel = async () => {
    const api = window.electronAPI?.companion as ContextApi | undefined;
    const version = scopeVersion.current;
    setCancelling(true);
    try {
      if (!(await api?.cancelQuickMessage?.(activeTarget?.ref))) throw new Error();
      if (scopeVersion.current !== version) return;
      finishPending();
      setMessage('');
    } catch {
      if (scopeVersion.current === version)
        setMessage(t('停止失败，请重试。', 'Could not stop generation. Please try again.'));
    } finally {
      if (scopeVersion.current === version) setCancelling(false);
    }
  };
  const voiceFailure = t(
    '语音输入失败，请检查麦克风权限后重试。',
    'Voice input failed. Check microphone permissions and try again.'
  );
  const stopVoice = async () => {
    const capture = voiceCapture.current;
    if (!capture || capture.stopping) return;
    capture.stopping = true;
    try {
      await capture.api.stop?.();
    } catch {
      if (voiceCapture.current !== capture) return;
      cancelVoice();
      setMessage(voiceFailure);
    }
  };
  const toggleVoice = async (handsFree = false) => {
    if (voiceCapture.current) return stopVoice();
    if (switchingTarget || unavailableTarget || readingAttachment) return;
    const voice = window.electronAPI?.voiceInput;
    if (!voice) return;
    const capture = {
      api: voice,
      handsFree,
      stopping: false,
      release: () => onSetPinned?.(pinned),
    };
    voiceCapture.current = capture;
    setListening(true);
    onSetPinned?.(true);
    setMessage('');
    try {
      const result = await voice.start();
      if (voiceCapture.current !== capture) return;
      if (result.ok === false)
        setMessage(result.error ? `${voiceFailure} ${result.error}` : voiceFailure);
      else if (result.transcript) {
        if (capture.handsFree) void send(result.transcript);
        else
          setInput((prev) =>
            prev.trim() ? `${prev.trimEnd()} ${result.transcript}` : result.transcript!
          );
      }
    } catch {
      if (voiceCapture.current === capture) setMessage(voiceFailure);
    } finally {
      if (voiceCapture.current === capture) {
        voiceCapture.current = null;
        setListening(false);
        capture.release();
      }
    }
  };
  // Typing or focusing the draft hands control back to the user: no auto-submit, no live mic.
  const cancelHandsFree = () => {
    const capture = voiceCapture.current;
    if (!capture?.handsFree) return;
    capture.handsFree = false;
    void stopVoice();
  };
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const lastFocus = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!expanded || !focusRequest || lastFocus.current === focusRequest) return;
    lastFocus.current = focusRequest;
    composerRef.current?.focus({ preventScroll: true });
  }, [expanded, focusRequest]);
  useLayoutEffect(() => {
    if (expanded === false) {
      setSwitcherOpen(false);
      composerRef.current?.blur();
    }
  }, [expanded]);
  useLayoutEffect(() => {
    const field = composerRef.current;
    if (!field) return;
    field.style.height = 'auto';
    if (field.scrollHeight) field.style.height = Math.min(field.scrollHeight, 92) + 'px';
  }, [input, expanded]);
  useEffect(() => {
    if (expanded === false || switcherOpen) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      event.preventDefault();
      if (listening) cancelVoice();
      else if (reviewAttachment) setReviewAttachment(false);
      else onClose?.();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [expanded, switcherOpen, listening, cancelVoice, onClose, reviewAttachment]);
  const closeTitle =
    t('收起小窗', 'Close panel') +
    ' · Esc' +
    (quickShortcut
      ? ' / ' + quickShortcut
      : quickShortcut === null
        ? t('（快捷键不可用，可从托盘打开）', ' (shortcut unavailable, use tray)')
        : '');
  const suggestion =
    !quietMode &&
    !attachmentsBlocked &&
    !sending &&
    !listening &&
    (ideaRequested || (!input && !visibleLookup && !peek && !droppedFile)) &&
    !readingAttachment &&
    !lookupIssue &&
    dreamBubble?.id !== dismissedDreamId
      ? dreamBubble
      : null;
  const canSend =
    !switchingTarget &&
    !unavailableTarget &&
    !readingAttachment &&
    !!(input.trim() || screenAttached || peek || droppedFile);
  return (
    <section
      className={`companion-panel ${dropActive ? 'is-drop-active' : ''}`}
      aria-label={t('桌面伙伴', 'Desktop companion')}
      onDragOver={(event) => {
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDropActive(false);
        if (isGroup) setMessage(t('群聊仅支持文字消息', 'Groups support text only'));
        else void readDrop(event.dataTransfer);
      }}
    >
      <header className="companion-panel-header">
        {switchable ? (
          <div className="companion-target-anchor" ref={switcherRef}>
            <button
              type="button"
              ref={triggerRef}
              className="companion-target-pill"
              aria-haspopup="listbox"
              aria-expanded={switcherOpen}
              aria-label={t(`切换对话对象 · ${targetName}`, `Switch target · ${targetName}`)}
              onClick={() => {
                if (switcherOpen) {
                  setSwitcherOpen(false);
                  return;
                }
                setHighlightIndex(
                  Math.max(
                    0,
                    orderedTargets.findIndex((target) => target.id === activeTargetId)
                  )
                );
                setSwitcherOpen(true);
              }}
            >
              {activeTarget && isGroup ? (
                <TargetAvatar target={activeTarget} targets={snapshot?.targets} variant="header" />
              ) : (
                <CompanionPortrait
                  className="companion-header-portrait"
                  appearance={
                    activeTarget?.ref.kind === 'bot'
                      ? activeTarget.appearance
                      : (activeTarget?.appearance ?? snapshot?.chiefBotAppearance)
                  }
                  profile={activeTarget?.ref.kind === 'bot' ? activeTarget.ref.profileId : null}
                  state={turn?.status}
                />
              )}
              <span className="companion-header-identity">
                <strong>{targetName}</strong>
                <span
                  className="companion-heartbeat"
                  data-engine={engineStatus}
                  data-quiet={quietMode}
                >
                  <i />
                  <span className="companion-heartbeat-text">{headerStatus}</span>
                </span>
              </span>
              {isGroup && activeTarget?.memberCount ? (
                <span className="companion-target-count">
                  {memberLabel(activeTarget.memberCount)}
                </span>
              ) : null}
              <ChevronDown
                size={13}
                className={`companion-target-chevron${switcherOpen ? ' is-open' : ''}`}
                aria-hidden="true"
              />
            </button>
            {switcherOpen && (
              <div
                className="companion-target-menu"
                role="listbox"
                id={listboxId}
                ref={listboxRef}
                tabIndex={-1}
                aria-label={t('对话对象', 'Targets')}
                aria-activedescendant={
                  orderedTargets[highlightIndex] ? `${listboxId}-opt-${highlightIndex}` : undefined
                }
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  const count = orderedTargets.length;
                  if (!count) return;
                  const move = (next: number) => {
                    event.preventDefault();
                    setHighlightIndex(((next % count) + count) % count);
                  };
                  if (event.key === 'ArrowDown') move(highlightIndex + 1);
                  else if (event.key === 'ArrowUp') move(highlightIndex - 1);
                  else if (event.key === 'Home') move(0);
                  else if (event.key === 'End') move(count - 1);
                  else if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    const target = orderedTargets[highlightIndex];
                    if (target) selectTarget(target);
                  }
                }}
              >
                {targetKinds.map(([kind, label]) => {
                  const section = targets.filter((target) => target.ref.kind === kind);
                  if (!section.length) return null;
                  return (
                    <div
                      className="companion-target-group"
                      role="group"
                      aria-label={label}
                      key={kind}
                    >
                      <span className="companion-target-section" aria-hidden="true">
                        {label}
                      </span>
                      {section.map((target) => {
                        const index = orderedTargets.indexOf(target);
                        return (
                          <button
                            type="button"
                            role="option"
                            id={`${listboxId}-opt-${index}`}
                            tabIndex={-1}
                            aria-selected={target.id === activeTargetId}
                            data-highlighted={index === highlightIndex || undefined}
                            className="companion-target-option"
                            key={target.id}
                            // Keep DOM focus on the listbox so aria-activedescendant stays the single source.
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setHighlightIndex(index)}
                            onClick={() => selectTarget(target)}
                          >
                            <TargetAvatar target={target} targets={snapshot?.targets} />
                            <span className="companion-target-name">{target.name}</span>
                            {target.ref.kind === 'group' && target.memberCount ? (
                              <span className="companion-target-count">
                                {memberLabel(target.memberCount)}
                              </span>
                            ) : null}
                            {target.running && (
                              <i
                                className="companion-target-running"
                                role="status"
                                aria-label={t('运行中', 'Running')}
                              />
                            )}
                            {target.id === activeTargetId && (
                              <Check
                                size={13}
                                className="companion-target-check"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            <CompanionPortrait
              className="companion-header-portrait"
              appearance={snapshot?.chiefBotAppearance}
              state={fallbackTurnState?.status ?? snapshot?.chiefTurnState?.status}
            />
            <span className="companion-header-identity">
              <strong>{targetName}</strong>
              <span
                className="companion-heartbeat"
                data-engine={engineStatus}
                data-quiet={quietMode}
              >
                <i />
                {headerStatus}
              </span>
            </span>
          </>
        )}
        <button
          type="button"
          className={`companion-pin-btn${pinned ? ' is-pinned' : ''}`}
          title={pinned ? t('取消置顶固定', 'Unpin panel') : t('置顶固定面板', 'Pin panel open')}
          aria-label={
            pinned ? t('取消置顶固定', 'Unpin panel') : t('置顶固定面板', 'Pin panel open')
          }
          aria-pressed={pinned}
          onClick={() => {
            const next = !pinned;
            setPinned(next);
            onSetPinned?.(next);
          }}
        >
          <Pin size={13} />
        </button>
        <button
          type="button"
          title={t('免打扰', 'Quiet mode')}
          aria-label={t('免打扰', 'Quiet mode')}
          aria-pressed={quietMode}
          onClick={toggleQuietMode}
        >
          <Moon size={14} />
        </button>
        <button
          type="button"
          title={t('回到主窗口', 'Open main window')}
          aria-label={t('回到主窗口', 'Open main window')}
          onClick={onRestore}
        >
          <ArrowUpRight size={16} />
        </button>
        <button
          type="button"
          aria-label={t('收起小窗', 'Close panel')}
          title={closeTitle}
          onClick={onClose}
        >
          <ChevronDown size={16} />
        </button>
      </header>
      {switchError && (
        <p className="companion-switch-error" role="status">
          {switchError}
        </p>
      )}
      <CompanionMissionStrip
        snapshot={snapshot}
        expanded={expanded ?? true}
        deferDelivery={!!suggestion && ideaRequested}
      />
      {suggestion && (
        <section
          className="companion-inspiration"
          data-testid="companion-panel-dream-ribbon"
          aria-label={t('夜间灵感', 'Night idea')}
        >
          <strong>
            <Lightbulb size={14} />
            {t('夜间灵感', 'Night idea')}
          </strong>
          <p tabIndex={0}>{suggestion.text}</p>
          <div>
            <button
              type="button"
              onClick={() => {
                setDismissedDreamId(suggestion.id);
                onMuteDreamToday?.();
              }}
            >
              {t('今天不再提醒', 'Mute today')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDismissedDreamId(suggestion.id);
                const prompt = suggestion.actionPrompt?.trim() || suggestion.text;
                setInput((draft) => (draft ? draft + '\n' + prompt : prompt));
                composerRef.current?.focus();
              }}
            >
              {input ? t('追加到草稿', 'Append to draft') : t('填入输入框', 'Insert into draft')}
            </button>
          </div>
        </section>
      )}
      {dropActive && (
        <span className="companion-panel-drop-label">
          {t('松开即可在本地预览', 'Drop to preview locally')}
        </span>
      )}
      {hasHistory && (
        <div className="companion-panel-content">
          <div
            className="companion-conversation"
            ref={conversationRef}
            onScroll={({ currentTarget: view }) => {
              const near = view.scrollHeight - view.clientHeight - view.scrollTop <= 32;
              isNearBottom.current = near;
              setShowScrollBottom(!near);
            }}
          >
            {(conversation.length > 0 || streamingText) && (
              <div className="companion-messages" aria-live="polite">
                {conversation.map((entry) => {
                  if (entry.role === 'assistant')
                    return (
                      <div className="companion-bubble is-assistant" key={entry.id}>
                        {entry.senderName && (
                          <span className="companion-sender">{entry.senderName}</span>
                        )}
                        <CompanionMarkdown text={companionAssistantText(entry.text, language)} />
                      </div>
                    );
                  const { text, attachments: extracted } = extractUserMessageDisplay(
                    entry.text,
                    '',
                    language
                  );
                  const attachments = entry.attachments ?? extracted;
                  return (
                    <div className="companion-bubble is-user" key={entry.id}>
                      {text && <div>{displayPrompt(entry.text)}</div>}
                      {attachments.length > 0 && (
                        <div className="companion-attachment-chips">
                          {attachments.map((name, index) => (
                            <span key={index}>📎 {name}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {streamingText && (
                  <div className="companion-bubble is-assistant">
                    <CompanionMarkdown text={streamingText} />
                  </div>
                )}
              </div>
            )}
            {lookupIssue && 'needsPermission' in lookupIssue && (
              <article className="companion-priority">
                <p>
                  {t(
                    '需要屏幕录制权限，才能查看当前窗口。',
                    'Screen recording permission is required to view the current window.'
                  )}
                </p>
                <button onClick={() => void window.electronAPI?.openScreenRecordingPrivacy?.()}>
                  {t('打开系统设置', 'Open system settings')}
                </button>
              </article>
            )}
            {lookupIssue && 'error' in lookupIssue && (
              <p role="status">
                {t(
                  '暂时无法获取当前窗口，请重试。',
                  'Unable to capture the current window. Please try again.'
                )}
              </p>
            )}
            {displayError && (
              <p className="companion-feedback" role="status">
                {sanitizeBrandDisplayText(displayError, en ? 'en' : 'zh').replace(
                  /hermes/gi,
                  'Oria Engine'
                )}
              </p>
            )}
          </div>
          {showScrollBottom && (
            <button
              type="button"
              className="companion-scroll-bottom"
              aria-label={t('回到底部', 'Scroll to bottom')}
              onClick={() => {
                const view = conversationRef.current;
                isNearBottom.current = true;
                setShowScrollBottom(false);
                view?.scrollTo?.({ top: view.scrollHeight, behavior: 'smooth' });
              }}
            >
              <ArrowDown size={14} />
            </button>
          )}
        </div>
      )}
      {(peek || droppedFile) && (
        <article
          className="companion-peek"
          data-reviewing={reviewAttachment || undefined}
          data-testid={peek ? 'companion-peek-fact-chip' : 'companion-file-chip'}
        >
          <div className="companion-peek-heading">
            {peek?.imageDataUrl && <img src={peek.imageDataUrl} alt="" />}
            <strong title={droppedFile?.path}>{peek?.title ?? droppedFile?.title}</strong>
            <button
              type="button"
              className="companion-peek-review"
              aria-expanded={reviewAttachment}
              onClick={() => setReviewAttachment(!reviewAttachment)}
            >
              {reviewAttachment ? t('收起', 'Collapse') : t('核对', 'Review file')}
            </button>
            <button
              type="button"
              aria-label={t('移除附件', 'Remove attachment')}
              onClick={removeAttachment}
            >
              <X size={14} />
            </button>
          </div>
          <div className="companion-peek-body">
            {peek?.facts && (
              <div className="companion-peek-facts">
                <span>
                  {peek.kind === 'tabular' && t('本地统计全表 · ', 'Local full table · ')}
                  {peek.facts.summary}
                </span>
              </div>
            )}
            <div className="companion-attachment-scope">
              {peek?.imageDataUrl
                ? t('本次发送图片', 'Sending image')
                : peek?.content
                  ? peek.kind === 'pdf'
                    ? t(
                        `发送文字节选 · 前 20 页内，最多 4,000 字符`,
                        'Sending extracted text · first 20 pages, up to 4,000 characters'
                      )
                    : peek.truncated
                      ? t(
                          '本次发送节选 · 前 4,000 字符',
                          'Sending excerpt · first 4,000 characters'
                        )
                      : t('本次发送完整文本', 'Sending full text')
                  : droppedFile?.path
                    ? t('本次仅发送路径', 'Sending path only')
                    : t('本次仅发送文件名', 'Sending filename only')}
              {droppedFile?.path
                ? ` · ${droppedFile.path}`
                : peek?.content && droppedFile
                  ? t('及文件名', ' and filename')
                  : ''}
            </div>
            {peek?.content && peek.content.length > peek.snippet.length ? (
              <details className="companion-material-detail">
                <summary>{t('核对本次发送的文字', 'Review outgoing text')}</summary>
                <p>{peek.content}</p>
              </details>
            ) : peek?.snippet ? (
              <p>{peek.snippet}</p>
            ) : null}
            {(peek?.content || peek?.imageDataUrl) && (
              <div className="companion-peek-actions">
                {(peek.kind === 'tabular'
                  ? en
                    ? ['Audit anomalies', 'Clean & summarize', 'Verify stats']
                    : ['核查异常与统计', '清洗汇总', '生成摘要']
                  : peek.kind === 'image'
                    ? en
                      ? ['Describe image', 'Extract text', 'Analyze issue']
                      : ['描述图片', '提取文字', '分析问题']
                    : en
                      ? ['Explain error', 'Find cause', 'Suggest a fix']
                      : ['解释错误', '查找原因', '提出修复']
                ).map((action) => (
                  <button
                    type="button"
                    key={action}
                    disabled={sending || readingAttachment}
                    onClick={() => void send(action)}
                  >
                    {action}
                  </button>
                ))}
              </div>
            )}
          </div>
        </article>
      )}
      {visibleLookup && (
        <article className="companion-preview">
          <button
            type="button"
            className="companion-zoom"
            aria-label={t('放大查看截图', 'Enlarge screenshot')}
            onClick={() => setZoom(true)}
          >
            <img src={visibleLookup.dataUrl} alt={visibleLookup.title} />
            <span>
              {visibleLookup.sourceId.startsWith('window:') && t('窗口 · ', 'Window · ')}
              {visibleLookup.title}
            </span>
          </button>
          <button
            type="button"
            disabled={readingAttachment}
            onClick={() => void capture({ choose: true })}
          >
            {t('重选', 'Reselect')}
          </button>
          <button
            type="button"
            aria-label={t('移除截图', 'Remove screenshot')}
            onClick={removeAttachment}
          >
            <X size={14} />
          </button>
        </article>
      )}
      {(choice || (zoom && visibleLookup)) && (
        <CompanionScreenDialog
          screen={choice ? undefined : (visibleLookup ?? undefined)}
          choice={choice}
          busy={readingAttachment}
          en={en}
          close={closeScreenDialog}
          select={(source) => void capture({ source })}
        />
      )}
      {sending && (
        <div className="companion-turn-status" role="status">
          <i aria-hidden="true" />
          {turn?.status === 'tool' && turn.activeTool
            ? t(`正在使用工具 · ${turn.activeTool}…`, `Using tool · ${turn.activeTool}…`)
            : phase}
        </div>
      )}
      <form
        className="companion-composer"
        style={{ position: 'relative' }}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <CompactSlashCommandMenu {...slashCompletion} language={language} companion />
        <div className="companion-screen-context">
          <button
            type="button"
            className={screenAttached ? 'is-attached' : ''}
            disabled={attachmentsBlocked || readingAttachment}
            title={isGroup ? t('群聊仅支持文字消息', 'Groups support text only') : undefined}
            aria-label={
              screenAttached
                ? t('重选截图来源', 'Choose another capture source')
                : t('附带当前屏幕', 'Attach current screen')
            }
            aria-describedby={showTooltip ? tooltipId : undefined}
            onMouseEnter={() => {
              tooltipTimer.current = setTimeout(() => setShowTooltip(true), 1200);
            }}
            onMouseLeave={hideTooltip}
            onPointerDown={(event) => event.preventDefault()}
            onFocus={() => setShowTooltip(true)}
            onBlur={hideTooltip}
            onClick={() => {
              hideTooltip();
              dismissScreenHint();
              void capture(screenAttached ? { choose: true } : undefined);
            }}
          >
            <ScanEye size={16} />
          </button>
        </div>
        <textarea
          ref={composerRef}
          rows={1}
          readOnly={switchingTarget}
          value={input}
          {...slashCompletion.inputProps}
          onChange={(e) => {
            slashCompletion.reset();
            cancelHandsFree();
            setInput(e.target.value);
          }}
          onFocus={() => {
            cancelHandsFree();
            setIsComposerFocused(true);
          }}
          onBlur={() => setIsComposerFocused(false)}
          onKeyDown={(e) => {
            if (slashCompletion.handleKeyDown(e)) return;
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              void send();
            }
          }}
          onPaste={(e) => {
            if (e.clipboardData?.files?.length) {
              e.preventDefault();
              if (isGroup) setMessage(t('群聊仅支持文字消息', 'Groups support text only'));
              else void readDrop(e.clipboardData);
            }
          }}
          placeholder={
            screenAttached
              ? t('针对当前屏幕提问…', 'Ask about the current screen…')
              : t(`给 ${targetName} 发消息…`, `Message ${targetName}…`)
          }
          aria-label={t(`给 ${targetName} 发消息`, `Message ${targetName}`)}
        />
        <button
          type="button"
          aria-label={t('语音输入', 'Voice input')}
          title={t('语音输入', 'Voice input')}
          className={listening ? 'is-listening' : ''}
          disabled={!window.electronAPI?.voiceInput}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void toggleVoice()}
        >
          <Mic size={16} />
        </button>
        {sending ? (
          <button
            className="companion-send"
            type="button"
            aria-label={t('停止生成', 'Stop generating')}
            disabled={cancelling}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void cancel()}
          >
            <Square size={12} fill="currentColor" />
          </button>
        ) : !canSend && !isComposerFocused ? (
          <button
            className="companion-send"
            type="button"
            data-companion-primary-state="voice"
            aria-label={t('免持语音对话', 'Hands-free voice')}
            title={t('免持语音对话', 'Hands-free voice')}
            disabled={!window.electronAPI?.voiceInput}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void toggleVoice(true)}
          >
            <AudioLines size={16} />
          </button>
        ) : (
          <button
            className="companion-send"
            type="submit"
            aria-label={t('发送', 'Send')}
            disabled={!canSend}
            onMouseDown={(e) => e.preventDefault()}
          >
            <ArrowUp size={16} />
          </button>
        )}
      </form>
      {showTooltip && (
        <span className="companion-screen-tooltip" id={tooltipId} role="tooltip">
          {screenAttached
            ? t('重选截图来源', 'Choose another capture source')
            : t('截屏提问 · 先预览窗口或选择来源', 'Preview a window or choose a source')}
        </span>
      )}
      {screenHint &&
        !hasContent &&
        !input &&
        !sending &&
        !attachmentsBlocked &&
        !suggestion &&
        !listening &&
        !readingAttachment && (
          <div className="companion-screen-hint" data-testid="companion-screen-hint">
            {t(
              '可拖入文件，或点左侧图标截屏提问',
              'Drop a file or use the screen button to capture.'
            )}
            <button type="button" aria-label={t('知道了', 'Got it')} onClick={dismissScreenHint}>
              <X size={12} />
            </button>
          </div>
        )}
    </section>
  );
}
