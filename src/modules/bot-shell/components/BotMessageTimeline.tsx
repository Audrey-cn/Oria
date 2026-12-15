import {
  rateLimitGuidance,
  rateLimitMessage,
} from '../../../shared/lib/oria-core/gatewayTurnErrors';
import { extractHandoffReturn } from '../../../shared/lib/botHandoff';
import { BotHandoffReturnRow } from './BotHandoffReturnRow';
import { Fragment, useEffect, useState, useRef, type ReactNode, type RefObject } from 'react';
import { AlertCircle, RotateCw, Trash2 } from 'lucide-react';
import {
  ProposalDecisionPill,
  ProposalReceiptTurn,
  type useDisplayedProposalReceipts,
} from '../../../shared/ui/ProposalDecisionPill';
import { SealedVaultReceipt } from '../../../shared/ui/VaultSecretCard';
import {
  formatRelativeTime,
  parseMaterialHandoffMessage,
  userMessageDisplayText,
} from '../../../shared/utils';
import { BotForwardedMessage, selectedSnippetIn } from './BotMaterialHandoff';
import {
  BotMessageContextMenu,
  captureBubbleSelection,
  shouldOpenMessageContextMenu,
  type BotMessageContextMenuState,
} from './BotMessageContextMenu';
import { userProposalDecision } from '../../../shared/utils/userMessageDisplayText';
import { promptKey, sealedBotReceipts } from '../hooks/botComposerStores';
import type { useBotApprovalPrompts } from '../hooks/useBotApprovalPrompts';
import type { BotGroupsController } from '../hooks/useBotGroups';
import type { BotShellController } from '../hooks/useBotShell';
import { getBotAppearance } from '../model/botAppearance';
import {
  hasSpecialistBots,
  shouldShowBotGuidedOnboarding,
  useBotGuidedOnboarding,
} from '../model/botGuidedOnboarding';
import type { BotStreamMotionState } from '../model/botMotion';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import { botMessageIdentity } from '../model/botChatEdits';
import type {
  BotApprovalRequest,
  BotPendingPrompt,
  BotTaskRecovery,
} from '../model/botInteractiveCards';
import { coalesceBotTurns, visibleBotAssistantText } from '../model/botProjection';
import { botStrings } from '../model/strings';
import type { BotLanguage, BotMessage } from '../model/types';
import { BotDelegationProgressPill } from './BotInteractiveCards';
import { BotGuidedOnboarding } from './BotGuidedOnboarding';
import { BotMarkdown } from './BotMarkdown';
import { BotHistoryLoading } from './BotHistoryLoading';
import { isTakeoverResumeReply, takeoverStopReplies } from './HumanTakeoverCard';
import {
  BotAssistantContent,
  BotDateSeparator,
  BotTurnFooter,
  BotTurnTail,
  ContextArchiveDivider,
  botAssistantSegments,
  botCalendarDay,
  botMessageTime,
  botTimestampGrouped,
  messageDate,
  parseBotDmEnvelope,
} from './BotMessageParts';
import { BotOrb } from './BotOrb';
import { BotTurnProcessRow } from './BotTurnProcessRow';
import { botToolLabel } from '../model/botToolLabel';
import { extractPreviewPaths } from '@/shared/lib/previewDirectives';
import { TurnDisclosureScope, TurnDisclosures } from '../../chat-shell';
import './bot-live-turn.css';

interface LiveThinkingProps {
  language: BotLanguage;
  tools: BotMessage['toolSteps'];
  activeToolName?: string | null;
  activeToolLabel?: string;
  slug: string | null;
  showPortrait: boolean;
  handoffTarget?: string | null;
  writing: boolean;
}

function liveThinkingLabel({
  language,
  tools,
  activeToolName,
  activeToolLabel,
  handoffTarget,
  writing,
}: LiveThinkingProps) {
  const zh = language === 'zh';
  if (handoffTarget)
    return zh ? `正在交接给 ${handoffTarget}…` : `Handing off to ${handoffTarget}…`;
  const step = tools?.findLast((tool) => tool.status === 'running');
  const name = activeToolName ?? step?.name;
  if (name) {
    const label = botToolLabel(name, language);
    return zh
      ? `正在${label}…`
      : `${label}…${step?.name === name && step.summary ? ` · ${step.summary}` : ''}`;
  }
  if (activeToolLabel === 'collaborating')
    return zh ? '正在与伙伴协作…' : 'Collaborating with teammates…';
  if (activeToolLabel) return zh ? '正在执行工具…' : 'Running tools…';
  const count = tools?.filter((tool) => tool.status === 'complete').length;
  if (count)
    return zh
      ? `已完成 ${count} 步，正在整理回复…`
      : `Completed ${count} ${count === 1 ? 'step' : 'steps'}, drafting reply…`;
  if (writing) return zh ? '正在回复…' : 'Writing reply…';
  return zh ? '理一下思路…' : 'Thinking…';
}

function LiveThinking(props: LiveThinkingProps) {
  const { slug, showPortrait, language } = props;
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      1000
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="bot-live-turn" role="status">
      {showPortrait && (
        <span className="bot-live-turn-orb" aria-hidden="true">
          <BotOrb
            slug={slug}
            size="message"
            running
            motionState={
              props.activeToolName || props.tools?.some((tool) => tool.status === 'running')
                ? 'searching'
                : 'thinking'
            }
            language={language}
          />
        </span>
      )}
      <span>
        {liveThinkingLabel(props)} <time aria-hidden="true">{elapsed}s</time>
      </span>
    </div>
  );
}

export interface BotMessageTimelineProps {
  language: BotLanguage;
  controller: BotShellController;
  bot: NonNullable<BotShellController['selectedBot']>;
  slug: string | null;
  conversationKey: string;
  isVisible: boolean;
  stageCanvasOpen: boolean;
  timelineRef: RefObject<HTMLDivElement | null>;
  latestAssistantNodeRef: RefObject<HTMLDivElement | null>;
  scrolledAway: boolean;
  decisionPending: boolean;
  voiceListening: boolean;
  effectiveGatewayStatus?: string;
  streamMotion?: BotStreamMotionState;
  activeToolName?: string | null;
  handoffTarget?: string | null;
  composerDisabled: boolean;
  onApplyStarterPrompt: (prompt: string) => void;
  onSendOnboardingWorkflow?: (prompt: string) => void;
  onOpenRemoteDeviceSettings?: (
    onSettled: (result: { saved: boolean; hostLabel?: string }) => void
  ) => void;
  onFocusComposer?: () => void;
  showProcessTrace: boolean;
  draftChangesCount: number;
  hasDraftProcess: boolean;
  activityDelegations: BotTaskRecovery[];
  settledApprovals: BotApprovalRequest[];
  renderApprovalCard: (approval: BotApprovalRequest, settled?: boolean) => ReactNode;
  pendingPrompt: BotPendingPrompt | null;
  inlinePendingPrompt?: ReactNode;
  inlineBubbleClarify?: (precedingProse: string) => ReactNode;
  inlineCustodySlot?: ReactNode;
  hasCustodyContent?: boolean;
  currentReceipts: ReturnType<typeof useBotApprovalPrompts>['currentReceipts'];
  onRefreshPendingPrompt: () => void;
  latestAssistant: BotMessage | null | undefined;
  proposalReceipts: ReturnType<typeof useDisplayedProposalReceipts>;
  groupsController?: BotGroupsController;
  onOpenGroup?: (id: string) => void;
  onShareMaterial?: (source: import('./BotMaterialHandoff').BotMaterialSource) => void;
}

export function BotMessageTimeline(props: BotMessageTimelineProps) {
  return (
    <TurnDisclosures key={props.conversationKey} scope={`bot:${props.conversationKey}`}>
      <TurnDisclosureScope.Provider value="process">
        <BotMessageTimelineContent {...props} />
      </TurnDisclosureScope.Provider>
    </TurnDisclosures>
  );
}

function BotMessageTimelineContent({
  language,
  controller: c,
  bot,
  slug,
  conversationKey,
  isVisible,
  stageCanvasOpen,
  timelineRef,
  latestAssistantNodeRef,
  scrolledAway,
  decisionPending,
  voiceListening,
  effectiveGatewayStatus,
  streamMotion = 'thinking',
  activeToolName,
  handoffTarget,
  composerDisabled,
  onApplyStarterPrompt,
  onSendOnboardingWorkflow,
  onOpenRemoteDeviceSettings,
  onFocusComposer,
  showProcessTrace,
  draftChangesCount,
  hasDraftProcess,
  activityDelegations,
  settledApprovals,
  renderApprovalCard,
  pendingPrompt,
  inlinePendingPrompt,
  inlineBubbleClarify,
  inlineCustodySlot,
  hasCustodyContent = false,
  currentReceipts,
  onRefreshPendingPrompt,
  latestAssistant,
  proposalReceipts,
  groupsController,
  onOpenGroup,
  onShareMaterial,
}: BotMessageTimelineProps) {
  const t = botStrings(language);
  const [contextMenu, setContextMenu] = useState<BotMessageContextMenuState | null>(null);
  const appearance = bot.appearance ?? getBotAppearance(slug);
  function messagePortrait(live = false) {
    const speaking = streamMotion === 'thinking' || streamMotion === 'idle';
    return (
      <span className="bot-turn-object-portrait" aria-hidden="true">
        {appearance.photoDataUrl ? (
          <img className="bot-orb-photo" alt="" src={appearance.photoDataUrl} />
        ) : (
          <ObjectCompanion
            appearance={appearance.persona}
            state={live ? (speaking ? 'speaking' : streamMotion) : 'idle'}
            animated={live && isVisible && !stageCanvasOpen}
            interactive={false}
          />
        )}
      </span>
    );
  }
  const onboardingRecord = useBotGuidedOnboarding();
  const delegationTurns = useRef(new Map<string, string>());

  const deleteMessageLabel = language === 'zh' ? '删除此条消息' : 'Delete message';
  const deleteAction = (message: BotMessage, archivedId?: string, parts = [message]) =>
    !message.pending &&
    c.deleteMessage && (
      <button
        type="button"
        className="bot-icon-button bot-message-delete"
        title={deleteMessageLabel}
        aria-label={deleteMessageLabel}
        onClick={() => parts.forEach((part) => c.deleteMessage?.(part.id, archivedId))}
      >
        <Trash2 size={13} aria-hidden="true" />
      </button>
    );

  const decisionRow = (
    message: BotMessage,
    decision: NonNullable<ReturnType<typeof userProposalDecision>>,
    archive?: string
  ) => (
    <div key={message.id} className="bot-turn bot-turn--assistant">
      <ProposalDecisionPill decision={decision} language={language} />
      {deleteAction(message, archive)}
    </div>
  );

  const showGuidedOnboarding = shouldShowBotGuidedOnboarding({
    bot,
    hasSpecialists: hasSpecialistBots(c.allCards),
    hasMessages: c.thread.messages.length > 0,
    hasArchives: Boolean(c.archivedContexts?.length),
    record: onboardingRecord,
  });

  // Capture the owning turn when a delegation first appears, so later user turns
  // leave its receipt beside the assistant response that dispatched it.
  let currentTurn = 'initial';
  const userOccurrences = new Map<string, number>();
  const assistantForTurn = new Map<string, string>();
  for (const message of c.thread.messages) {
    if (message.role === 'user') {
      // History hydration can replace provisional message IDs after completion.
      const occurrence = (userOccurrences.get(message.text) ?? 0) + 1;
      userOccurrences.set(message.text, occurrence);
      currentTurn = JSON.stringify([message.text, occurrence]);
    } else if (message.role === 'assistant' && message.kind !== 'digest')
      assistantForTurn.set(currentTurn, message.id);
  }
  const delegationsByMessage = new Map<string, BotTaskRecovery[]>();
  const liveDelegations: BotTaskRecovery[] = [];
  for (const task of activityDelegations) {
    const key = `${task.sessionId}:${task.id}`;
    const turn = delegationTurns.current.get(key) ?? currentTurn;
    delegationTurns.current.set(key, turn);
    const messageId = assistantForTurn.get(turn);
    if ((turn === currentTurn && (c.running || c.thread.draft || hasDraftProcess)) || !messageId)
      liveDelegations.push(task);
    else
      delegationsByMessage.set(messageId, [...(delegationsByMessage.get(messageId) ?? []), task]);
  }
  const delegationPill = (tasks: readonly BotTaskRecovery[] | undefined) => {
    const activeTasks = tasks?.filter((task) =>
      ['dispatched', 'running', 'queued', 'retrying', 'awaiting_approval', 'paused'].includes(
        task.status
      )
    );
    return activeTasks?.length ? (
      <BotDelegationProgressPill
        language={language}
        tasks={activeTasks}
        cards={c.allCards}
        onOpenBot={c.selectBot}
        workspace={c.workspace}
      />
    ) : null;
  };

  const messagesById = new Map<string, BotMessage>();
  for (const message of c.thread.messages) {
    messagesById.set(message.id, message);
    messagesById.set(botMessageIdentity(message), message);
  }
  const renderApprovalReceipts = (receipts: BotApprovalRequest[]) => {
    const cards = receipts.map((approval) => renderApprovalCard(approval, true));
    if (receipts.length <= 1) return cards;
    return (
      <details className="bot-approval-receipts-group">
        <summary>
          {language === 'zh'
            ? `✓ 已处理 ${receipts.length} 项权限授权 ⌄`
            : `✓ ${receipts.length} approvals resolved ⌄`}
        </summary>
        {cards}
      </details>
    );
  };
  const receiptsByMessage = new Map<BotMessage, BotApprovalRequest[]>();
  const unownedReceipts: BotApprovalRequest[] = [];
  for (const approval of settledApprovals) {
    const messageId = (approval as BotApprovalRequest & { messageId?: string }).messageId;
    const message = messageId ? messagesById.get(messageId) : undefined;
    if (message)
      receiptsByMessage.set(message, [...(receiptsByMessage.get(message) ?? []), approval]);
    else unownedReceipts.push(approval);
  }

  const liveDraft: BotMessage = {
    id: 'streaming',
    role: 'assistant',
    text: c.thread.draft,
    pending: true,
    messageUid: c.thread.draftMessageUid,
    turnId: c.thread.draftTurnId,
    segment: c.thread.draftSegment,
    reasoning: c.thread.draftReasoning,
    toolSteps: c.thread.draftToolSteps,
    artifactPaths: c.thread.draftArtifactPaths,
  };
  // retryConversation only reloads history. A provider limit requires waiting
  // or changing model, and refreshing would clear the only actionable notice.
  const rateLimited =
    c.thread.error === rateLimitGuidance.en || c.thread.error === rateLimitGuidance.zh;
  const runActive = !c.thread.error && Boolean(c.thread.running || c.running);
  const historyPending =
    !c.thread.error &&
    !!(c.thread.loading || (c.activeSessionId && (!c.thread.loaded || c.activeHistoryPrefetched)));
  const showDraft = !!(
    (runActive && !decisionPending) ||
    c.thread.draft ||
    c.thread.draftArtifactPaths?.length ||
    draftChangesCount ||
    (showProcessTrace && hasDraftProcess)
  );
  const turns = coalesceBotTurns(showDraft ? [...c.thread.messages, liveDraft] : c.thread.messages);
  // Choose the visible bubble once. Moving a live form when history arrives
  // would detach its focused control and discard an answer being typed.
  const clarifyRequest = inlineBubbleClarify
    ? pendingPrompt
      ? promptKey(pendingPrompt)
      : conversationKey
    : null;
  const [clarifyHost, setClarifyHost] = useState<{ request: string | null; turn?: string }>({
    request: null,
  });
  if (clarifyRequest !== clarifyHost.request) {
    const last = turns.at(-1)?.message;
    setClarifyHost({
      request: clarifyRequest,
      turn:
        clarifyRequest &&
        !historyPending &&
        last?.role === 'assistant' &&
        (last.kind ?? 'chat') === 'chat'
          ? botMessageIdentity(last)
          : undefined,
    });
  }
  const clarifyTurn =
    clarifyHost.turn &&
    turns.some(({ message }) => botMessageIdentity(message) === clarifyHost.turn)
      ? clarifyHost.turn
      : undefined;
  const latestSentUserIndex = turns.findLastIndex(
    ({ message }) => message.role === 'user' && !message.pending
  );
  let lastMessageDay = '';

  return (
    <div
      key={conversationKey}
      ref={timelineRef}
      hidden={stageCanvasOpen}
      role="log"
      aria-label={bot.displayName}
      aria-live="polite"
      aria-busy={historyPending}
      tabIndex={0}
      data-following={!scrolledAway}
      className="bot-timeline scrollbar-auto-hide"
    >
      <div className="bot-messages">
        {historyPending &&
          !c.thread.messages.length &&
          !showDraft &&
          !pendingPrompt &&
          !c.archivedContexts?.length && <BotHistoryLoading label={t.loadingConversation} />}
        {!historyPending &&
          !c.thread.error &&
          !runActive &&
          !pendingPrompt &&
          !hasCustodyContent &&
          !currentReceipts?.size &&
          !draftChangesCount &&
          c.thread.messages.length === 0 &&
          !c.archivedContexts?.length &&
          !c.thread.draft &&
          (showGuidedOnboarding ? (
            <BotGuidedOnboarding
              language={language}
              controller={c}
              bot={bot}
              record={onboardingRecord}
              disabled={composerDisabled}
              onSendCustomWorkflow={(prompt) =>
                onSendOnboardingWorkflow
                  ? onSendOnboardingWorkflow(prompt)
                  : onApplyStarterPrompt(prompt)
              }
              onOpenRemoteDeviceSettings={(onSettled) => {
                if (onOpenRemoteDeviceSettings) onOpenRemoteDeviceSettings(onSettled);
                else onSettled({ saved: false });
              }}
              onFocusComposer={() => onFocusComposer?.()}
            />
          ) : (
            <div className="bot-empty py-16" data-companion-reach="hero">
              <div className="bot-empty-inner">
                <BotOrb
                  slug={slug}
                  size="hero"
                  interactive
                  language={language}
                  listening={voiceListening}
                  motionState={voiceListening ? 'listening' : 'idle'}
                  gatewayStatus={effectiveGatewayStatus}
                />
                <h3>{t.newConversation}</h3>
                <p>{t.startHint}</p>
                {bot.kind === 'direct' && (
                  <div
                    className="bot-starter-prompts"
                    role="group"
                    aria-label={language === 'zh' ? '试试这样问' : 'Try a prompt'}
                  >
                    {(language === 'zh'
                      ? ['帮我总结今天的重点', '创建一个定时巡检任务', '帮我调研一个主题']
                      : [
                          'Summarize today’s priorities',
                          'Create a scheduled check-in',
                          'Help me research a topic',
                        ]
                    ).map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        disabled={composerDisabled}
                        onClick={() => onApplyStarterPrompt(prompt)}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        {c.archivedContexts?.map(({ id, sessionId, workspace, messages }) => (
          <Fragment key={id}>
            {coalesceBotTurns(
              messages.filter(
                (message) =>
                  !message.pending &&
                  (message.text || message.toolSteps?.length || message.artifactPaths?.length)
              )
            ).map(({ message, parts }) => {
              const decision = message.role === 'user' && userProposalDecision(message.text);
              if (decision) return decisionRow(message, decision, id);
              if (
                message.role === 'user' &&
                (isTakeoverResumeReply(message.text) ||
                  Object.values(takeoverStopReplies).includes(message.text.trim()))
              )
                return null;
              const text =
                message.role === 'assistant'
                  ? botAssistantSegments(visibleBotAssistantText(parts, language))
                      .flatMap((segment) => (segment.type === 'text' ? [segment.text] : []))
                      .join('\n\n')
                  : message.text;
              if (
                !text.trim() &&
                !(
                  message.role === 'assistant' &&
                  (message.toolSteps?.length || message.artifactPaths?.length)
                )
              )
                return null;
              const portrait =
                bot.kind === 'direct' &&
                message.role === 'assistant' &&
                message.kind !== 'digest' &&
                text.trim();
              const role = message.role === 'user' ? 'user' : 'assistant';
              const copyValue = role === 'user' ? userMessageDisplayText(text, '', language) : text;
              return (
                <div
                  key={message.id}
                  className={`bot-turn bot-turn--${role}`}
                  data-portrait-gutter={portrait ? true : undefined}
                  onContextMenu={(event) => {
                    if (!shouldOpenMessageContextMenu(event.target)) return;
                    const selectedText = captureBubbleSelection(event.currentTarget);
                    const canDelete = !message.pending && !!c.deleteMessage;
                    if (!selectedText && !copyValue && !canDelete) return;
                    event.preventDefault();
                    setContextMenu({
                      x: event.clientX,
                      y: event.clientY,
                      copyValue,
                      selectedText,
                      onDelete: canDelete
                        ? () => parts.forEach((part) => c.deleteMessage?.(part.id, id))
                        : undefined,
                    });
                  }}
                >
                  {role === 'assistant' &&
                    (showProcessTrace ||
                      message.toolSteps?.some(
                        (tool) =>
                          tool.status === 'error' ||
                          ('exitCode' in tool &&
                            typeof tool.exitCode === 'number' &&
                            tool.exitCode !== 0)
                      )) && (
                      <BotTurnProcessRow
                        message={message}
                        archiveId={sessionId ?? id}
                        language={language}
                        showReasoning={showProcessTrace}
                      />
                    )}
                  {text.trim() && (
                    <article className={`bot-message bot-message--${role}`}>
                      {role === 'user' ? (
                        (() => {
                          const returned = extractHandoffReturn(text);
                          if (returned)
                            return (
                              <BotHandoffReturnRow
                                handoff={returned}
                                label={userMessageDisplayText(text, '', language)}
                                language={language}
                              />
                            );
                          const forwarded = parseMaterialHandoffMessage(text, language);
                          return forwarded ? (
                            <BotForwardedMessage handoff={forwarded} language={language} />
                          ) : (
                            <p className="bot-message-text">
                              {userMessageDisplayText(text, '', language)}
                            </p>
                          );
                        })()
                      ) : (
                        <BotMarkdown
                          text={text}
                          language={language}
                          workspace={workspace}
                          sessionId={sessionId ?? id}
                        />
                      )}
                    </article>
                  )}
                  {role === 'assistant' && (
                    <BotTurnTail
                      paths={message.artifactPaths}
                      inlinePaths={extractPreviewPaths(text)}
                      language={language}
                      sessionId={sessionId ?? id}
                      workspace={workspace}
                    />
                  )}
                  {portrait ? messagePortrait() : null}
                  {deleteAction(message, id, parts)}
                  <BotTurnFooter
                    timestamp={message.timestamp}
                    language={language}
                    text={role === 'user' ? userMessageDisplayText(text, '', language) : text}
                    groupTail
                  />
                </div>
              );
            })}
            <ContextArchiveDivider language={language} />
          </Fragment>
        ))}
        {turns.map(({ message, parts }, index) => {
          const previous = turns[index - 1]?.message;
          const decision = message.role === 'user' && userProposalDecision(message.text);
          if (decision) {
            return proposalReceipts.includes(previous?.id, decision)
              ? null
              : decisionRow(message, decision);
          }
          if (
            message.role === 'user' &&
            (isTakeoverResumeReply(message.text) ||
              Object.values(takeoverStopReplies).includes(message.text.trim()))
          )
            return null;
          const streaming = parts.includes(liveDraft);
          const hasNewerUserMessage = index < latestSentUserIndex;
          if (message.kind === 'context-archive')
            return <ContextArchiveDivider key={message.id} language={language} />;
          const stableMessageKey = botMessageIdentity(message);
          const receipts = parts.flatMap((part) => receiptsByMessage.get(part) ?? []);
          const digestLabel =
            message.digestSource === 'system' ||
            (message.role === 'system' && message.digestSource !== 'routine')
              ? language === 'zh'
                ? '系统动态'
                : 'System update'
              : language === 'zh'
                ? '定时巡检'
                : 'Routine check';
          const grouped = botTimestampGrouped(
            message.timestamp,
            previous?.timestamp,
            message.role === previous?.role &&
              (message.kind ?? 'chat') === (previous?.kind ?? 'chat')
          );
          const next = turns[index + 1]?.message;
          const groupTail = !botTimestampGrouped(
            next?.timestamp,
            message.timestamp,
            next?.role === message.role && (next?.kind ?? 'chat') === (message.kind ?? 'chat')
          );
          const date = messageDate(message.timestamp);
          const previousDate = messageDate(previous?.timestamp);
          const timeGap =
            date &&
            previousDate &&
            botCalendarDay(message.timestamp) === botCalendarDay(previous?.timestamp) &&
            date.getTime() - previousDate.getTime() >= 5 * 60 * 1000;
          const day = botCalendarDay(message.timestamp);
          const relativeTime = formatRelativeTime(message.timestamp, language);
          const newDay = !!day && day !== lastMessageDay;
          if (day) lastMessageDay = day;
          const visibleProse =
            message.role === 'assistant'
              ? botAssistantSegments(visibleBotAssistantText(parts, language))
                  .flatMap((segment) => (segment.type === 'text' ? [segment.text] : []))
                  .join('\n\n')
                  .trim()
              : '';
          const canEmbedClarifyInThisTurn =
            !!inlineBubbleClarify && stableMessageKey === clarifyTurn;
          const portrait = Boolean(
            bot.kind === 'direct' &&
            message.role === 'assistant' &&
            message.kind !== 'digest' &&
            visibleProse
          );
          const copyValue =
            message.role === 'user'
              ? userMessageDisplayText(
                  parseBotDmEnvelope(message.text, language)?.body ?? message.text,
                  '',
                  language
                )
              : visibleProse || message.text;
          const forwardOriginal = visibleProse || message.text;
          const canForward = Boolean(
            onShareMaterial &&
            !streaming &&
            !message.pending &&
            message.role === 'assistant' &&
            c.activeSessionId &&
            message.text.trim()
          );
          const canDelete = Boolean(!message.pending && c.deleteMessage);
          return (
            <Fragment key={stableMessageKey}>
              {newDay && <BotDateSeparator timestamp={message.timestamp} language={language} />}
              {timeGap && (
                <div className="bot-time-gap" data-bot-time-gap>
                  <time dateTime={message.timestamp} title={botMessageTime(message.timestamp)}>
                    {botMessageTime(message.timestamp) || relativeTime}
                  </time>
                </div>
              )}
              <div
                className={`bot-turn bot-turn--${message.role === 'user' ? 'user' : 'assistant'}`}
                data-turn-anchor={message.messageUid ?? message.timestamp}
                data-grouped={grouped}
                data-portrait-gutter={portrait || undefined}
                ref={
                  latestAssistant && parts.includes(latestAssistant)
                    ? latestAssistantNodeRef
                    : undefined
                }
                onContextMenu={(event) => {
                  if (message.pending || !shouldOpenMessageContextMenu(event.target)) return;
                  const selectedText = captureBubbleSelection(event.currentTarget);
                  if (!selectedText && !copyValue && !canForward && !canDelete) return;
                  const selectedExcerpt =
                    selectedText &&
                    selectedText.length <= 4000 &&
                    forwardOriginal.includes(selectedText)
                      ? selectedText
                      : undefined;
                  event.preventDefault();
                  setContextMenu({
                    x: event.clientX,
                    y: event.clientY,
                    copyValue,
                    selectedText,
                    hasForwardSelection: !!selectedExcerpt,
                    onForward: canForward
                      ? () =>
                          onShareMaterial?.({
                            kind: 'bot',
                            conversationId: c.activeSessionId!,
                            entityId: bot.id,
                            title: bot.displayName,
                            messageId: message.messageUid ?? message.id,
                            originalText: forwardOriginal,
                            slug,
                            selectedExcerpt,
                          })
                      : undefined,
                    onDelete: canDelete
                      ? () => parts.forEach((part) => c.deleteMessage?.(part.id, undefined))
                      : undefined,
                  });
                }}
              >
                {message.kind === 'digest' || message.role === 'system' ? (
                  <article
                    key={stableMessageKey}
                    aria-label={digestLabel}
                    className="bot-digest bot-digest-card"
                    data-bot-digest
                  >
                    <div className="bot-digest-header">
                      <span className="bot-digest-badge">
                        <span aria-hidden="true">✦</span>
                        {digestLabel}
                        {relativeTime && (
                          <>
                            <span aria-hidden="true">·</span>
                            <time
                              dateTime={message.timestamp}
                              title={botMessageTime(message.timestamp)}
                            >
                              {relativeTime}
                            </time>
                          </>
                        )}
                      </span>
                    </div>
                    {(showProcessTrace ||
                      message.toolSteps?.some((tool) => tool.status === 'error')) && (
                      <BotTurnProcessRow
                        message={message}
                        language={language}
                        showReasoning={showProcessTrace}
                      />
                    )}
                    <BotMarkdown
                      text={message.text}
                      language={language}
                      sessionId={c.activeSessionId ?? undefined}
                      workspace={c.workspace}
                    />
                  </article>
                ) : (
                  <>
                    {message.role === 'assistant' && bot.kind === 'group' && !grouped && (
                      <span aria-hidden="true" className="bot-message-label">
                        {bot.displayName}
                      </span>
                    )}
                    {message.role === 'assistant' ? (
                      <>
                        {(showProcessTrace ||
                          message.toolSteps?.some(
                            (tool) =>
                              tool.status === 'error' ||
                              ('exitCode' in tool &&
                                typeof tool.exitCode === 'number' &&
                                tool.exitCode !== 0)
                          )) && (
                          <BotTurnProcessRow
                            key="turn-process"
                            message={message}
                            language={language}
                            running={streaming && runActive}
                            pausedBy={
                              streaming
                                ? c.thread.error
                                  ? 'error'
                                  : decisionPending
                                    ? 'decision'
                                    : undefined
                                : undefined
                            }
                            showReasoning={showProcessTrace}
                          />
                        )}
                        <ProposalReceiptTurn.Provider value={proposalReceipts.scope(message.id)}>
                          <BotAssistantContent
                            message={message}
                            parts={parts}
                            changes={message.toolSteps}
                            streaming={streaming}
                            stableKey={stableMessageKey}
                            text={message.text}
                            language={language}
                            controller={c}
                            groupsController={groupsController}
                            onOpenGroup={onOpenGroup}
                            proseBubbles
                            grouped={grouped}
                            superseded={hasNewerUserMessage}
                            artifactPaths={message.artifactPaths}
                            bubbleAddon={
                              canEmbedClarifyInThisTurn
                                ? inlineBubbleClarify(visibleProse)
                                : undefined
                            }
                          >
                            {receipts.length > 0 ? renderApprovalReceipts(receipts) : null}
                          </BotAssistantContent>
                        </ProposalReceiptTurn.Provider>
                        {streaming &&
                          runActive &&
                          !decisionPending &&
                          !pendingPrompt &&
                          !inlineBubbleClarify &&
                          !(showProcessTrace && hasDraftProcess) && (
                            <LiveThinking
                              language={language}
                              tools={message.toolSteps}
                              activeToolName={activeToolName}
                              activeToolLabel={c.thread.activeToolLabel}
                              slug={slug}
                              showPortrait={!portrait}
                              writing={!!visibleProse}
                              handoffTarget={handoffTarget}
                            />
                          )}
                      </>
                    ) : (
                      (() => {
                        const dm = parseBotDmEnvelope(message.text, language);
                        const rawBody = dm ? dm.body : message.text;
                        const forwarded = parseMaterialHandoffMessage(rawBody, language);
                        const returnedHandoff = extractHandoffReturn(rawBody);
                        return (
                          <>
                            {dm && (
                              <span className="bot-dm-sender-badge" data-bot-dm-sender>
                                <BotOrb slug={dm.senderSlug} size="message" language={language} />
                                {dm.senderLabel}
                              </span>
                            )}
                            <article
                              aria-label={t.message}
                              className="bot-message bot-message--user"
                              data-grouped={grouped}
                              data-bot-dm={dm ? 'true' : undefined}
                              data-bot-forwarded={forwarded ? 'true' : undefined}
                            >
                              {returnedHandoff ? (
                                <BotHandoffReturnRow
                                  handoff={returnedHandoff}
                                  label={userMessageDisplayText(rawBody, '', language)}
                                  language={language}
                                />
                              ) : forwarded ? (
                                <BotForwardedMessage handoff={forwarded} language={language} />
                              ) : (
                                <p className="bot-message-text">
                                  {userMessageDisplayText(
                                    rawBody,
                                    language === 'zh' ? '（无内容）' : '(no content)',
                                    language
                                  )}
                                </p>
                              )}
                            </article>
                          </>
                        );
                      })()
                    )}
                    {message.role === 'assistant' &&
                      delegationPill(
                        streaming
                          ? liveDelegations
                          : parts.flatMap((part) => delegationsByMessage.get(part.id) ?? [])
                      )}
                  </>
                )}
                {message.kind === 'digest' && !!message.artifactPaths?.length && (
                  <BotTurnTail
                    paths={message.artifactPaths}
                    inlinePaths={extractPreviewPaths(message.text)}
                    language={language}
                    sessionId={c.activeSessionId ?? undefined}
                    workspace={c.workspace}
                  />
                )}
                {(message.role !== 'assistant' || message.kind === 'digest') &&
                  receipts.length > 0 && (
                    <BotTurnTail language={language}>
                      {renderApprovalReceipts(receipts)}
                    </BotTurnTail>
                  )}
                {portrait && (!grouped || streaming) && messagePortrait(streaming && runActive)}
                {deleteAction(message, undefined, parts)}
                {!message.pending && (
                  <BotTurnFooter
                    timestamp={
                      message.kind === 'digest' || message.role === 'system'
                        ? undefined
                        : message.timestamp
                    }
                    groupTail={groupTail}
                    language={language}
                    text={
                      message.role === 'user'
                        ? userMessageDisplayText(
                            parseBotDmEnvelope(message.text, language)?.body ?? message.text,
                            '',
                            language
                          )
                        : visibleProse || message.text
                    }
                    onForward={
                      onShareMaterial &&
                      !streaming &&
                      message.role === 'assistant' &&
                      c.activeSessionId &&
                      message.text.trim()
                        ? () =>
                            onShareMaterial({
                              kind: 'bot',
                              conversationId: c.activeSessionId!,
                              entityId: bot.id,
                              title: bot.displayName,
                              messageId: message.messageUid ?? message.id,
                              originalText: visibleProse || message.text,
                              slug,
                              selectedExcerpt: selectedSnippetIn(visibleProse || message.text),
                            })
                        : undefined
                    }
                  />
                )}
              </div>
            </Fragment>
          );
        })}
        {!c.thread.running &&
          !c.running &&
          !c.thread.draft &&
          draftChangesCount === 0 &&
          !(showProcessTrace && hasDraftProcess) &&
          liveDelegations.length > 0 && (
            <div className="bot-turn bot-turn--assistant" data-grouped={false}>
              {bot.kind === 'group' && (
                <span aria-hidden="true" className="bot-message-label">
                  {bot.displayName}
                </span>
              )}
              {delegationPill(liveDelegations)}
            </div>
          )}
        {unownedReceipts.length > 0 && (
          <div className="bot-approval-receipts" data-bot-approval-receipts>
            {renderApprovalReceipts(unownedReceipts)}
          </div>
        )}
        {Array.from(currentReceipts ?? []).map(([key, summary]) => (
          <SealedVaultReceipt
            key={key}
            summary={summary}
            language={language}
            onRevoked={() => {
              for (const receipts of sealedBotReceipts
                .get(window.electronAPI?.oriaCore)
                ?.values() ?? [])
                receipts.delete(key);
              onRefreshPendingPrompt();
            }}
          />
        ))}
        {c.thread.error && (
          <div role="alert" className="bot-error bot-error-inline">
            <span className="bot-error-body">
              <AlertCircle size={14} className="bot-error-icon" aria-hidden="true" />
              <span>{rateLimited ? rateLimitMessage(language) : c.thread.error}</span>
            </span>
            {!rateLimited && (
              <button type="button" onClick={c.retryConversation} className="bot-retry">
                <RotateCw size={12} aria-hidden="true" />
                <span>{t.retry}</span>
              </button>
            )}
          </div>
        )}
        {inlineBubbleClarify && !clarifyTurn && (
          <div className="bot-turn bot-turn--assistant" data-grouped={false}>
            <article
              aria-label={bot.displayName}
              className="bot-message bot-message--assistant bot-turn-bubble"
              data-grouped="false"
              data-has-addon="true"
            >
              {inlineBubbleClarify('')}
            </article>
          </div>
        )}
        {inlinePendingPrompt && (
          <div
            className="bot-turn bot-turn--assistant bot-turn--pending-prompt"
            data-grouped={false}
          >
            {inlinePendingPrompt}
          </div>
        )}
        {inlineCustodySlot}
      </div>
      <BotMessageContextMenu
        menu={contextMenu}
        language={language}
        onClose={() => setContextMenu(null)}
      />
    </div>
  );
}
