import { LazyBotRoutineModal } from './LazyBotRoutineModal';
import { InterruptedPromptNotice } from '../../../shared/ui/InterruptedPromptNotice';
import { ActivityProfileContext } from '@/shared/ui/OriaThinkingMascot';
import { LaunchTaskDraftSlot } from '../../../shared/ui/LaunchTaskDraftSlot';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { FullAccessNotice } from '../../../shared/ui/FullAccessNotice';
import { ComposerDockQueue } from '../../../shared/ui/ComposerDockQueue';
import { ProposalPreviewContext } from '../../../shared/ui/ProposalCard';
import { useDisplayedProposalReceipts } from '../../../shared/ui/ProposalDecisionPill';
import {
  processTraceEvent,
  promptKey,
  readShowBotProcessTrace,
  sessionVaultReceipts,
  useBotComposerDraft,
} from '../hooks/botComposerStores';
import { useBotApprovalPrompts } from '../hooks/useBotApprovalPrompts';
import { useBotAttachments } from '../hooks/useBotAttachments';
import type { BotGroupsController } from '../hooks/useBotGroups';
import { useBotDrawerFocus } from '../hooks/useBotDrawerFocus';
import { useAgentTaskProposals } from '../hooks/useAgentTaskProposals';
import { useBotQueueAndSubmit } from '../hooks/useBotQueueAndSubmit';
import type { BotShellController } from '../hooks/useBotShell';
import { useBotStageCanvas } from '../hooks/useBotStageCanvas';
import {
  hasPendingApproval,
  isInboxTask,
  useBotTasks,
  type BotTasksController,
} from '../hooks/useBotTasks';
import { useBotTimelineScroll } from '../hooks/useBotTimelineScroll';
import { appendBotVoiceTranscript, useBotVoiceChat } from '../hooks/useBotVoiceChat';
import { useSettledMotionState } from '../hooks/useSettledMotionState';
import {
  ClarificationQuestionCard,
  HarnessProgressBar,
  useHarnessProgress,
} from '../../harness-ui';
import { selectBotActivityTasks } from '../model/botActivityFeed';
import { hasBotTransferFiles } from '../model/botAttachments';
import { isCliBackedDirectCard } from '../model/botBackendConfig';
import { useBotPermissionPolicy } from '../model/botPermissionPolicy';
import { collectBotFileChanges } from '../model/botFileChanges';
import { formatBotUserError } from '../model/botErrorFormatting';
import type { ApprovalDecision } from '../../../shared/ui/ApprovalCard';
import type { BotApprovalRequest } from '../model/botInteractiveCards';
import {
  botActiveHandoffTarget,
  botCombinedMotionState,
  botStreamMotionState,
  botThreadMotionState,
  resolveBotMotionState,
} from '../model/botMotion';
import { botStrings } from '../model/strings';
import {
  custodyGuardLabel,
  isLiveCustodyStatus,
  selectActiveCustodyTask,
  selectCustodyReportTask,
  type CustodyLaunchDecision,
  type CustodyLaunchReceipt,
  type PendingCustodyLaunch,
} from '../model/botCustodyMode';
import { dismissBotGuidedOnboarding, isChiefBotCard } from '../model/botGuidedOnboarding';
import type { BotInfoTab, BotLanguage } from '../model/types';
import { BotComposerForm } from './BotComposerForm';
import { BotConversationHeader } from './BotConversationHeader';
import {
  BotAgentCancelCard,
  BotCustodyLaunchCard,
  BotCustodyLaunchReceiptBar,
  BotCustodyProgressCard,
  BotCustodyReportCard,
} from './BotCustodyCards';
import { selectStripTasks } from './BotConversationTaskStrip';
import { BotEmptyPaneHeader } from './BotEmptyPaneHeader';
import { BotInfoDrawer } from './BotInfoDrawer';
import { BotApprovalCard, botApprovalExpiresAt, respondToBotApproval } from './BotInteractiveCards';
import { useBotActiveToolName } from './BotLiveStatusStrip';
import { BotPendingPromptCard } from './BotMessageParts';
import { BotMessageTimeline } from './BotMessageTimeline';
import { BotGatewayStatusContext, BotOrb } from './BotOrb';
import { BotStageCanvas } from './BotStageCanvas';
import { BotStageCanvasContext } from './BotStageCanvasContext';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import './bot-stream-polish.css';

export { BotMarkdown } from './BotMarkdown';
export {
  botComposerDrafts,
  botComposerQueues,
  readBotComposerDraft,
  useBotComposerDraft,
  writeBotComposerDraft,
} from '../hooks/botComposerStores';
export {
  BotAssistantContent,
  BotDateSeparator,
  BotTurnTail,
  botCalendarDay,
  botMessageTime,
  botTimestampGrouped,
  parseBotDmEnvelope,
} from './BotMessageParts';

export interface BotConversationPaneProps {
  conversationKey?: string;
  language: BotLanguage;
  controller: BotShellController;
  groupsController?: BotGroupsController;
  onOpenGroup?: (id: string) => void;
  onShareMaterial?: (source: import('./BotMaterialHandoff').BotMaterialSource) => void;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  onInspectInWorkbench?: (sessionId: string) => void;
  onSwitchToWorkbench?: (sessionId?: string) => void;
  onListeningChange?: (listening: boolean) => void;
  background?: ReactNode;
  /** Shared ledger controller; the pane falls back to its own when omitted. */
  tasksController?: BotTasksController;
}

export function BotConversationPane({
  language,
  controller: c,
  conversationKey: shellConversationKey,
  groupsController,
  onOpenGroup,
  onShareMaterial,
  sidebarCollapsed = false,
  onExpandSidebar,
  onInspectInWorkbench,
  onSwitchToWorkbench,
  onListeningChange,
  background,
  tasksController,
}: BotConversationPaneProps) {
  const t = botStrings(language);
  const ownTasks = useBotTasks(language, !tasksController);
  const taskLedger = tasksController ?? ownTasks;
  const agentProposals = useAgentTaskProposals();
  const [lineage, setLineage] = useState<{
    parentId: string;
    parentName: string;
    childId: string;
  } | null>(null);
  const proposalReceipts = useDisplayedProposalReceipts();
  const [showProcessTrace, setShowProcessTrace] = useState(readShowBotProcessTrace);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setShowProcessTrace(readShowBotProcessTrace());
    window.addEventListener(processTraceEvent, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(processTraceEvent, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const gatewayStatus = useContext(BotGatewayStatusContext);
  const cliBacked = !!c.selectedBot && isCliBackedDirectCard(c.selectedBot);
  const cliBridge = (
    window.electronAPI as
      | {
          cliAgentBot?: { run?: unknown; cancel?: unknown; onEvent?: unknown };
        }
      | undefined
  )?.cliAgentBot;
  const cliAvailable = [cliBridge?.run, cliBridge?.cancel, cliBridge?.onEvent].every(
    (method) => typeof method === 'function'
  );
  const effectiveGatewayStatus = cliBacked
    ? c.running || cliAvailable
      ? 'ready'
      : 'unavailable'
    : (gatewayStatus ?? undefined);
  const cliAttachmentHint =
    language === 'zh' ? 'CLI Bot 暂不支持附件' : 'Attachments are not supported for CLI Bots yet';
  const activeSessionId = c.activeSessionId;
  const inspectInWorkbench = activeSessionId?.startsWith('cli-bot:')
    ? undefined
    : onInspectInWorkbench;
  const inspectLabel = language === 'zh' ? '在工作台检视' : t.inspectInWorkbench;
  const alive = useRef(true);
  const {
    approvalDecisions,
    setApprovalDecisions,
    submittingApprovals,
    setSubmittingApprovals,
    setSeenApprovals,
    setSelectedApprovalKey,
    refreshPendingPrompt,
    currentApprovals,
    approvalIndex,
    dockApproval,
    pendingPrompt,
    currentReceipts,
    settledApprovals,
    answerPrompt,
  } = useBotApprovalPrompts({ controller: c, language, aliveRef: alive });
  const inlineResponder = c.onAnswer;
  const promptWorkbenchHandoff = inspectInWorkbench ?? onSwitchToWorkbench;
  const respondInWorkbench =
    pendingPrompt && !pendingPrompt.sessionId.startsWith('cli-bot:') && promptWorkbenchHandoff
      ? () => promptWorkbenchHandoff(pendingPrompt.sessionId)
      : undefined;
  const harnessProgress = useHarnessProgress(activeSessionId ?? null);
  const hasProgress = Boolean(harnessProgress.focus || harnessProgress.steps);
  const dockSlot = pendingPrompt
    ? 'prompt'
    : dockApproval
      ? 'approval'
      : harnessProgress.pendingQuestion
        ? 'question'
        : hasProgress
          ? 'progress'
          : null;
  const waitingCount =
    (dockSlot === 'prompt' ? currentApprovals.length : 0) +
    (dockSlot !== 'question' && harnessProgress.pendingQuestion ? 1 : 0) +
    (dockSlot !== 'progress' && hasProgress ? 1 : 0);
  const bulkApproving = useRef(false);
  const [bulkApprovalError, setBulkApprovalError] = useState<{
    sessionId: string;
    message: string;
  }>();

  const legacyChoiceResponder = window.electronAPI?.oriaCore?.respond;
  const activeToolName = useBotActiveToolName(
    c.activeSessionId,
    c.thread.activeToolIds,
    c.running || c.thread.running
  );
  const taskBotIds = [c.selectedBot?.profile, c.selectedBot?.id];
  const conversationMotion =
    currentApprovals.length || pendingPrompt
      ? 'awaiting-approval'
      : (c.motionState ??
        botThreadMotionState(
          c.thread,
          false,
          c.running,
          c.selectedBot?.kind === 'group',
          c.thread.error || c.error
        ));
  // 任务动效与任务条同源筛选：私聊只统计私聊任务，群任务只在原群统计，杜绝跨群事项驱动私聊状态。
  const scopedLedgerTasks = c.selectedBot
    ? selectBotActivityTasks(taskLedger.tasks, c.selectedBot, c.allCards)
    : [];
  const motionState = botCombinedMotionState(conversationMotion, scopedLedgerTasks, taskBotIds);
  const draftKey = JSON.stringify(['bot', c.selectedBot?.id ?? null, c.activeSessionId]);
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const [draft, setDraft] = useBotComposerDraft(draftKey);
  const {
    attachments,
    attachmentsRef,
    setAttachments,
    dragging,
    setDragging,
    dragDepth,
    transferGeneration,
    pickerGeneration,
    collecting,
    attachmentError,
    setAttachmentError,
    sendAttachedPrompt,
    addAttachments,
    resetDrag,
  } = useBotAttachments({
    controller: c,
    draftKey,
    cliBacked,
    cliAttachmentHint,
    attachmentFailedLabel: t.attachmentFailed,
    aliveRef: alive,
  });
  const [composerNotice, setComposerNotice] = useState('');
  const [pendingCustodyLaunch, setPendingCustodyLaunch] = useState<PendingCustodyLaunch | null>(
    null
  );
  const [custodyLaunchError, setCustodyLaunchError] = useState<string | null>(null);
  const [custodyLaunchReceipt, setCustodyLaunchReceipt] = useState<CustodyLaunchReceipt | null>(
    null
  );
  const [dismissedReportIds, setDismissedReportIds] = useState<Set<string>>(() => new Set());
  const filePicker = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const [composerState, setComposerState] = useState<'idle' | 'focused' | 'typing'>('idle');
  const composerTypingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearComposerTypingTimer = () => {
    if (composerTypingTimer.current !== null) clearTimeout(composerTypingTimer.current);
    composerTypingTimer.current = null;
  };
  useLayoutEffect(() => {
    clearComposerTypingTimer();
    setComposerState(document.activeElement === composerInput.current ? 'focused' : 'idle');
    return clearComposerTypingTimer;
  }, [draftKey]);
  const [composerMultiline, setComposerMultiline] = useState(false);
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    const measure = () => setComposerMultiline(input.clientHeight > 34);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    return () => observer.disconnect();
  }, [c.selectedBot?.id, c.activeSessionId]);
  const composing = useRef(false);
  const isVisible = useContext(BotSurfaceVisibleContext);
  const drawerNavigation = useRef<((tab: BotInfoTab | null) => void) | null>(null);
  const deviceSettingsSeqRef = useRef(0);
  const [openDeviceSettingsToken, setOpenDeviceSettingsToken] = useState<number | null>(null);
  const deviceModalCallbackRef = useRef<
    ((result: { saved: boolean; hostLabel?: string }) => void) | null
  >(null);
  const responding = c.running || c.thread.running;
  const conversationKey = shellConversationKey ?? draftKey;
  const {
    latestAssistant,
    latestAssistantKey,
    stageCanvas,
    stageComposer,
    canvasTitle,
    setCanvasTitle,
    setDismissedReply,
    liveReloadToken,
    revealReplyOnClose,
    openStageCanvas,
    closeStageCanvas,
    openStageProposal,
    stageRunning,
    latestAssistantPlainExcerpt,
  } = useBotStageCanvas({
    controller: c,
    conversationKey,
    responding,
    activeToolName,
  });
  function navigateDrawer(tab: BotInfoTab | null, trigger?: HTMLButtonElement) {
    if (trigger) drawerFocus.opener.current = trigger;
    if (drawerNavigation.current) drawerNavigation.current(tab);
    else c.setDrawerTab(tab);
  }
  const drawerFocus = useBotDrawerFocus(!!c.drawerTab && !stageCanvas, composing, () =>
    navigateDrawer(null)
  );
  const { timeline, latestAssistantNode, scrolledAway, showJumpToBottom, jumpToLatest } =
    useBotTimelineScroll({
      controller: c,
      conversationKey,
      isVisible,
      stageCanvasOpen: !!stageCanvas,
      pendingPrompt,
      revealReplyOnCloseRef: revealReplyOnClose,
    });
  // Drafts are local to the selected conversation. History gates dispatch, but a
  // confirmed destination can accept typing, files, and dictation immediately.
  const draftDisabled = !c.selectedBot || (c.loading && !activeSessionId);
  const composerDisabled = c.loading || (!!activeSessionId && !c.thread.loaded);
  const clearContextDisabled =
    responding || composerDisabled || !!pendingPrompt || currentApprovals.length > 0;
  const submitVoiceDraftRef = useRef<(text: string) => Promise<void>>(async () => {});
  const voice = useBotVoiceChat({
    language,
    conversationId: draftKey,
    enabled: !draftDisabled && !responding,
    disabledReason: draftDisabled
      ? t.loadingConversation
      : responding
        ? language === 'zh'
          ? 'Bot 正在回复，请等待回复结束后再开始听写。'
          : 'This Bot is replying. Wait for its reply before starting dictation.'
        : undefined,
    onTranscript: async (transcript, handsFree) => {
      if (handsFree) await submitVoiceDraftRef.current(transcript);
      else setDraft((value) => appendBotVoiceTranscript(value, transcript));
    },
  });
  const activeCustodyTask = selectActiveCustodyTask(scopedLedgerTasks, c.selectedBot);
  const reportCustodyTask = !activeCustodyTask
    ? selectCustodyReportTask(scopedLedgerTasks, c.selectedBot, dismissedReportIds)
    : null;
  const custodyLive = isLiveCustodyStatus(activeCustodyTask?.status);
  const {
    taskNotice,
    setTaskNotice,
    submittingTask,
    queueKey,
    queuedItems,
    mode: dispatchMode,
    setMode: setDispatchMode,
    submit,
    submitCustodyLaunch,
  } = useBotQueueAndSubmit({
    controller: c,
    taskLedger,
    language,
    modeKey: draftKey,
    notifyComposer: setComposerNotice,
    aliveRef: alive,
    draft,
    setDraft,
    attachments,
    attachmentsRef,
    setAttachments,
    sendAttachedPrompt,
    responding,
    composerDisabled,
    clearContextDisabled,
    collecting,
    voice,
    pendingPrompt,
    currentApprovalsCount: currentApprovals.length,
    hasActiveCustodyTask: custodyLive,
    onCustodyIntentDetected: (launch) => {
      if (c.selectedBot && isChiefBotCard(c.selectedBot)) dismissBotGuidedOnboarding();
      setCustodyLaunchError(null);
      setCustodyLaunchReceipt(null);
      setPendingCustodyLaunch(launch);
    },
  });
  useLayoutEffect(() => {
    submitVoiceDraftRef.current = async (transcript) => {
      const text = appendBotVoiceTranscript(draft, transcript);
      setDraft(text);
      // Dictation is never a delegation signal: voice goes to chat even if the
      // composer had a hosted mode selected.
      if (!draft.trim() && !attachments.length) await submit(undefined, { text, mode: 'chat' });
    };
  });
  useEffect(() => {
    onListeningChange?.(voice.listening);
    return () => onListeningChange?.(false);
  }, [voice.listening, onListeningChange]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    setComposerNotice('');
    setPendingCustodyLaunch(null);
    setCustodyLaunchError(null);
    setCustodyLaunchReceipt(null);
  }, [draftKey]);
  // A task start the Agent proposed (oria_task_start) enters through the same launch card as a
  // detected intent, so the user confirms it exactly like their own custody request.
  const agentStartProposal = agentProposals.proposals.find((item) => item.kind === 'start');
  useEffect(() => {
    if (!agentStartProposal?.prompt || pendingCustodyLaunch || !c.selectedBot) return;
    setCustodyLaunchError(null);
    setCustodyLaunchReceipt(null);
    setPendingCustodyLaunch({
      id: `agent:${agentStartProposal.id}`,
      rawPrompt: agentStartProposal.prompt,
      goalPrompt: agentStartProposal.prompt,
      attachments: [],
      intent: {
        recommendedTier: agentStartProposal.mode === 'overnight' ? 'overnight' : 'long-running',
        category: 'explicit-custody',
        reason: 'agent-request',
        goalPrompt: agentStartProposal.prompt,
      },
      createdAt: agentStartProposal.createdAt,
    });
  }, [agentStartProposal, pendingCustodyLaunch, c.selectedBot, draftKey]);
  const agentLaunchProposalId = pendingCustodyLaunch?.id.startsWith('agent:')
    ? pendingCustodyLaunch.id.slice('agent:'.length)
    : null;
  const agentLaunchProposal = agentLaunchProposalId
    ? agentProposals.proposals.find((item) => item.id === agentLaunchProposalId)
    : undefined;
  // The proposal can be settled elsewhere (another window, expiry): drop its stale card.
  useEffect(() => {
    if (agentLaunchProposalId && !agentLaunchProposal) setPendingCustodyLaunch(null);
  }, [agentLaunchProposalId, agentLaunchProposal]);
  const agentLaunchTarget = (() => {
    const wanted = agentLaunchProposal?.bot?.trim().toLowerCase();
    if (!wanted) return undefined;
    return c.allCards.find(
      (card) =>
        card.kind === 'direct' &&
        [card.id, card.profile ?? 'default', card.displayName].some(
          (name) => name.toLowerCase() === wanted
        )
    );
  })();
  const agentCancelProposal = agentProposals.proposals.find((item) => item.kind === 'cancel');
  const [agentCancelBusy, setAgentCancelBusy] = useState(false);
  const activityBotIds = new Set(taskBotIds.filter((id): id is string => !!id));
  const activityTasks = taskLedger.tasks.filter(
    (task) =>
      activityBotIds.has(task.botId) && (!task.sessionId || task.sessionId === c.activeSessionId)
  );
  const activityDelegations = [
    ...new Map(
      [...(c.taskRecoveries ?? []), ...(c.interactiveState?.tasks.map((task) => task.value) ?? [])]
        .filter((task) => task.sessionId === c.activeSessionId)
        .map((task) => [`${task.sessionId}:${task.id}`, task] as const)
    ).values(),
  ];
  const collaborating = activityDelegations.some(
    (task) => task.status === 'dispatched' || task.status === 'running'
  );
  // Delegated teamwork outranks tool activity, but never approvals or overnight runs.
  const stripMotion =
    collaborating && c.thread.running
      ? resolveBotMotionState({
          error: motionState === 'error',
          awaitingApproval: motionState === 'awaiting-approval',
          overnight: motionState === 'overnight',
          collaborating: true,
          running: true,
        })
      : motionState;
  const handoffTarget =
    c.running || c.thread.running ? botActiveHandoffTarget(activityDelegations) : null;
  const streamMotion = useSettledMotionState(
    botStreamMotionState(stripMotion, activeToolName, handoffTarget, voice.listening),
    JSON.stringify([c.selectedBot?.id, c.activeSessionId])
  );
  const draftChanges = collectBotFileChanges(c.thread.draftToolSteps, c.workspace);
  const hasDraftProcess = !!c.thread.draftReasoning?.trim() || !!c.thread.draftToolSteps?.length;
  if (!c.selectedBot)
    return (
      <main
        className="bot-conversation"
        data-sidebar-collapsed={sidebarCollapsed}
        data-composer-state={composerState}
      >
        {background}
        <BotEmptyPaneHeader
          language={language}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={onExpandSidebar}
        />
        <div className="bot-body bot-empty" data-companion-reach="hero">
          <div className="bot-empty-inner">
            <BotOrb
              slug={null}
              size="hero"
              interactive
              language={language}
              listening={voice.listening}
              motionState={voice.listening ? 'listening' : 'idle'}
            />
            <h2>{c.loading ? t.loading : t.noBots}</h2>
            <p>{t.startHint}</p>
          </div>
        </div>
      </main>
    );
  const bot = c.selectedBot;
  const applyStarterPrompt = (prompt: string) => {
    setDraft((current) => (current ? current + '\n\n' + prompt : prompt));
    composerInput.current?.focus();
  };
  const sendOnboardingWorkflow = (prompt: string) => {
    void c.sendPrompt(prompt).then((accepted) => {
      if (!accepted && alive.current) {
        setDraft(prompt);
        composerInput.current?.focus();
      }
    });
  };
  const openRemoteDeviceSettings = (
    onSettled: (result: { saved: boolean; hostLabel?: string }) => void
  ) => {
    deviceModalCallbackRef.current = onSettled;
    const nextToken = ++deviceSettingsSeqRef.current;
    setOpenDeviceSettingsToken(nextToken);
    navigateDrawer('tasks');
  };
  const handleDeviceSettingsConsumed = (token: number) => {
    setOpenDeviceSettingsToken((current) => (current === token ? null : current));
  };
  const handleDeviceModalSettled = (result: { saved: boolean; hostLabel?: string }) => {
    const callback = deviceModalCallbackRef.current;
    deviceModalCallbackRef.current = null;
    callback?.(result);
  };
  const submitMessage: typeof submit = (event, override) => {
    const hasOutgoingPayload = Boolean((override?.text ?? draft).trim() || attachments.length > 0);
    if (isChiefBotCard(bot) && hasOutgoingPayload) {
      dismissBotGuidedOnboarding();
    }
    if (reportCustodyTask && !custodyLive && hasOutgoingPayload) {
      setDismissedReportIds((previous) => new Set(previous).add(reportCustodyTask.id));
      setCustodyLaunchReceipt(null);
      if (reportCustodyTask.delivery && reportCustodyTask.delivery.acknowledgedAt == null) {
        void taskLedger.acknowledgeTask(reportCustodyTask.id);
      }
    }
    return submit(event, override);
  };
  const handleConfirmCustodyLaunch = async (decision: CustodyLaunchDecision) => {
    if (!pendingCustodyLaunch) return;
    const originDraftKey = draftKey;
    setCustodyLaunchError(null);
    const ok = await submitCustodyLaunch(pendingCustodyLaunch, decision);
    if (!alive.current || draftKeyRef.current !== originDraftKey) return;
    if (!ok) {
      setCustodyLaunchError(
        language === 'zh'
          ? '暂时无法启动托管任务，请重试或改按普通聊天发送。'
          : 'Could not start custody right now. Try again or send as regular chat.'
      );
      return;
    }
    const modeName = custodyGuardLabel(decision.tier, language);
    if (agentLaunchProposalId) void agentProposals.resolve(agentLaunchProposalId, 'confirmed');
    setPendingCustodyLaunch(null);
    setCustodyLaunchReceipt({
      id: `receipt:${Date.now()}`,
      label: decision.delegated
        ? language === 'zh'
          ? `已转派给 ${decision.targetDisplayName} 托管（${modeName}）`
          : `Delegated to ${decision.targetDisplayName} (${modeName})`
        : language === 'zh'
          ? `已开启托管（${modeName}）`
          : `Custody started (${modeName})`,
      targetProfile: decision.targetProfile,
      targetBotId: decision.targetBotId,
      delegated: decision.delegated,
    });
  };
  const handleSendPendingAsChat = async () => {
    if (!pendingCustodyLaunch) return;
    const launch = pendingCustodyLaunch;
    if (agentLaunchProposalId) {
      void agentProposals.resolve(agentLaunchProposalId, 'dismissed');
      setPendingCustodyLaunch(null);
      return;
    }
    setPendingCustodyLaunch(null);
    setCustodyLaunchError(null);
    const sent = await c.sendPrompt(launch.rawPrompt, launch.attachments);
    if (!sent && alive.current) {
      setDraft(launch.rawPrompt);
      if (launch.attachments.length) setAttachments(launch.attachments);
      composerInput.current?.focus();
    }
  };
  const handleCancelCustodyLaunch = () => {
    if (!pendingCustodyLaunch) return;
    const launch = pendingCustodyLaunch;
    if (agentLaunchProposalId) {
      // Not the user's own text: dismissing must not overwrite what they are typing.
      void agentProposals.resolve(agentLaunchProposalId, 'dismissed');
      setPendingCustodyLaunch(null);
      setCustodyLaunchError(null);
      return;
    }
    setPendingCustodyLaunch(null);
    setCustodyLaunchError(null);
    setDraft(launch.rawPrompt);
    if (launch.attachments.length) setAttachments(launch.attachments);
    composerInput.current?.focus();
  };
  const handleSteerCustodyTask = async (text: string) => {
    if (!activeCustodyTask) return;
    if (taskLedger.steerTask) {
      const result = await taskLedger.steerTask(activeCustodyTask.id, text);
      if (!alive.current) return;
      if (result.ok) {
        setComposerNotice(
          result.deliveredLive
            ? language === 'zh'
              ? '已实时注入纠偏指令，任务将继续推进。'
              : 'Steering guidance injected live without interrupting.'
            : language === 'zh'
              ? '补充指令已保存，尚未确认送达。请在任务中核对。'
              : 'Guidance saved. Delivery is not yet confirmed. Check the task for updates.'
        );
        return;
      }
    }
    await c.sendPrompt(text);
  };
  const headerCustodyStatus: 'active' | 'paused' | null = custodyLive
    ? 'active'
    : activeCustodyTask?.status === 'paused'
      ? 'paused'
      : null;
  const hasCustodyContent = Boolean(
    pendingCustodyLaunch ||
    custodyLaunchReceipt ||
    activeCustodyTask ||
    reportCustodyTask ||
    agentCancelProposal
  );
  // 活动筛选：私聊过滤群组任务，群任务只在原群出现，杜绝跨群盲批。
  const drawerTasks = scopedLedgerTasks;
  const stripTasks = selectStripTasks(drawerTasks, taskBotIds).filter(
    (task) => task.id !== activeCustodyTask?.id && task.id !== reportCustodyTask?.id
  );
  const slug = bot.sessionId ? bot.id : bot.profile;
  const recordApprovalDecision = (approval: BotApprovalRequest, decision: ApprovalDecision) => {
    const key = `${approval.sessionId}:${approval.id}`;
    setApprovalDecisions((previous) => ({ ...previous, [key]: decision }));
    setSeenApprovals((previous) => ({ ...previous, [key]: approval }));
    c.resolveApproval?.(approval.id);
  };
  const approvalQueueBusy = currentApprovals.some(
    (approval) => submittingApprovals[`${approval.sessionId}:${approval.id}`]
  );
  const canApproveAll = currentApprovals.every((approval) => {
    const expiresAt = botApprovalExpiresAt(approval);
    return (
      (!approval.choices || approval.choices.includes('once')) &&
      (expiresAt === undefined || expiresAt > Date.now())
    );
  });
  const approveAll = async () => {
    if (
      !dockApproval ||
      currentApprovals.length < 2 ||
      bulkApproving.current ||
      approvalQueueBusy ||
      !canApproveAll
    )
      return;
    bulkApproving.current = true;
    const setBatchSubmitting = (submitting: boolean) => {
      setSubmittingApprovals((previous) => ({
        ...previous,
        ...Object.fromEntries(
          currentApprovals.map((approval) => [`${approval.sessionId}:${approval.id}`, submitting])
        ),
      }));
    };
    setBatchSubmitting(true);
    setBulkApprovalError(undefined);
    try {
      for (const approval of currentApprovals) {
        const failure = await respondToBotApproval(approval, 'once', language);
        if (failure) {
          setBulkApprovalError({ sessionId: approval.sessionId, message: failure });
          break;
        }
        recordApprovalDecision(approval, 'once');
      }
    } catch (cause) {
      setBulkApprovalError({
        sessionId: dockApproval.sessionId,
        message: formatBotUserError(cause, language),
      });
    } finally {
      bulkApproving.current = false;
      setBatchSubmitting(false);
    }
  };
  const approvalCard = (approval: BotApprovalRequest, settled = false) => (
    <BotApprovalCard
      key={`${approval.sessionId}:${approval.id}`}
      language={language}
      approval={approval}
      settled={settled}
      receiptDecision={approvalDecisions[`${approval.sessionId}:${approval.id}`]}
      submitting={submittingApprovals[`${approval.sessionId}:${approval.id}`] ?? false}
      onSubmittingChange={(submitting) =>
        setSubmittingApprovals((previous) => ({
          ...previous,
          [`${approval.sessionId}:${approval.id}`]: submitting,
        }))
      }
      onDecisionResolved={(_id, decision) => {
        setBulkApprovalError(undefined);
        recordApprovalDecision(approval, decision);
      }}
    />
  );
  const conversation = (
    <main
      className="bot-conversation bot-stage"
      data-stage-open={!!stageCanvas}
      data-composer-state={composerState}
      data-sidebar-collapsed={sidebarCollapsed}
      data-drawer-open={!!c.drawerTab}
      data-dragging-files={dragging}
      onKeyDown={drawerFocus.onKeyDown}
      onDragEnter={(event) => {
        if (!hasBotTransferFiles(event.dataTransfer)) return;
        event.preventDefault();
        if (cliBacked) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!hasBotTransferFiles(event.dataTransfer)) return;
        event.preventDefault();
        if (cliBacked || custodyLive) {
          event.dataTransfer.dropEffect = 'none';
          return;
        }
        event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        resetDrag();
        if (!hasBotTransferFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        if (custodyLive) return;
        addAttachments(event.dataTransfer);
      }}
      onPaste={(event) => {
        if (!hasBotTransferFiles(event.clipboardData)) return;
        event.preventDefault();
        if (custodyLive) return;
        addAttachments(event.clipboardData);
      }}
    >
      {dragging && (
        <div className="bot-drop-indicator" role="status" data-bot-drop-indicator>
          <Folder size={26} aria-hidden="true" />
          <span>{t.dropAttachments}</span>
        </div>
      )}
      {background}
      <BotConversationHeader
        language={language}
        controller={c}
        taskLedger={taskLedger}
        bot={bot}
        slug={slug}
        stageCanvasOpen={!!stageCanvas}
        sidebarCollapsed={sidebarCollapsed}
        onExpandSidebar={onExpandSidebar}
        drawerToggleRef={drawerFocus.fallback}
        onNavigateDrawer={navigateDrawer}
        voiceListening={voice.listening}
        streamMotion={streamMotion}
        effectiveGatewayStatus={effectiveGatewayStatus}
        activityDelegations={activityDelegations}
        activityTasks={activityTasks}
        lineage={lineage}
        setLineage={setLineage}
        inspectInWorkbench={inspectInWorkbench}
        activeSessionId={activeSessionId}
        inspectLabel={inspectLabel}
        composerDisabled={composerDisabled}
        responding={responding}
        custodyStatus={headerCustodyStatus}
      />
      {!cliBacked && activeSessionId && c.thread.messages.length > 0 && (
        <BotFullAccessWarning
          key={activeSessionId}
          botKey={bot.id}
          language={language}
          sessionId={activeSessionId}
          visible={isVisible && c.activeSessionEpoch != null}
        />
      )}
      <div className="bot-body">
        <div className="bot-chat-column">
          {stageCanvas && (
            <div
              className="bot-stage-backdrop"
              onClick={(event) => {
                if (event.target === event.currentTarget) closeStageCanvas();
              }}
            >
              <BotStageCanvas
                key={stageCanvas.key}
                target={stageCanvas.target}
                language={language}
                workspace={c.workspace}
                liveReloadToken={liveReloadToken}
                onClose={closeStageCanvas}
                onTitleChange={setCanvasTitle}
                onSendFeedback={async (feedback) => {
                  if (!(await c.sendPrompt(feedback))) {
                    throw new Error(
                      language === 'zh' ? '发送失败，请重试。' : 'Could not send. Try again.'
                    );
                  }
                }}
                protectComposerEscape={(event) => {
                  const input = composerInput.current;
                  return (
                    !!input &&
                    (event.target === input || document.activeElement === input) &&
                    composing.current
                  );
                }}
              />
            </div>
          )}
          <BotMessageTimeline
            onShareMaterial={onShareMaterial}
            language={language}
            controller={c}
            bot={bot}
            slug={slug}
            conversationKey={conversationKey}
            isVisible={isVisible}
            stageCanvasOpen={!!stageCanvas}
            timelineRef={timeline}
            latestAssistantNodeRef={latestAssistantNode}
            scrolledAway={scrolledAway}
            decisionPending={!!pendingPrompt || !!dockApproval || !!harnessProgress.pendingQuestion}
            voiceListening={voice.listening}
            streamMotion={streamMotion}
            handoffTarget={handoffTarget}
            activeToolName={activeToolName}
            effectiveGatewayStatus={effectiveGatewayStatus}
            composerDisabled={composerDisabled}
            onApplyStarterPrompt={applyStarterPrompt}
            onSendOnboardingWorkflow={sendOnboardingWorkflow}
            onOpenRemoteDeviceSettings={openRemoteDeviceSettings}
            onFocusComposer={() => composerInput.current?.focus()}
            showProcessTrace={showProcessTrace}
            draftChangesCount={draftChanges.length}
            hasDraftProcess={hasDraftProcess}
            activityDelegations={activityDelegations}
            settledApprovals={settledApprovals}
            renderApprovalCard={approvalCard}
            pendingPrompt={pendingPrompt}
            hasCustodyContent={hasCustodyContent}
            inlineCustodySlot={
              hasCustodyContent ? (
                <>
                  {custodyLaunchReceipt && (
                    <BotCustodyLaunchReceiptBar
                      receipt={custodyLaunchReceipt}
                      language={language}
                      onOpenTarget={(profile, targetBotId) => {
                        const target = c.allCards.find(
                          (card) => card.id === targetBotId || card.profile === profile
                        );
                        if (target) c.selectBot(target);
                        else c.selectProfile(profile);
                      }}
                    />
                  )}
                  {pendingCustodyLaunch && (
                    <BotCustodyLaunchCard
                      language={language}
                      bot={agentLaunchTarget ?? bot}
                      slug={
                        agentLaunchTarget
                          ? agentLaunchTarget.sessionId
                            ? agentLaunchTarget.id
                            : agentLaunchTarget.profile
                          : slug
                      }
                      allCards={c.allCards}
                      launch={pendingCustodyLaunch}
                      fromAgent={Boolean(agentLaunchProposalId)}
                      submitting={submittingTask}
                      error={custodyLaunchError}
                      onConfirm={(decision) => void handleConfirmCustodyLaunch(decision)}
                      onSendAsChat={() => void handleSendPendingAsChat()}
                      onCancel={handleCancelCustodyLaunch}
                    />
                  )}
                  {agentCancelProposal && (
                    <BotAgentCancelCard
                      language={language}
                      bot={bot}
                      slug={slug}
                      taskTitle={agentCancelProposal.taskTitle ?? ''}
                      submitting={agentCancelBusy}
                      onKeep={() =>
                        void agentProposals.resolve(agentCancelProposal.id, 'dismissed')
                      }
                      onConfirm={() => {
                        setAgentCancelBusy(true);
                        void agentProposals
                          .resolve(agentCancelProposal.id, 'confirmed')
                          .finally(() => {
                            if (alive.current) setAgentCancelBusy(false);
                          });
                      }}
                    />
                  )}
                  {activeCustodyTask && (
                    <BotCustodyProgressCard
                      language={language}
                      task={activeCustodyTask}
                      taskLedger={taskLedger}
                      botProfile={bot.profile}
                      harnessFocus={harnessProgress.focus}
                      harnessSteps={harnessProgress.steps}
                      suppressPendingApprovals={dockSlot === 'approval' && Boolean(dockApproval)}
                    />
                  )}
                  {reportCustodyTask && (
                    <BotCustodyReportCard
                      language={language}
                      bot={bot}
                      slug={slug}
                      workspace={c.workspace}
                      task={reportCustodyTask}
                      harnessFocus={harnessProgress.focus}
                      harnessSteps={harnessProgress.steps}
                      onForwardReport={
                        onShareMaterial && c.activeSessionId
                          ? (text) =>
                              onShareMaterial({
                                kind: 'bot',
                                conversationId: c.activeSessionId!,
                                entityId: bot.id,
                                title: bot.displayName,
                                messageId: `custody-report:${reportCustodyTask.id}`,
                                originalText: text,
                                slug,
                              })
                          : undefined
                      }
                      onRetry={
                        window.electronAPI?.botTaskLedger?.retryTask
                          ? (taskId) => {
                              setDismissedReportIds((previous) => new Set(previous).add(taskId));
                              void window.electronAPI?.botTaskLedger?.retryTask?.(taskId);
                            }
                          : undefined
                      }
                    />
                  )}
                </>
              ) : null
            }
            inlineBubbleClarify={
              dockSlot === 'prompt' && pendingPrompt?.kind === 'clarify'
                ? (precedingProse) => (
                    <BotPendingPromptCard
                      key={promptKey(pendingPrompt)}
                      prompt={pendingPrompt}
                      language={language}
                      profile={bot.profile}
                      projectPath={c.workspace}
                      embeddedInBubble
                      precedingProse={precedingProse}
                      onAnswer={
                        inlineResponder
                          ? (answer) => answerPrompt(pendingPrompt, answer, inlineResponder)
                          : undefined
                      }
                      onChoiceAnswer={
                        legacyChoiceResponder
                          ? (answer) => answerPrompt(pendingPrompt, answer, legacyChoiceResponder)
                          : undefined
                      }
                      onSealed={(summary) => {
                        sessionVaultReceipts(pendingPrompt.sessionId)?.set(
                          JSON.stringify([summary.scope, summary.projectPath, summary.envVar]),
                          summary
                        );
                        if (alive.current) refreshPendingPrompt((value) => value + 1);
                      }}
                      onRespond={respondInWorkbench}
                    />
                  )
                : dockSlot === 'question'
                  ? () => (
                      <div className="bot-clarify-embedded bot-clarify-embedded--continued">
                        <ClarificationQuestionCard
                          payload={harnessProgress.pendingQuestion}
                          onSubmitAnswer={(answer) => {
                            void c.sendPrompt(answer).then((accepted) => {
                              if (!accepted) setDraft((current) => current || answer);
                            });
                          }}
                          onFillDraft={setDraft}
                          language={language}
                          onDismiss={harnessProgress.clearQuestion}
                        />
                      </div>
                    )
                  : undefined
            }
            inlinePendingPrompt={
              dockSlot === 'prompt' && pendingPrompt && pendingPrompt.kind !== 'clarify' ? (
                <BotPendingPromptCard
                  key={promptKey(pendingPrompt)}
                  prompt={pendingPrompt}
                  language={language}
                  profile={bot.profile}
                  projectPath={c.workspace}
                  onAnswer={
                    inlineResponder
                      ? (answer) => answerPrompt(pendingPrompt, answer, inlineResponder)
                      : undefined
                  }
                  onChoiceAnswer={
                    legacyChoiceResponder
                      ? (answer) => answerPrompt(pendingPrompt, answer, legacyChoiceResponder)
                      : undefined
                  }
                  onSealed={(summary) => {
                    sessionVaultReceipts(pendingPrompt.sessionId)?.set(
                      JSON.stringify([summary.scope, summary.projectPath, summary.envVar]),
                      summary
                    );
                    if (alive.current) refreshPendingPrompt((value) => value + 1);
                  }}
                  onRespond={respondInWorkbench}
                />
              ) : null
            }
            currentReceipts={currentReceipts}
            onRefreshPendingPrompt={() => refreshPendingPrompt((value) => value + 1)}
            latestAssistant={latestAssistant}
            proposalReceipts={proposalReceipts}
            groupsController={groupsController}
            onOpenGroup={onOpenGroup}
          />
          <ComposerDockQueue count={waitingCount} language={language} />
          {dockSlot === 'progress' && !activeCustodyTask && (
            <HarnessProgressBar
              language={language}
              focus={harnessProgress.focus}
              steps={harnessProgress.steps}
              onDismiss={harnessProgress.clearProgress}
            />
          )}
          {!cliBacked && isVisible && activeSessionId && c.activeSessionEpoch != null && (
            <InterruptedPromptNotice
              key={JSON.stringify([activeSessionId, c.activeSessionEpoch])}
              sessionId={activeSessionId}
              language={language}
              onResolved={() => void c.refresh({ silent: true })}
            />
          )}
          <LaunchTaskDraftSlot
            SetupModal={LazyBotRoutineModal}
            key={draftKey}
            active={isVisible && bot.kind === 'direct' && bot.profile === null && !c.loading}
            space="bots"
            language={language}
            draft={draft}
            hasAttachments={attachments.length > 0}
            onChange={setDraft}
            profile={bot.profile}
          />
          <BotComposerForm
            language={language}
            controller={c}
            taskLedger={taskLedger}
            botDisplayName={bot.displayName}
            stageComposerRef={stageComposer}
            onOpenTasks={() => navigateDrawer('tasks')}
            jumpToLatest={jumpToLatest}
            filePickerRef={filePicker}
            composerInputRef={composerInput}
            pickerGenerationRef={pickerGeneration}
            transferGenerationRef={transferGeneration}
            composerTypingTimerRef={composerTypingTimer}
            composingRef={composing}
            revealReplyOnCloseRef={revealReplyOnClose}
            cliBacked={cliBacked}
            cliAttachmentHint={cliAttachmentHint}
            showJumpToBottom={showJumpToBottom || (responding && scrolledAway)}
            stageCanvasOpen={!!stageCanvas}
            stripTasks={stripTasks}
            taskNotice={taskNotice}
            setTaskNotice={setTaskNotice}
            voice={voice}
            composerNotice={composerNotice}
            setComposerNotice={setComposerNotice}
            attachmentError={attachmentError}
            setAttachmentError={setAttachmentError}
            attachments={attachments}
            setAttachments={setAttachments}
            addAttachments={addAttachments}
            dockApproval={dockSlot === 'approval' ? dockApproval : null}
            onApproveAll={canApproveAll ? approveAll : undefined}
            approvalQueueBusy={approvalQueueBusy}
            bulkApprovalError={
              bulkApprovalError?.sessionId === activeSessionId
                ? bulkApprovalError?.message
                : undefined
            }
            currentApprovals={currentApprovals}
            approvalIndex={approvalIndex}
            submittingApprovals={submittingApprovals}
            setSelectedApprovalKey={setSelectedApprovalKey}
            renderApprovalCard={approvalCard}
            pendingPrompt={pendingPrompt}
            scrolledAway={scrolledAway}
            stageRunning={stageRunning}
            canvasTitle={canvasTitle}
            latestAssistantPlainExcerpt={latestAssistantPlainExcerpt}
            latestAssistantKey={latestAssistantKey}
            closeStageCanvas={closeStageCanvas}
            setDismissedReply={setDismissedReply}
            queueKey={queueKey}
            queuedItems={queuedItems}
            dispatchMode={dispatchMode}
            setDispatchMode={setDispatchMode}
            draft={draft}
            setDraft={setDraft}
            composerMultiline={composerMultiline}
            draftDisabled={draftDisabled}
            composerDisabled={composerDisabled}
            clearComposerTypingTimer={clearComposerTypingTimer}
            composerState={composerState}
            setComposerState={setComposerState}
            responding={responding}
            submittingTask={submittingTask}
            collecting={collecting}
            onSubmit={submitMessage}
            activeCustodyTask={activeCustodyTask}
            onSteerCustodyTask={handleSteerCustodyTask}
            onPauseCustodyTask={
              activeCustodyTask
                ? async () => {
                    await taskLedger.pauseTask(activeCustodyTask.id, 'user_paused');
                  }
                : undefined
            }
            onResumeCustodyTask={
              activeCustodyTask
                ? async () => {
                    await taskLedger.resumeTask(activeCustodyTask.id);
                  }
                : undefined
            }
            onCancelCustodyTask={
              activeCustodyTask
                ? async () => {
                    await taskLedger.cancelTask(activeCustodyTask.id, 'user_cancelled');
                  }
                : undefined
            }
          />
        </div>
        <BotInfoDrawer
          language={language}
          controller={c}
          tasksController={{
            ...taskLedger,
            tasks: drawerTasks,
            unacknowledgedCount: drawerTasks.filter(
              (task) => isInboxTask(task) || hasPendingApproval(task)
            ).length,
          }}
          clearContextDisabled={clearContextDisabled}
          navigationRef={drawerNavigation}
          hidden={!!stageCanvas}
          openDeviceSettingsToken={openDeviceSettingsToken}
          onDeviceSettingsConsumed={handleDeviceSettingsConsumed}
          onDeviceModalSettled={handleDeviceModalSettled}
          onClose={() => {
            c.setDrawerTab(null);
            drawerFocus.restoreFocus();
          }}
        />
      </div>
    </main>
  );
  return (
    <BotStageCanvasContext.Provider value={openStageCanvas}>
      <ProposalPreviewContext.Provider value={openStageProposal}>
        <ActivityProfileContext.Provider value={slug}>
          {conversation}
        </ActivityProfileContext.Provider>
      </ProposalPreviewContext.Provider>
    </BotStageCanvasContext.Provider>
  );
}

function BotFullAccessWarning({
  botKey,
  language,
  sessionId,
  visible,
}: {
  botKey: string;
  language: BotLanguage;
  sessionId: string;
  visible: boolean;
}) {
  const hasLease = Boolean(useBotPermissionPolicy(botKey).lease);
  const [fullAccess, setFullAccess] = useState(false);
  useEffect(() => {
    const readMode = window.electronAPI?.oriaCore?.getPermissionMode;
    if (!visible || hasLease || !readMode) {
      setFullAccess(false);
      return;
    }
    let active = true;
    void readMode({ sessionId }).then(
      (mode) => {
        if (active) setFullAccess(mode.executionPolicy === 'full-auto');
      },
      () => {
        if (active) setFullAccess(false);
      }
    );
    return () => {
      active = false;
    };
  }, [sessionId, visible, hasLease]);

  return (
    <FullAccessNotice
      fullAccess={fullAccess && !hasLease}
      hasMessages
      language={language}
      sessionKey={sessionId}
      visible={visible}
    />
  );
}
