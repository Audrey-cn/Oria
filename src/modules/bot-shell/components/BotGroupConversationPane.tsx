import { useBotDrawerFocus } from '../hooks/useBotDrawerFocus';
import { useBotTimelineViewport } from '../hooks/useBotTimelineViewport';
import { BotHistoryLoading } from './BotHistoryLoading';
import {
  ProposalDecisionPill,
  ProposalReceiptTurn,
  useDisplayedProposalReceipts,
} from '../../../shared/ui/ProposalDecisionPill';
import { userProposalDecision } from '../../../shared/utils/userMessageDisplayText';
import { DEFAULT_BOT_DRAWER_TAB } from '../model/botPanelState';
import { formatBotUserError } from '../model/botErrorFormatting';
import { CardErrorBoundary } from '@/shared/ui/CardErrorBoundary';
import { botTaskAttentionCount, useBotTasks } from '../hooks/useBotTasks';
import {
  Fragment,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  Mic,
  ArrowDown,
  ArrowUp,
  GitBranch,
  PanelLeft,
  PanelRight,
  Square,
  Users,
} from 'lucide-react';
import type { BotGroupsController } from '../hooks/useBotGroups';
import type { BotTasksController } from '../hooks/useBotTasks';
import type {
  BotGroupEvent,
  BotGroupMember,
  BotGroupPendingAction,
  BotGroupTask,
} from '../model/groupTypes';
import type { BotCardView, BotInfoTab, BotLanguage } from '../model/types';
import { botStrings } from '../model/strings';
import { groupStrings } from '../model/groupStrings';
import { groupMemberDisplayText, isGroupSupervisorDispatch } from '../model/groupConvergence';
import { resolveBotAppearance } from '../model/botAppearance';
import { BotGatewayStatusContext, BotOrb, BotOrbAppearanceContext } from './BotOrb';
import { botGroupActiveTool, botGroupMotionState, botStreamMotionState } from '../model/botMotion';
import { BotLiveStatusStrip } from './BotLiveStatusStrip';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import { BotStageCanvas, useStageComposerRef, botStageComposerPlaceholder } from './BotStageCanvas';
import { BotStageCanvasContext, type BotStageCanvasTarget } from './BotStageCanvasContext';
import { ProposalPreviewContext, type OpenProposalPreview } from '../../../shared/ui/ProposalCard';
import { BotMarkdown } from './BotMarkdown';
import { BotArtifactCards, collectBotArtifacts } from './BotArtifactCards';
import { ApprovalCard, type ApprovalStatus } from '../../../shared/ui/ApprovalCard';
import {
  assistantMessageDisplayText,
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
import { BotGroupInfoDrawer } from './BotGroupInfoDrawer';
import { BotGroupAvatar } from './BotGroupSection';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import {
  BotDateSeparator,
  botCalendarDay,
  botMessageTime,
  botTimestampGrouped,
  useBotComposerDraft,
} from './BotConversationPane';
import { BotTurnFooter } from './BotMessageParts';
import { GatewayStatusDot } from '../../../widgets/codex-shell';
import { BotEmptyPaneHeader } from './BotEmptyPaneHeader';
import { appendBotVoiceTranscript, useBotVoiceChat } from '../hooks/useBotVoiceChat';

export interface BotGroupConversationPaneProps {
  language: BotLanguage;
  controller: BotGroupsController;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  background?: ReactNode;
  cards?: readonly BotCardView[];
  tasksController?: BotTasksController;
  drawerTab?: BotInfoTab | null;
  onDrawerTabChange?: (tab: BotInfoTab | null) => void;
  onShareMaterial?: (source: import('./BotMaterialHandoff').BotMaterialSource) => void;
}

function memberSlug(member?: BotGroupMember, recordedProfile?: string | null) {
  const profile = recordedProfile || member?.profile;
  return !profile || profile === 'default' ? null : profile;
}
const memberName = (member?: BotGroupMember) =>
  member?.display_name || member?.handle || member?.member_id || '';
const memberHandle = (member?: BotGroupMember) =>
  `@${String(member?.handle || member?.member_id || '').replace(/^@/, '')}`;
const textValue = (value: unknown) => (typeof value === 'string' ? value : '');

function GroupMemberPortrait({
  member,
  memberId,
  recordedProfile,
  language,
  size,
}: {
  member?: BotGroupMember;
  memberId: string;
  recordedProfile?: string | null;
  language: BotLanguage;
  size: 'mini' | 'message';
}) {
  // Older events may retain only a room-scoped member ID. It determines a
  // stable object without reading another profile's saved photo by that ID.
  const fallback =
    !member && !recordedProfile && memberId ? resolveBotAppearance(memberId, undefined) : null;
  return (
    <BotOrbAppearanceContext.Provider value={fallback}>
      <BotOrb slug={memberSlug(member, recordedProfile)} size={size} language={language} />
    </BotOrbAppearanceContext.Provider>
  );
}

function HandoffBot({
  member,
  memberId,
  label,
  language,
}: {
  member?: BotGroupMember;
  memberId: string;
  label: string;
  language: BotLanguage;
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, verticalAlign: 'middle' }}>
      <span
        aria-hidden="true"
        data-bot-group-handoff-avatar
        style={{
          display: 'inline-flex',
          width: 16,
          height: 16,
          flexShrink: 0,
          borderRadius: '50%',
          overflow: 'hidden',
        }}
      >
        <span style={{ display: 'inline-flex', zoom: 0.8 }}>
          <GroupMemberPortrait
            member={member}
            memberId={memberId}
            size="mini"
            language={language}
          />
        </span>
      </span>
      {label}
    </span>
  );
}

function eventTimestamp(event: BotGroupEvent) {
  const milliseconds = event.created_at < 1e12 ? event.created_at * 1000 : event.created_at;
  return Number.isFinite(milliseconds) && Number.isFinite(new Date(milliseconds).getTime())
    ? new Date(milliseconds).toISOString()
    : undefined;
}
function taskFence(action: BotGroupPendingAction, roomId: string): BotGroupTask | null {
  if (
    !textValue(action.task_id).trim() ||
    !textValue(action.member_id).trim() ||
    typeof action.execution_generation !== 'number' ||
    !Number.isSafeInteger(action.execution_generation) ||
    action.execution_generation < 1 ||
    (action.room_id !== undefined && action.room_id !== roomId)
  )
    return null;
  return {
    room_id: roomId,
    member_id: String(action.member_id),
    task_id: String(action.task_id),
    execution_generation: action.execution_generation,
  };
}
function actionKey(action: BotGroupPendingAction) {
  return JSON.stringify([
    action.kind,
    action.member_id,
    action.task_id,
    action.execution_generation,
    action.request_id,
  ]);
}

function GroupEvent({
  event,
  members,
  language,
  controller,
  showTime = true,
  onShareMaterial,
  onOpenContextMenu,
}: {
  controller: BotGroupsController;
  event: BotGroupEvent;
  members: BotGroupMember[];
  language: BotLanguage;
  showTime?: boolean;
  onShareMaterial?: (source: import('./BotMaterialHandoff').BotMaterialSource) => void;
  onOpenContextMenu?: (menu: BotMessageContextMenuState) => void;
}) {
  const activeRoom = useRef(controller.activeGroupId);
  activeRoom.current = controller.activeGroupId;
  useEffect(
    () => () => {
      activeRoom.current = null;
    },
    []
  );
  const t = groupStrings(language);
  const b = botStrings(language);
  const timestamp = eventTimestamp(event);
  const time = showTime ? botMessageTime(timestamp) : '';
  if (event.kind === 'room.assignment') {
    const lead = members.find((member) => member.member_id === event.payload.lead_member_id);
    const leadId = textValue(event.payload.lead_member_id);
    const ids = Array.isArray(event.payload.member_ids)
      ? event.payload.member_ids.filter((id): id is string => typeof id === 'string' && !!id)
      : [];
    if (!ids.length) return null;
    return (
      <div className="bot-group-assignment" data-bot-group-assignment>
        <GitBranch size={13} aria-hidden="true" />
        <span>
          <HandoffBot
            member={lead}
            memberId={leadId}
            label={lead ? memberHandle(lead) : leadId ? `@${leadId}` : t.chief}
            language={language}
          />{' '}
          <span>{t.assigned}</span>{' '}
          {ids.map((id, index) => {
            const member = members.find((entry) => entry.member_id === id);
            return (
              <Fragment key={id}>
                {index > 0 && ', '}
                <HandoffBot
                  member={member}
                  memberId={id}
                  label={member ? memberHandle(member) : `@${id}`}
                  language={language}
                />
              </Fragment>
            );
          })}
        </span>
        {time && <time dateTime={timestamp}>{time}</time>}
      </div>
    );
  }
  if (event.kind !== 'message.user' && event.kind !== 'message.member') {
    if (
      !/tool[.:_-](?:complete|result)|artifact|output/i.test(event.kind) ||
      event.payload.is_error
    )
      return null;
    const paths = collectBotArtifacts('', event.payload, textValue(event.payload.cwd));
    return paths.length ? (
      <CardErrorBoundary language={language}>
        <BotArtifactCards
          paths={paths}
          language={language}
          sessionId={textValue(event.payload.session_id) || undefined}
        />
      </CardErrorBoundary>
    ) : null;
  }
  const user = event.kind === 'message.user';
  const text = user
    ? textValue(event.payload.text)
    : assistantMessageDisplayText(groupMemberDisplayText(textValue(event.payload.text)));
  const member = members.find(
    (entry) => entry.member_id === (event.payload.member_id || event.actor.id)
  );
  const name = memberName(member) || event.actor.display_name || event.actor.id;
  const forwarded = user ? parseMaterialHandoffMessage(text, language) : null;
  const copyValue = user ? userMessageDisplayText(text, '', language) : text;
  const handleContextMenu = (eventObj: ReactMouseEvent<HTMLElement>) => {
    if (!onOpenContextMenu || !shouldOpenMessageContextMenu(eventObj.target)) return;
    const selectedText = captureBubbleSelection(eventObj.currentTarget);
    const canForward = Boolean(!user && onShareMaterial && text.trim());
    if (!selectedText && !copyValue && !canForward) return;
    const selectedExcerpt =
      selectedText && selectedText.length <= 4000 && text.includes(selectedText)
        ? selectedText
        : undefined;
    eventObj.preventDefault();
    onOpenContextMenu({
      x: eventObj.clientX,
      y: eventObj.clientY,
      copyValue,
      selectedText,
      hasForwardSelection: !!selectedExcerpt,
      onForward: canForward
        ? () =>
            onShareMaterial?.({
              kind: 'group',
              conversationId: event.room_id,
              entityId: event.room_id,
              title: controller.activeGroup?.name ?? name,
              messageId: event.event_id,
              originalText: text,
              selectedExcerpt,
            })
        : undefined,
    });
  };
  const article = (
    <article
      className={`bot-message bot-message--${user ? 'user' : 'assistant'}${user ? '' : ' bot-group-member-message'}`}
      aria-label={user ? b.message : name}
      data-bot-forwarded={forwarded ? 'true' : undefined}
      onContextMenu={handleContextMenu}
    >
      {!user && (
        <span className="bot-group-message-orb" aria-hidden="true">
          <GroupMemberPortrait
            member={member}
            memberId={textValue(event.payload.member_id) || event.actor.id}
            recordedProfile={event.actor.profile}
            size="message"
            language={language}
          />
        </span>
      )}
      <div className={user ? undefined : 'bot-group-message-content'}>
        {!user && (
          <span className="bot-message-label">
            <span>{name}</span>
            {member?.handle && <span className="bot-group-handle"> {memberHandle(member)}</span>}
            {time && (
              <>
                {' '}
                ·{' '}
                <time className="bot-message-time" dateTime={timestamp}>
                  {time}
                </time>
              </>
            )}
          </span>
        )}
        {user ? (
          forwarded ? (
            <BotForwardedMessage handoff={forwarded} language={language} />
          ) : (
            <p className="bot-message-text">
              {userMessageDisplayText(
                text,
                language === 'zh' ? '（无内容）' : '(no content)',
                language
              )}
            </p>
          )
        ) : (
          <>
            <BotMarkdown
              text={text}
              conversationId={`bot-group:${event.room_id}`}
              language={language}
              sessionId={
                textValue(event.payload.session_id) || textValue(member?.session_id) || undefined
              }
              workspace={textValue(event.payload.cwd) || textValue(member?.cwd)}
              allowProposals
              disabled={
                controller.busy ||
                controller.sending ||
                controller.loading ||
                !!controller.state?.driver_status?.working
              }
              onSubmitDecision={async (text) => {
                if (activeRoom.current !== event.room_id) throw new Error(t.sendFailed);
                if (!(await controller.sendMessage(text))) throw new Error(t.sendFailed);
              }}
            />
            <CardErrorBoundary language={language}>
              <BotArtifactCards
                text={text}
                outputs={event.payload}
                language={language}
                sessionId={
                  textValue(event.payload.session_id) || textValue(member?.session_id) || undefined
                }
                workspace={textValue(event.payload.cwd) || textValue(member?.cwd)}
              />
            </CardErrorBoundary>
          </>
        )}
        {user && time && (
          <time className="bot-message-time" dateTime={timestamp}>
            {time}
          </time>
        )}
      </div>
    </article>
  );
  if (user) return article;
  return (
    <div className="bot-turn bot-turn--assistant bot-group-turn">
      {article}
      {!!text.trim() && (
        <BotTurnFooter
          groupTail
          language={language}
          text={text}
          onForward={
            onShareMaterial
              ? () =>
                  onShareMaterial({
                    kind: 'group',
                    conversationId: event.room_id,
                    entityId: event.room_id,
                    title: controller.activeGroup?.name ?? name,
                    messageId: event.event_id,
                    originalText: text,
                    selectedExcerpt: selectedSnippetIn(text),
                  })
              : undefined
          }
        />
      )}
    </div>
  );
}

function PendingAction({
  action,
  roomId,
  controller: c,
  language,
  disabled,
  onAction,
  approvalStatus,
  onApprovalResolved,
}: {
  approvalStatus?: ApprovalStatus;
  onApprovalResolved: (key: string, status: ApprovalStatus) => void;
  action: BotGroupPendingAction;
  roomId: string;
  controller: BotGroupsController;
  language: BotLanguage;
  disabled: boolean;
  onAction: (key: string, operation: () => Promise<boolean>) => Promise<void>;
}) {
  const t = groupStrings(language);
  const task = taskFence(action, roomId);
  const approval =
    action.approval && typeof action.approval === 'object' && !Array.isArray(action.approval)
      ? action.approval
      : {};
  const requestId = textValue(action.request_id);
  const offeredChoices = Array.isArray(approval.choices) ? approval.choices : ['once', 'deny'];
  const validApproval = action.kind === 'approval' && task && requestId.trim();
  const validTask = task && (action.kind === 'retry' || action.kind === 'discard');
  if (!['approval', 'retry', 'discard', 'deferred', 'indeterminate'].includes(String(action.kind)))
    return null;
  const member = c.activeGroup?.members.find((item) => item.member_id === action.member_id);
  const detail =
    textValue(approval.prompt) ||
    textValue(approval.description) ||
    textValue(approval.command) ||
    textValue(approval.tool) ||
    textValue(action.reason);
  const key = actionKey(action);
  if (action.kind === 'approval')
    return (
      <ApprovalCard
        language={language}
        title={`${t.pendingApproval}${memberName(member) ? ` · ${memberName(member)}` : ''}`}
        command={textValue(approval.command) || detail}
        reason={
          validApproval
            ? textValue(approval.description) || textValue(action.reason)
            : t.incompleteAction
        }
        busy={disabled}
        status={approvalStatus ?? 'pending'}
        decisions={
          validApproval
            ? (['once', 'deny'] as const).filter((choice) => offeredChoices.includes(choice))
            : []
        }
        onDecision={
          validApproval
            ? (choice) => {
                if (choice !== 'once' && choice !== 'deny') return;
                void onAction(key, async () => {
                  const accepted = await c.approveTask({ ...task, request_id: requestId }, choice);
                  if (accepted)
                    onApprovalResolved(key, choice === 'once' ? 'approved_once' : 'denied');
                  return accepted;
                });
              }
            : undefined
        }
      />
    );
  return (
    <section
      className="bot-info-card bot-group-pending"
      aria-label={action.kind === 'approval' ? t.pendingApproval : t.pendingTask}
    >
      <div className="bot-info-card-title">
        <strong>{action.kind === 'approval' ? t.pendingApproval : t.pendingTask}</strong>
        <span>{memberName(member) || textValue(action.member_id)}</span>
      </div>
      {detail && <p className="bot-group-action-detail">{detail}</p>}
      {!validApproval && !validTask && <p className="bot-info-detail">{t.incompleteAction}</p>}
      <div className="bot-group-form-actions">
        {validTask && action.kind === 'retry' && (
          <button
            type="button"
            disabled={disabled}
            className="bot-group-button"
            onClick={() => {
              void onAction(key, () => c.retryTask(task));
            }}
          >
            {t.retry}
          </button>
        )}
        {validTask && action.kind === 'discard' && (
          <button
            type="button"
            disabled={disabled}
            className="bot-group-button bot-group-button--danger"
            onClick={() => {
              void onAction(key, () => c.discardTask(task));
            }}
          >
            {t.discard}
          </button>
        )}
      </div>
    </section>
  );
}

export function BotGroupConversationPane({
  language,
  controller: c,
  sidebarCollapsed = false,
  onExpandSidebar,
  background,
  cards,
  tasksController,
  drawerTab,
  onDrawerTabChange,
  onShareMaterial,
}: BotGroupConversationPaneProps) {
  const t = groupStrings(language);
  const b = botStrings(language);
  const ownTasks = useBotTasks(language, !tasksController);
  const taskLedger = tasksController ?? ownTasks;
  const [draft, setDraft] = useBotComposerDraft(JSON.stringify(['group', c.activeGroupId]));
  const [caret, setCaret] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [contextMenu, setContextMenu] = useState<BotMessageContextMenuState | null>(null);
  const [localDrawerTab, setLocalDrawerTab] = useState<'settings' | 'tasks' | null>(null);
  const activeDrawer = drawerTab === undefined ? localDrawerTab : drawerTab;
  const setDrawer = (tab: 'settings' | 'tasks' | null) => {
    if (onDrawerTabChange) onDrawerTabChange(tab);
    else setLocalDrawerTab(tab);
  };
  const effectiveTab: 'tasks' | 'settings' | null =
    activeDrawer === null
      ? null
      : activeDrawer === 'settings' || activeDrawer === 'memory' || activeDrawer === 'archives'
        ? 'settings'
        : 'tasks';
  const [lastDrawerTab, setLastDrawerTab] = useState(effectiveTab);
  if (effectiveTab && effectiveTab !== lastDrawerTab) setLastDrawerTab(effectiveTab);
  const parentVisible = useContext(BotSurfaceVisibleContext);
  const proposalReceipts = useDisplayedProposalReceipts();
  const [sendError, setSendError] = useState('');
  const [composerNotice, setComposerNotice] = useState('');
  const [seenApprovals, setSeenApprovals] = useState<
    Record<string, Record<string, BotGroupPendingAction>>
  >({});
  const [resolvedApprovals, setResolvedApprovals] = useState<Record<string, ApprovalStatus>>({});
  const [completedActions, setCompletedActions] = useState<Set<string>>(() => new Set());
  const [actionStatus, setActionStatus] = useState<{
    roomId: string;
    key: string;
    state: 'working' | 'done' | 'failed';
    error?: string;
  } | null>(null);
  const sendingRooms = useRef(new Set<string>());
  const actingRooms = useRef(new Set<string>());
  const composing = useRef(false);
  const alive = useRef(true);
  const roomRef = useRef(c.activeGroupId);
  roomRef.current = c.activeGroupId;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [stage, setStage] = useState<{
    target: BotStageCanvasTarget;
    roomId: string | null;
    key: number;
  } | null>(null);
  const stageSequence = useRef(0);
  const previewOrigin = useRef<HTMLElement | null>(null);
  const activeStage = stage?.roomId === c.activeGroupId ? stage : null;
  const drawerOpen = !!effectiveTab && !activeStage;
  const stageComposer = useStageComposerRef(!!activeStage);
  const [canvasTitle, setCanvasTitle] = useState('');
  useEffect(() => setStage(null), [c.activeGroupId]);
  function openStage(target: BotStageCanvasTarget) {
    previewOrigin.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setStage({ target, roomId: c.activeGroupId, key: ++stageSequence.current });
  }
  const openStageProposal: OpenProposalPreview = (proposal, selectedOptionId, controls) =>
    openStage({
      kind: 'proposal',
      proposal,
      selectedOptionId,
      controls,
      sessionId: controls?.sessionId,
    });
  useEffect(() => {
    if (activeStage) return;
    if (document.activeElement === document.body) previewOrigin.current?.focus();
    previewOrigin.current = null;
  }, [activeStage]);
  const [composerMultiline, setComposerMultiline] = useState(false);
  useLayoutEffect(() => {
    const input = textarea.current;
    if (!input) return;
    const measure = () => setComposerMultiline(input.clientHeight > 34);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    return () => observer.disconnect();
  }, [c.activeGroupId, c.activeGroup?.room_id]);
  const gatewayStatus = useContext(BotGatewayStatusContext);
  const pendingCaret = useRef<number | null>(null);
  const drawerFocus = useBotDrawerFocus(drawerOpen, composing, () => setDrawer(null));
  const mentionListId = useId();
  const group = c.activeGroup;
  const members = (group?.members ?? []).map((member) => {
    const card = cards?.find(
      (card) =>
        card.kind === 'direct' &&
        !card.sessionId &&
        (card.profile ?? 'default') === (member.profile ?? 'default')
    );
    return card ? { ...member, display_name: card.displayName } : member;
  });
  const groupTasks = taskLedger.tasks.filter((task) => task.groupId === group?.room_id);
  const taskCount = botTaskAttentionCount(groupTasks);
  const driver = c.state?.driver_status;
  const driverError = formatBotUserError(driver?.last_error, language);
  const offeredActions = driver?.pending_actions;
  const roomId = group?.room_id;
  const historyStatus = c.historyStatus ?? (c.loading ? 'loading' : 'ready');
  const waitingForHistory = historyStatus === 'loading' && !c.events.length;
  const pendingActions = offeredActions ?? [];
  useEffect(() => {
    if (!roomId || !offeredActions?.some((action) => action.kind === 'approval')) return;
    setSeenApprovals((previous) => {
      const next = { ...(previous[roomId] ?? {}) };
      for (const action of offeredActions)
        if (action.kind === 'approval') next[actionKey(action)] = action;
      return { ...previous, [roomId]: next };
    });
  }, [roomId, offeredActions]);
  const pendingActionKeys = new Set(pendingActions.map(actionKey));
  const visibleActions = [
    ...pendingActions,
    ...Object.values(seenApprovals[group?.room_id ?? ''] ?? {}).filter(
      (action) => !pendingActionKeys.has(actionKey(action))
    ),
  ];
  const working = !!driver?.working;
  const motionState = botGroupMotionState(c.state, c.error || sendError, c.sending);
  const busy = c.busy || (actionStatus?.roomId === roomId && actionStatus?.state === 'working');
  const draftDisabled = c.creating || !group || group.room_id !== c.activeGroupId;
  const composerDisabled = c.loading || draftDisabled;
  const voice = useBotVoiceChat({
    language,
    conversationId: JSON.stringify(['group', c.activeGroupId]),
    enabled: !draftDisabled && !working && !c.sending,
    disabledReason: draftDisabled
      ? b.loadingConversation
      : language === 'zh'
        ? '群聊正在回复，请稍后再开始听写。'
        : 'This group is replying. Wait before starting dictation.',
    onTranscript: async (text) => {
      setDraft((value) => appendBotVoiceTranscript(value, text));
      setMentionDismissed(true);
    },
  });
  useLayoutEffect(() => {
    setComposerNotice('');
    setSendError('');
    setActionStatus(null);
    pendingCaret.current = null;
    composing.current = false;
  }, [c.activeGroupId]);
  const match = !mentionDismissed ? /(?:^|\s)@([^\s@]*)$/.exec(draft.slice(0, caret)) : null;
  const mentionStart = match ? caret - match[1].length - 1 : -1;
  const choices = [
    { id: 'all', handle: 'all', name: t.all, member: undefined as BotGroupMember | undefined },
    ...members
      .filter((member) => !!member.handle)
      .map((member) => ({
        id: String(member.member_id || member.handle),
        handle: String(member.handle).replace(/^@/, ''),
        name: memberName(member),
        member,
      })),
  ].filter(
    (choice) =>
      !match ||
      `${choice.handle} ${choice.name} ${choice.member?.profile ?? ''}`
        .toLocaleLowerCase()
        .includes(match[1].toLocaleLowerCase())
  );
  const showMentions = !!match && choices.length > 0;
  const selectedMention = Math.min(mentionIndex, choices.length - 1);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { timeline, following, scrolledAway, showJumpToBottom, jumpToLatest } =
    useBotTimelineViewport(
      `group:${roomId}`,
      parentVisible && !activeStage,
      !!roomId && !waitingForHistory
    );
  useLayoutEffect(() => {
    const node = timeline.current;
    if (parentVisible && !activeStage && !waitingForHistory && following.current && node)
      node.scrollTop = node.scrollHeight;
  }, [roomId, c.events.length, parentVisible, activeStage, waitingForHistory, timeline, following]);
  useLayoutEffect(() => {
    const nextCaret = pendingCaret.current;
    if (nextCaret === null) return;
    pendingCaret.current = null;
    textarea.current?.focus();
    textarea.current?.setSelectionRange(nextCaret, nextCaret);
  }, [draft]);
  function closeInfo() {
    setDrawer(null);
    drawerFocus.restoreFocus();
  }
  function chooseMention(index: number) {
    const choice = choices[index];
    if (!choice || mentionStart < 0) return;
    const inserted = `@${choice.handle} `;
    const next = draft.slice(0, mentionStart) + inserted + draft.slice(caret);
    const nextCaret = mentionStart + inserted.length;
    pendingCaret.current = nextCaret;
    setDraft(next);
    setCaret(nextCaret);
    setMentionDismissed(true);
    setMentionIndex(0);
  }
  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const roomId = c.activeGroupId;
    if (
      !roomId ||
      composerDisabled ||
      working ||
      c.sending ||
      sendingRooms.current.has(roomId) ||
      !draft.trim()
    )
      return;
    const sent = draft;
    sendingRooms.current.add(roomId);
    voice.cancel();
    setSendError('');
    try {
      if (await c.sendMessage(sent.trim())) {
        // This setter owns the submitted room's cache even after its pane unmounts.
        setDraft((value) => (value === sent ? '' : value));
        if (alive.current && roomRef.current === roomId) {
          setMentionDismissed(true);
        }
      } else if (alive.current && roomRef.current === roomId) setSendError(t.sendFailed);
    } catch (error) {
      if (alive.current && roomRef.current === roomId)
        setSendError(formatBotUserError(error, language) || t.sendFailed);
    } finally {
      sendingRooms.current.delete(roomId);
    }
  }
  async function performAction(key: string, operation: () => Promise<boolean>) {
    const roomId = c.activeGroupId;
    if (!roomId || c.busy || actingRooms.current.has(roomId)) return;
    actingRooms.current.add(roomId);
    setActionStatus({ roomId, key, state: 'working' });
    try {
      const accepted = await operation();
      if (alive.current && roomRef.current === roomId) {
        if (accepted) setCompletedActions((value) => new Set(value).add(`${roomId}:${key}`));
        setActionStatus({ roomId, key, state: accepted ? 'done' : 'failed' });
      }
    } catch (error) {
      if (alive.current && roomRef.current === roomId)
        setActionStatus({
          roomId,
          key,
          state: 'failed',
          error: formatBotUserError(error, language),
        });
    } finally {
      actingRooms.current.delete(roomId);
    }
  }
  if (!group)
    return (
      <main
        className="bot-conversation bot-group-conversation"
        data-sidebar-collapsed={sidebarCollapsed}
      >
        {background}
        <BotEmptyPaneHeader
          language={language}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={onExpandSidebar}
        />
        <div className="bot-body bot-empty">
          <div className="bot-empty-inner">
            <Users size={32} aria-hidden="true" />
            <h2>{c.loading ? b.loading : t.selectGroup}</h2>
            <p>{c.error || t.conversationHint}</p>
          </div>
        </div>
      </main>
    );
  const activities = (driver?.member_activity ?? []).filter(
    (activity) =>
      ['queued', 'running', 'stopping'].includes(activity.status) &&
      !pendingActions.some((action) => action.member_id === activity.member_id) &&
      !(driver?.blocked && !pendingActions.some((action) => action.member_id)) &&
      members.some((member) => member.member_id === activity.member_id)
  );
  const toolActivity = botGroupActiveTool(c.state);
  const activeToolName = toolActivity?.tool?.trim();
  const speakerId =
    toolActivity?.member_id ?? (activities.length === 1 ? activities[0].member_id : undefined);
  const speaker = speakerId && members.find((member) => member.member_id === speakerId);
  const streamMotion = botStreamMotionState(motionState, activeToolName);
  const liveStatus = !pendingActions.length && !driver?.blocked && !driverError && !c.error && (
    <BotLiveStatusStrip
      icon={speaker ? undefined : <Users size={16} aria-hidden="true" />}
      profile={speaker ? memberSlug(speaker) : undefined}
      motionState={streamMotion}
      language={language}
      activeToolName={activeToolName}
    />
  );
  let receiptTurn = 'initial';
  let lastEventDay = '';
  let previousMessage: { timestamp?: string; sender: string } | undefined;
  const conversation = (
    <main
      className="bot-conversation bot-group-conversation bot-stage"
      data-stage-open={!!activeStage}
      data-sidebar-collapsed={sidebarCollapsed}
      data-drawer-open={drawerOpen}
      onKeyDown={drawerFocus.onKeyDown}
    >
      {background}
      <header className="bot-header" hidden={!!activeStage}>
        <div
          className="bot-header-expand"
          data-visible={sidebarCollapsed && !!onExpandSidebar}
          aria-hidden={!sidebarCollapsed || !onExpandSidebar}
        >
          {sidebarCollapsed && onExpandSidebar && (
            <button
              type="button"
              data-bot-sidebar-toggle
              aria-label={b.expandSidebar}
              title={b.expandSidebar}
              aria-expanded={false}
              onClick={onExpandSidebar}
              className="bot-icon-button no-drag"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="bot-header-center">
          <button
            ref={drawerFocus.fallback}
            type="button"
            className="bot-header-identity"
            aria-label={language === 'zh' ? '群组动态' : 'Group activity'}
            aria-expanded={drawerOpen}
            disabled={!!activeStage}
            onClick={(event) => {
              drawerFocus.opener.current = event.currentTarget;
              setDrawer(drawerOpen ? null : DEFAULT_BOT_DRAWER_TAB);
            }}
          >
            <BotGroupAvatar
              room={group}
              variant="header"
              motionState={motionState}
              language={language}
            />
            <span className="bot-header-copy">
              <span className="bot-header-title" role="heading" aria-level={2}>
                {group.name}
              </span>
            </span>
          </button>
        </div>
        <div className="bot-header-actions">
          {gatewayStatus !== 'ready' && <GatewayStatusDot language={language} />}
          <button
            type="button"
            data-bot-drawer-toggle
            aria-label={language === 'zh' ? '群组面板' : 'Group panel'}
            title={language === 'zh' ? '群组面板' : 'Group panel'}
            aria-expanded={drawerOpen}
            disabled={!!activeStage}
            onClick={(event) => {
              drawerFocus.opener.current = event.currentTarget;
              setDrawer(drawerOpen ? null : DEFAULT_BOT_DRAWER_TAB);
            }}
            className="bot-icon-button bot-task-inbox-toggle"
          >
            <PanelRight size={16} aria-hidden="true" />
            {taskCount > 0 && (
              <span className="bot-task-entry-badge" data-bot-task-badge aria-hidden="true">
                {taskCount}
              </span>
            )}
          </button>
        </div>
      </header>
      <div className="bot-body">
        <div className="bot-chat-column">
          {activeStage && (
            <div className="bot-stage-backdrop">
              <BotStageCanvas
                key={activeStage.key}
                target={activeStage.target}
                language={language}
                liveReloadToken={c.events.length}
                onClose={() => setStage(null)}
                onTitleChange={setCanvasTitle}
                protectComposerEscape={(event) =>
                  event.target === textarea.current && composing.current
                }
                onSendFeedback={async (feedback) => {
                  if (!(await c.sendMessage(feedback))) throw new Error(t.sendFailed);
                }}
              />
            </div>
          )}
          <div
            key={roomId}
            ref={timeline}
            role="log"
            aria-label={group.name}
            aria-live="polite"
            aria-busy={waitingForHistory}
            className="bot-timeline scrollbar-auto-hide"
            hidden={!!activeStage}
            data-following={!scrolledAway}
            tabIndex={0}
          >
            <div className="bot-messages">
              {waitingForHistory && <BotHistoryLoading label={b.loadingConversation} />}
              {historyStatus === 'ready' &&
                c.events.filter(
                  (event) => event.kind === 'message.user' || event.kind === 'message.member'
                ).length === 0 && (
                  <div className="bot-empty py-16">
                    <div className="bot-empty-inner">
                      <Users size={30} aria-hidden="true" />
                      <h3>{t.newConversation}</h3>
                      <p>
                        {c.goalController?.goal
                          ? t.conversationHint
                          : language === 'zh'
                            ? '可以直接在这里聊聊，希望大家一起完成什么。'
                            : 'Tell the group what you’d like to accomplish together.'}
                      </p>
                    </div>
                  </div>
                )}
              {c.events.map((event) => {
                if (isGroupSupervisorDispatch(event)) return null;
                const assistantTurn = receiptTurn;
                if (event.kind === 'message.user') {
                  receiptTurn = event.event_id;
                  const decision = userProposalDecision(textValue(event.payload.text));
                  if (decision)
                    return proposalReceipts.includes(assistantTurn, decision) ? null : (
                      <ProposalDecisionPill
                        key={event.event_id}
                        decision={decision}
                        language={language}
                      />
                    );
                }
                const message = event.kind === 'message.user' || event.kind === 'message.member';
                const assignment =
                  event.kind === 'room.assignment' &&
                  Array.isArray(event.payload.member_ids) &&
                  event.payload.member_ids.length > 0;
                const timestamp = eventTimestamp(event);
                const day = message || assignment ? botCalendarDay(timestamp) : '';
                const newDay = !!day && day !== lastEventDay;
                if (day) lastEventDay = day;
                const prevMs = previousMessage?.timestamp
                  ? Date.parse(previousMessage.timestamp)
                  : Number.NaN;
                const currMs = timestamp ? Date.parse(timestamp) : Number.NaN;
                const timeGap =
                  message &&
                  !newDay &&
                  Number.isFinite(prevMs) &&
                  Number.isFinite(currMs) &&
                  currMs - prevMs >= 5 * 60 * 1000;
                const sender = `${event.kind}:${textValue(event.payload.member_id) || event.actor.id}`;
                const grouped =
                  message &&
                  botTimestampGrouped(
                    timestamp,
                    previousMessage?.timestamp,
                    sender === previousMessage?.sender
                  );
                if (message) previousMessage = { timestamp, sender };
                else if (assignment) previousMessage = undefined;
                return (
                  <Fragment key={event.event_id}>
                    {newDay && <BotDateSeparator timestamp={timestamp} language={language} />}
                    {timeGap && (
                      <div className="bot-time-gap" data-bot-time-gap>
                        <time dateTime={timestamp}>{botMessageTime(timestamp)}</time>
                      </div>
                    )}
                    <ProposalReceiptTurn.Provider value={proposalReceipts.scope(assistantTurn)}>
                      <GroupEvent
                        key={event.event_id}
                        event={event}
                        members={members}
                        controller={c}
                        language={language}
                        showTime={!grouped}
                        onShareMaterial={onShareMaterial}
                        onOpenContextMenu={setContextMenu}
                      />
                    </ProposalReceiptTurn.Provider>
                  </Fragment>
                );
              })}
              {activities.map((activity) => {
                const member = members.find((entry) => entry.member_id === activity.member_id);
                return (
                  <div
                    role="status"
                    data-bot-group-activity={activity.status}
                    className="bot-thinking-status bot-group-activity"
                    key={`${activity.member_id}:${activity.thread_id || ''}`}
                  >
                    {!member ? (
                      <Users size={14} aria-hidden="true" />
                    ) : activity.status === 'running' ? (
                      <OriaThinkingMascot
                        profile={memberSlug(member)}
                        state={activity.tool ? 'tool' : 'thinking'}
                        size={14}
                      />
                    ) : (
                      <span aria-hidden="true">
                        <BotOrb
                          slug={memberSlug(member)}
                          size="mini"
                          motionState={motionState}
                          language={language}
                        />
                      </span>
                    )}
                    <span>{memberName(member) || activity.member_id}</span>
                    <span className="bot-group-activity-detail">
                      {activity.tool ||
                        (activity.status === 'queued'
                          ? t.queued
                          : activity.status === 'stopping'
                            ? t.stopping
                            : t.running)}
                    </span>
                  </div>
                );
              })}
              {!activeStage && !activities.length && liveStatus}
              {driver?.blocked && !pendingActions.length && (
                <p role="status" className="bot-group-status">
                  {t.blocked}
                </p>
              )}
              {visibleActions.map((action) => (
                <PendingAction
                  key={`${group.room_id}:${actionKey(action)}`}
                  action={action}
                  roomId={group.room_id}
                  controller={c}
                  language={language}
                  disabled={busy || completedActions.has(`${group.room_id}:${actionKey(action)}`)}
                  onAction={performAction}
                  approvalStatus={
                    resolvedApprovals[`${group.room_id}:${actionKey(action)}`] ??
                    (!pendingActionKeys.has(actionKey(action)) ? 'resolved' : undefined)
                  }
                  onApprovalResolved={(key, status) => {
                    if (alive.current && roomRef.current === group.room_id)
                      setResolvedApprovals((value) => ({
                        ...value,
                        [`${group.room_id}:${key}`]: status,
                      }));
                  }}
                />
              ))}
              {actionStatus?.roomId === group.room_id && (
                <p
                  role={actionStatus.state === 'failed' ? 'alert' : 'status'}
                  className={actionStatus.state === 'failed' ? 'bot-error' : 'bot-group-status'}
                >
                  {actionStatus.state === 'working'
                    ? t.actionInProgress
                    : actionStatus.state === 'done'
                      ? t.actionComplete
                      : actionStatus.error || t.actionFailed}
                </p>
              )}
              {sendError && !c.error && (
                <p role="alert" className="bot-error">
                  {sendError}
                </p>
              )}
              {c.error && (
                <p role="alert" className="bot-error">
                  {c.error}
                </p>
              )}
              {driverError && driverError !== c.error && (
                <p role="alert" className="bot-error">
                  {driverError}
                </p>
              )}
            </div>
          </div>
          <form
            ref={stageComposer}
            className="bot-composer-area bot-group-composer-area"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            {(showJumpToBottom || (working && scrolledAway)) && !activeStage && (
              <button
                type="button"
                className="bot-jump-to-bottom bot-jump-bottom"
                aria-label={language === 'zh' ? '回到底部' : 'Jump to bottom'}
                onClick={() => {
                  jumpToLatest();
                  textarea.current?.focus({ preventScroll: true });
                }}
              >
                <ArrowDown size={16} aria-hidden="true" />
              </button>
            )}
            {activeStage && liveStatus}
            {(voice.listening || voice.finishing) && (
              <div className="bot-voice-preview" role="status" aria-live="polite">
                <span>{voice.finishing ? b.voiceFinishing : b.voiceListening}</span>
                {voice.preview && <span className="bot-voice-preview-text">{voice.preview}</span>}
              </div>
            )}
            {voice.error && (
              <p role="alert" className="bot-error bot-voice-error">
                {voice.error}
              </p>
            )}
            {composerNotice && (
              <p role="status" className="bot-composer-notice">
                {composerNotice}
              </p>
            )}
            {showMentions && (
              <div
                className="bot-group-mentions"
                id={mentionListId}
                role="listbox"
                aria-label={t.mentionMembers}
              >
                {choices.map((choice, index) => (
                  <button
                    type="button"
                    role="option"
                    id={`${mentionListId}-${index}`}
                    aria-selected={index === selectedMention}
                    tabIndex={-1}
                    className="bot-group-mention"
                    key={choice.id}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => chooseMention(index)}
                  >
                    {choice.member ? (
                      <span aria-hidden="true">
                        <BotOrb slug={memberSlug(choice.member)} size="mini" language={language} />
                      </span>
                    ) : (
                      <Users size={20} aria-hidden="true" />
                    )}
                    <span>
                      {choice.name}
                      <span className="bot-group-handle"> @{choice.handle}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div
              className="bot-composer"
              data-multiline={draft.includes('\n') || composerMultiline}
            >
              <textarea
                ref={textarea}
                aria-label={b.message}
                aria-autocomplete="list"
                aria-controls={showMentions ? mentionListId : undefined}
                aria-haspopup="listbox"
                aria-activedescendant={
                  showMentions ? `${mentionListId}-${selectedMention}` : undefined
                }
                placeholder={
                  activeStage
                    ? botStageComposerPlaceholder(canvasTitle, language)
                    : `${b.message} ${group.name}…`
                }
                rows={1}
                value={draft}
                disabled={draftDisabled}
                onChange={(event) => {
                  voice.cancel();
                  setComposerNotice('');
                  setDraft(event.target.value);
                  setCaret(event.target.selectionStart);
                  setMentionIndex(0);
                  setMentionDismissed(false);
                }}
                onSelect={(event) => {
                  setCaret(event.currentTarget.selectionStart);
                }}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={() => {
                  composing.current = false;
                }}
                onKeyDown={(event) => {
                  if (
                    event.nativeEvent.isComposing ||
                    composing.current ||
                    event.nativeEvent.keyCode === 229
                  )
                    return;
                  if (
                    showMentions &&
                    ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key) &&
                    !event.shiftKey
                  ) {
                    event.preventDefault();
                    if (event.key === 'Escape') setMentionDismissed(true);
                    else if (event.key === 'ArrowDown')
                      setMentionIndex((selectedMention + 1) % choices.length);
                    else if (event.key === 'ArrowUp')
                      setMentionIndex((selectedMention + choices.length - 1) % choices.length);
                    else chooseMention(selectedMention);
                  } else if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
              <button
                type="button"
                data-bot-voice-toggle
                data-listening={voice.listening}
                aria-label={
                  voice.finishing
                    ? b.voiceFinishing
                    : voice.listening
                      ? b.dictationStop
                      : b.dictationStart
                }
                title={
                  voice.finishing
                    ? b.voiceFinishing
                    : voice.listening
                      ? b.dictationStop
                      : b.dictationStart
                }
                aria-pressed={voice.listening}
                className="bot-composer-action bot-composer-mic"
                onClick={() => {
                  void voice.toggle();
                }}
              >
                <Mic size={16} aria-hidden="true" />
              </button>
              {working ? (
                <button
                  type="button"
                  aria-label={b.stop}
                  title={b.stop}
                  className="bot-send bot-send--stop"
                  disabled={busy}
                  onClick={() => {
                    void performAction('stop', c.stopRoom);
                  }}
                >
                  <Square size={13} aria-hidden="true" />
                </button>
              ) : draft.trim() ? (
                <button
                  type="submit"
                  aria-label={b.send}
                  title={b.send}
                  className="bot-send"
                  disabled={!draft.trim() || composerDisabled || c.sending}
                >
                  <ArrowUp size={17} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label={b.send}
                  title={b.send}
                  className="bot-send"
                  disabled
                >
                  <ArrowUp size={17} aria-hidden="true" />
                </button>
              )}
            </div>
          </form>
        </div>
        {lastDrawerTab && (
          <BotSurfaceVisibleContext.Provider value={parentVisible && drawerOpen}>
            <BotGroupInfoDrawer
              language={language}
              controller={c}
              cards={cards}
              tab={effectiveTab ?? lastDrawerTab}
              onTabChange={setDrawer}
              tasksController={tasksController}
              groupTasks={groupTasks}
              hidden={!drawerOpen}
              onClose={closeInfo}
            />
          </BotSurfaceVisibleContext.Provider>
        )}
      </div>
      <BotMessageContextMenu
        menu={contextMenu}
        language={language}
        onClose={() => setContextMenu(null)}
      />
    </main>
  );
  return (
    <BotStageCanvasContext.Provider value={openStage}>
      <ProposalPreviewContext.Provider value={openStageProposal}>
        {conversation}
      </ProposalPreviewContext.Provider>
    </BotStageCanvasContext.Provider>
  );
}
