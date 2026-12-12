import {
  Check,
  CircleCheck,
  CircleX,
  Clock,
  GitBranch,
  MoreHorizontal,
  Pin,
  ShieldAlert,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { ChannelOriginBadge } from '../../../shared/ui/ChannelOriginBadge';
import type { ChatSession } from '../../../entities/session';
import type { AppSettings } from '../../../types';
import type { SidebarSubagentSummary, TaskStatus, ThreadStatus } from '../model/sidebar-types';
import { sidebarRail } from './sidebarRail';
import { formatThreadUpdatedAt } from './shell.utils';
import { useSessionPullRequest } from '../hooks/useSessionPullRequest';
import { SidebarPrTag } from './SidebarPrTag';
import './thread-row-animations.css';

interface ThreadRowProps {
  session: ChatSession & { originChannel?: DaemonOriginChannel; unreadCount?: number };
  currentSessionId: string;
  nested?: boolean;
  depth?: 0 | 1;
  taskStatus?: TaskStatus;
  status?: ThreadStatus;
  automationName?: string;
  /** Kept for caller compatibility; subagent details live in the session radar. */
  subagentSummary?: SidebarSubagentSummary;
  profileLabel?: string;
  sourceLabel?: string;
  queuedTurnCount?: number;
  queuePaused?: boolean;
  language?: AppSettings['language'];
  actionsLabel?: string;
  selectionLabel?: string;
  isManaging?: boolean;
  isSelected?: boolean;
  draggable?: boolean;
  isUnread?: boolean;
  onSelect: (id: string) => void;
  onToggleSelection?: (id: string) => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
  onDragStart?: (event: React.DragEvent<HTMLDivElement>, session: ChatSession) => void;
  onDragEnd?: () => void;
}

type ThreadRowRightState =
  | 'attention-approval'
  | 'attention-input'
  | 'running'
  | 'background'
  | 'queued'
  | 'failed'
  | 'completed'
  | 'unread'
  | 'idle';

function resolveRightState(
  taskStatus: TaskStatus,
  subagentSummary: SidebarSubagentSummary | undefined,
  isUnread: boolean
): ThreadRowRightState {
  if (taskStatus === 'needs-approval') return 'attention-approval';
  if (taskStatus === 'needs-input') return 'attention-input';
  if (subagentSummary && subagentSummary.running > 0) return 'background';
  if (taskStatus === 'running') return 'running';
  if (taskStatus === 'queued') return 'queued';
  if (taskStatus === 'failed') return 'failed';
  if (taskStatus === 'completed') return 'completed';
  if (isUnread) return 'unread';
  return 'idle';
}

interface TaskStatusPresentation {
  label: string;
  accessibleLabel: string;
  Icon: LucideIcon;
  className: string;
  animated?: boolean;
}

const taskStatusCopy: Record<'en' | 'zh', Record<TaskStatus, string>> = {
  en: {
    idle: 'Idle',
    queued: 'Queued',
    running: 'Running',
    'needs-input': 'Needs input',
    'needs-approval': 'Needs approval',
    failed: 'Failed',
    completed: 'Completed',
  },
  zh: {
    idle: '空闲',
    queued: '排队中',
    running: '进行中',
    'needs-input': '需要输入',
    'needs-approval': '需要批准',
    failed: '失败',
    completed: '已完成',
  },
};

const taskStatusVisuals: Record<
  TaskStatus,
  Pick<TaskStatusPresentation, 'Icon' | 'className' | 'animated'>
> = {
  idle: { Icon: Clock, className: 'text-text-500' },
  queued: { Icon: Clock, className: 'text-text-400' },
  running: { Icon: GitBranch, className: 'text-accent', animated: true },
  'needs-input': { Icon: ShieldAlert, className: 'text-warning' },
  'needs-approval': { Icon: ShieldAlert, className: 'text-warning' },
  failed: { Icon: CircleX, className: 'text-danger' },
  completed: { Icon: CircleCheck, className: 'text-success' },
};

function taskStatusFromLegacyStatus(status: ThreadStatus): TaskStatus {
  if (status === 'loading') return 'running';
  if (status === 'error') return 'failed';
  if (status === 'waiting-approval') return 'needs-approval';
  if (status === 'waiting-input') return 'needs-input';
  return 'idle';
}

export function taskStatusPresentation(
  status: TaskStatus,
  language: AppSettings['language'] = 'zh'
): TaskStatusPresentation {
  const copyLanguage = language === 'zh' ? 'zh' : 'en';
  const label = taskStatusCopy[copyLanguage][status];
  return {
    ...taskStatusVisuals[status],
    label,
    accessibleLabel: copyLanguage === 'zh' ? `任务状态：${label}` : `Task status: ${label}`,
  };
}

export function TaskStatusIndicator({
  status,
  language,
}: {
  status: TaskStatus;
  language: AppSettings['language'];
}) {
  const presentation = taskStatusPresentation(status, language);
  const { Icon } = presentation;

  return (
    <span
      role="img"
      data-thread-task-status={status}
      aria-label={presentation.accessibleLabel}
      className={`inline-flex min-w-0 items-center gap-1 text-[11px] leading-4 ${presentation.className}`}
    >
      <Icon
        size={12}
        aria-hidden="true"
        className={`shrink-0 ${presentation.animated ? 'animate-pulse motion-reduce:animate-none' : ''}`}
      />
      {status !== 'running' && <span className="truncate">{presentation.label}</span>}
    </span>
  );
}

export function TurnQueueBadge({
  count,
  paused,
  language = 'zh',
}: {
  count: number;
  paused: boolean;
  language?: AppSettings['language'];
}) {
  if (count === 0 && !paused) return null;
  const countLabel = language === 'zh' ? `${count} 个排队` : `${count} queued`;
  const pausedLabel = tLang(language, 'thread.paused');
  const accessibleLabel =
    language === 'zh'
      ? `队列：${countLabel}${paused ? `，${pausedLabel}` : ''}`
      : `Queue: ${countLabel}${paused ? ', paused' : ''}`;

  return (
    <span
      role="img"
      data-sidebar-turn-queue-count={count}
      data-sidebar-turn-queue-paused={paused ? 'true' : 'false'}
      aria-label={accessibleLabel}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-control px-1.5 text-[10px] leading-4 ${
        paused ? 'text-warning' : 'text-text-300'
      }`}
    >
      <span aria-hidden="true">{countLabel}</span>
      {paused && <span aria-hidden="true">· {pausedLabel}</span>}
    </span>
  );
}

const DOT_ORBIT_DELAYS_MS = [0, 260, 780, 520] as const;

function RightSlotIndicator({
  rightState,
  taskStatus,
  language,
  active,
  updatedAtLabel,
  isManaging,
}: {
  rightState: ThreadRowRightState;
  taskStatus: TaskStatus;
  language: AppSettings['language'];
  active: boolean;
  isUnread: boolean;
  updatedAtLabel: string;
  isManaging: boolean;
}) {
  const copyLanguage = language === 'zh' ? 'zh' : 'en';

  if (rightState === 'attention-approval' || rightState === 'attention-input') {
    const label = taskStatusCopy[copyLanguage][taskStatus];
    const accessibleLabel = copyLanguage === 'zh' ? `任务状态：${label}` : `Task status: ${label}`;
    const dotColor =
      rightState === 'attention-approval' ? 'bg-warning animate-pulse' : 'bg-sky-400 animate-pulse';
    return (
      <span
        role="img"
        data-thread-task-status={taskStatus}
        aria-label={accessibleLabel}
        className="inline-flex items-center text-warning motion-reduce:animate-none"
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dotColor} motion-reduce:animate-none`} />
      </span>
    );
  }

  if (rightState === 'running') {
    const label = taskStatusCopy[copyLanguage]['running'];
    const accessibleLabel = copyLanguage === 'zh' ? `任务状态：${label}` : `Task status: ${label}`;
    return (
      <span
        role="img"
        data-thread-task-status="running"
        data-sidebar-thread-task-meta
        aria-label={accessibleLabel}
        className="inline-grid h-[10px] w-[10px] shrink-0 grid-cols-2 place-items-center gap-[2px]"
      >
        {DOT_ORBIT_DELAYS_MS.map((delayMs, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="h-[3px] w-[3px] rounded-full bg-text-400 animate-[ncc-dot-orbit_1.04s_ease-in-out_infinite] motion-reduce:animate-none"
            style={{ animationDelay: `${delayMs}ms` }}
          />
        ))}
      </span>
    );
  }

  if (rightState === 'background') {
    const bgLabel = copyLanguage === 'zh' ? '后台进程运行中' : 'Background process running';
    return (
      <span
        role="img"
        aria-label={bgLabel}
        className="inline-flex items-center gap-px font-mono text-[10px] leading-none text-text-500"
      >
        <span aria-hidden="true">{'>'}</span>
        <span
          aria-hidden="true"
          className="animate-[ncc-blink_1s_step-end_infinite] motion-reduce:animate-none"
        >
          _
        </span>
      </span>
    );
  }

  if (rightState === 'completed') {
    const label = taskStatusCopy[copyLanguage]['completed'];
    const accessibleLabel = copyLanguage === 'zh' ? `任务状态：${label}` : `Task status: ${label}`;
    return (
      <span
        role="img"
        data-thread-task-status="completed"
        data-sidebar-thread-task-meta
        aria-label={accessibleLabel}
        className="inline-flex shrink-0 items-center gap-1.5"
      >
        {!active && (
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/75"
          />
        )}
        {updatedAtLabel && (
          <span
            data-sidebar-thread-time
            className={`shrink-0 text-right text-[11px] leading-5 tabular-nums text-text-300 transition-opacity duration-150 ${
              isManaging ? '' : 'group-hover:opacity-0'
            }`}
          >
            {updatedAtLabel}
          </span>
        )}
      </span>
    );
  }

  if (rightState === 'queued' || rightState === 'failed') {
    return (
      <span data-sidebar-thread-task-meta className="inline-flex shrink-0 items-center">
        <TaskStatusIndicator status={taskStatus} language={language} />
      </span>
    );
  }

  if (rightState === 'unread') {
    // Unread dot is shown in the button (always), so show timestamp here for idle+unread.
    if (updatedAtLabel) {
      return (
        <span
          data-sidebar-thread-time
          className={`shrink-0 text-right text-[11px] leading-5 tabular-nums text-text-300 transition-opacity duration-150 ${
            isManaging ? '' : 'group-hover:opacity-0 group-focus-within:opacity-0'
          }`}
        >
          {updatedAtLabel}
        </span>
      );
    }
    return null;
  }

  // idle — show timestamp
  if (updatedAtLabel) {
    return (
      <span
        data-sidebar-thread-time
        className={`shrink-0 text-right text-[11px] leading-5 tabular-nums text-text-300 transition-opacity duration-150 ${
          isManaging ? '' : 'group-hover:opacity-0'
        }`}
      >
        {updatedAtLabel}
      </span>
    );
  }

  return null;
}

export function ThreadRow({
  session,
  currentSessionId,
  nested = false,
  depth,
  taskStatus,
  status = 'idle',
  automationName,
  subagentSummary,
  profileLabel,
  sourceLabel,
  queuedTurnCount = 0,
  queuePaused = false,
  language = 'zh',
  actionsLabel = 'Thread actions',
  selectionLabel = 'Select conversation',
  isManaging = false,
  isSelected = false,
  draggable = false,
  isUnread = false,
  onSelect,
  onToggleSelection,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: ThreadRowProps) {
  const active = session.id === currentSessionId;
  const rowDepth = depth ?? (nested ? 1 : 0);
  const isNested = rowDepth > 0;
  const updatedAtLabel = formatThreadUpdatedAt(session.updatedAt, language);
  const resolvedTaskStatus = taskStatus ?? taskStatusFromLegacyStatus(status);
  const rightState = resolveRightState(resolvedTaskStatus, subagentSummary, isUnread);
  const worktreeLabel = tLang(language, 'thread.managedWorktree');
  const agentLabel = tLang(language, 'oriaCore.composer.agent');
  const pullRequest = useSessionPullRequest(session.id);
  const showTimestamp = Boolean(updatedAtLabel);

  return (
    <div
      data-sidebar-thread-row
      data-sidebar-session-id={session.id}
      data-sidebar-thread-draggable={draggable && !isManaging ? 'true' : 'false'}
      data-sidebar-thread-depth={rowDepth}
      data-sidebar-thread-active={active ? 'true' : 'false'}
      draggable={draggable && !isManaging}
      onDragStart={(event) => {
        onDragStart?.(event, session);
        if (!event.defaultPrevented)
          event.dataTransfer.setData(
            'application/x-oria-session',
            JSON.stringify({ sessionId: session.id, title: session.title })
          );
      }}
      onDragEnd={onDragEnd}
      onContextMenu={(event) => {
        if (isManaging) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        event.stopPropagation();
        onContextMenu(event, session.id);
      }}
      className={`relative ${sidebarRail.row} ${
        active ? sidebarRail.threadActive : sidebarRail.threadIdle
      }`}
    >
      {isNested && <span aria-hidden="true" className="w-6 shrink-0" />}
      {isManaging && (
        <button
          type="button"
          role="checkbox"
          data-conversation-selection={session.id}
          aria-checked={isSelected}
          aria-label={`${selectionLabel}: ${session.title}`}
          onClick={() => onToggleSelection?.(session.id)}
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
            isSelected
              ? 'border-accent bg-accent text-accent-fg'
              : 'border-border-subtle bg-control text-transparent hover:border-text-400'
          }`}
        >
          <Check size={14} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        onClick={() => (isManaging ? onToggleSelection?.(session.id) : onSelect(session.id))}
        aria-current={active ? 'true' : undefined}
        className={`flex h-full min-w-0 flex-1 items-center gap-1.5 text-left ${
          isManaging
            ? ''
            : 'transition-[padding] duration-150 group-hover:pr-6 group-focus-within:pr-6'
        }`}
      >
        {isUnread && (
          <span
            data-sidebar-unread-dot
            aria-label={language === 'zh' ? '未读' : 'Unread'}
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500"
          />
        )}
        <span
          data-sidebar-thread-title
          className={`flex min-w-0 flex-1 items-center overflow-hidden ${sidebarRail.title} group-hover:[mask-image:linear-gradient(to_right,black_72%,transparent_100%)]`}
        >
          <span data-sensitive className="truncate">
            {session.title}
          </span>
        </span>
        {session.parentSessionId && (
          <span
            data-sidebar-branch-indicator
            aria-label={language === 'zh' ? '分支会话' : 'Branched conversation'}
            title={language === 'zh' ? '分支会话' : 'Branched conversation'}
            className="inline-flex shrink-0 items-center text-text-500"
          >
            <GitBranch size={15} aria-hidden="true" />
          </span>
        )}
        {session.oriaCoreProfile && (
          <span
            data-sidebar-agent-badge={session.oriaCoreProfile}
            aria-label={`${agentLabel}: ${profileLabel ?? session.oriaCoreProfileLabel ?? session.oriaCoreProfile}`}
            className="inline-flex shrink-0 items-center rounded border border-border-subtle bg-control/70 px-1 text-[10px] leading-4 text-text-400"
          >
            {profileLabel ?? session.oriaCoreProfileLabel ?? session.oriaCoreProfile}
          </span>
        )}
        {sourceLabel && (
          <span
            data-sidebar-source-label={sourceLabel}
            className="inline-flex shrink-0 items-center rounded border border-border-subtle bg-control/70 px-1 text-[10px] leading-4 text-text-400"
          >
            <span className="truncate">{sourceLabel}</span>
          </span>
        )}
        <ChannelOriginBadge
          channel={session.originChannel === 'desktop' ? undefined : session.originChannel}
          unreadCount={session.unreadCount}
          language={language === 'zh' ? 'zh' : 'en'}
        />
        <TurnQueueBadge count={queuedTurnCount} paused={queuePaused} language={language} />
        <SidebarPrTag pr={pullRequest} language={language === 'zh' ? 'zh' : 'en'} />
        {session.worktreeBindingId && (
          <span
            data-sidebar-worktree-badge
            aria-label={worktreeLabel}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-border-subtle bg-control/70 px-1 text-[10px] leading-4 text-text-400"
          >
            <GitBranch size={10} aria-hidden="true" className="shrink-0" />
            <span>Worktree</span>
          </span>
        )}
        {automationName && (
          <span className="inline-flex max-w-[72px] shrink-0 items-center gap-1 rounded border border-accent/20 bg-accent/10 px-1 text-[11px] leading-4 text-accent">
            <Zap size={10} className="shrink-0" />
            <span className="truncate">{automationName}</span>
          </span>
        )}
      </button>
      {!isManaging && (
        <>
          <div className="pointer-events-none ml-1.5 flex h-6 shrink-0 items-center justify-end gap-1.5 transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0">
            {rightState !== 'idle' && (
              <RightSlotIndicator
                rightState={rightState}
                taskStatus={resolvedTaskStatus}
                language={language}
                active={active}
                isUnread={isUnread}
                updatedAtLabel={rightState === 'completed' ? updatedAtLabel : ''}
                isManaging={isManaging}
              />
            )}
            {showTimestamp && rightState !== 'idle' && rightState !== 'completed' && (
              <span data-sidebar-thread-time aria-hidden="true" className="sr-only">
                {updatedAtLabel}
              </span>
            )}
            {rightState === 'idle' && (
              <RightSlotIndicator
                rightState={rightState}
                taskStatus={resolvedTaskStatus}
                language={language}
                active={active}
                isUnread={isUnread}
                updatedAtLabel={updatedAtLabel}
                isManaging={isManaging}
              />
            )}
          </div>
          <div
            data-sidebar-thread-hover-actions
            className="pointer-events-none absolute right-1.5 top-1/2 z-10 -translate-y-1/2 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
          >
            <button
              type="button"
              data-sidebar-thread-more
              aria-haspopup="menu"
              aria-label={actionsLabel}
              title={actionsLabel}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onContextMenu(event, session.id);
              }}
              className="flex h-6 w-6 items-center justify-center rounded-md text-text-500 transition-colors hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
          </div>
        </>
      )}
      {!isManaging && session.pinned && (
        <span
          data-sidebar-pin-indicator
          aria-label={language === 'zh' ? '已置顶' : 'Pinned'}
          className="pointer-events-none absolute right-8 top-1/2 -translate-y-1/2 text-text-500 opacity-50 transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0"
        >
          <Pin size={10} />
        </span>
      )}
    </div>
  );
}
