import type { ChatSession } from '../../../entities/session';
import type { AgentRunEvent } from '../../../entities/run';
import { buildRunActivity } from '../../../features/run-activity';
import { selectThreadUIState, type RendererThreadSnapshot } from '../../../entities/thread-runtime';
export type SidebarAgentScope = { kind: 'all' } | { kind: 'profile'; profile: string | null };
export type SidebarAgentDisplayMode = 'all' | 'filter';

export type SidebarOrganizeMode = 'all-chats' | 'projects' | 'connections';
export type ThreadSortKey = 'updated_at' | 'created_at' | 'title';
export type ThreadRowState = 'idle' | 'loading' | 'error';
export type ThreadPendingRequest = 'approval' | 'response' | null;
export type ThreadStatus = ThreadRowState | 'waiting-approval' | 'waiting-input';

export type TaskStatus =
  'idle' | 'queued' | 'running' | 'needs-input' | 'needs-approval' | 'failed' | 'completed';

export type TaskStatusFilter = 'all' | 'running' | 'needs-attention';
export type SidebarActivityFilter = TaskStatusFilter;

export interface TaskRunSummary {
  tone?: 'idle' | 'running' | 'complete' | 'error' | 'waiting';
  current?: { kind?: string };
}

export interface DeriveTaskStatusInput {
  session: Pick<ChatSession, 'id' | 'messages'>;
  isCurrent?: boolean;
  responding?: boolean;
  pendingApproval?: boolean;
  runSummary?: TaskRunSummary;
  persistedRunEvents?: readonly AgentRunEvent[];
}

export interface BuildTaskStatusBySessionIdInput {
  sessions: readonly ChatSession[];
  currentSessionId: string;
  respondingSessionIds: ReadonlySet<string>;
  pendingApprovalSessionId?: string;
  pendingApprovalSessionIds?: ReadonlySet<string>;
  runSummary?: TaskRunSummary;
  persistedRunEventsBySessionId?: Readonly<Record<string, readonly AgentRunEvent[]>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  authoritativeSnapshotsBySessionId?: Readonly<Record<string, RendererThreadSnapshot>>;
}

export type SubagentLifecycle = 'queued' | 'running' | 'needs-attention' | 'finished';
export type StructuredSubagentStatus =
  'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'timeout';

export interface StructuredSubagentTask {
  id: string;
  status: StructuredSubagentStatus;
  createdAt?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface SidebarSubagentSummary {
  total: number;
  queued: number;
  running: number;
  needsAttention: number;
  finished: number;
}

const TASK_STATUS_PRIORITY: Record<TaskStatus, number> = {
  'needs-approval': 6,
  'needs-input': 5,
  failed: 4,
  running: 3,
  queued: 2,
  completed: 1,
  idle: 0,
};

export function resolveTaskStatus(statuses: readonly TaskStatus[]): TaskStatus {
  return statuses.reduce<TaskStatus>(
    (highest, status) =>
      TASK_STATUS_PRIORITY[status] > TASK_STATUS_PRIORITY[highest] ? status : highest,
    'idle'
  );
}

export function deriveTaskStatus({
  session,
  isCurrent = false,
  responding = false,
  pendingApproval = false,
  runSummary,
  persistedRunEvents = [],
}: DeriveTaskStatusInput): TaskStatus {
  const latestPersistedMessage = findLatestStructuredMessage(session.messages);
  const persistedStatuses = persistedRunEvents.length
    ? statusesFromPersistedRunEvents(session.id, persistedRunEvents)
    : latestPersistedMessage
      ? statusesFromMessage(latestPersistedMessage)
      : [];

  const liveStatuses: TaskStatus[] = [];
  if (pendingApproval) liveStatuses.push('needs-approval');
  if (responding) liveStatuses.push('running');
  if (isCurrent && runSummary) liveStatuses.push(...statusesFromRunSummary(runSummary));

  return liveStatuses.length > 0
    ? resolveTaskStatus(liveStatuses)
    : resolveTaskStatus(persistedStatuses);
}

export function buildTaskStatusBySessionId({
  sessions,
  currentSessionId,
  respondingSessionIds,
  pendingApprovalSessionId,
  pendingApprovalSessionIds,
  runSummary,
  persistedRunEventsBySessionId,
  subagentSummaryBySessionId,
  authoritativeSnapshotsBySessionId,
}: BuildTaskStatusBySessionIdInput): Record<string, TaskStatus> {
  return Object.fromEntries(
    sessions.map((session) => {
      const pendingApproval =
        pendingApprovalSessionIds?.has(session.id) ?? pendingApprovalSessionId === session.id;
      const authoritativeSnapshot = authoritativeSnapshotsBySessionId?.[session.id];
      if (authoritativeSnapshot) {
        return [
          session.id,
          resolveTaskStatus([
            selectThreadUIState(authoritativeSnapshot).taskStatus,
            ...(respondingSessionIds.has(session.id) ? (['running'] as const) : []),
            ...(pendingApproval ? (['needs-approval'] as const) : []),
          ]),
        ];
      }
      const baseStatus = deriveTaskStatus({
        session,
        isCurrent: session.id === currentSessionId,
        responding: respondingSessionIds.has(session.id),
        pendingApproval,
        runSummary: session.id === currentSessionId ? runSummary : undefined,
        persistedRunEvents: persistedRunEventsBySessionId?.[session.id],
      });
      const childStatus = taskStatusFromSubagentSummary(subagentSummaryBySessionId?.[session.id]);
      return [
        session.id,
        resolveTaskStatus([
          baseStatus,
          childStatus,
          ...(pendingApproval ? (['needs-approval'] as const) : []),
        ]),
      ];
    })
  );
}

const SUBAGENT_LIFECYCLE_PRIORITY: Record<SubagentLifecycle, number> = {
  'needs-attention': 3,
  running: 2,
  queued: 1,
  finished: 0,
};

export function classifySubagentLifecycle(status: StructuredSubagentStatus): SubagentLifecycle {
  if (status === 'pending') return 'queued';
  if (status === 'running') return 'running';
  if (status === 'error' || status === 'timeout') return 'needs-attention';
  return 'finished';
}

export function sortSubagentTasks<T extends StructuredSubagentTask>(tasks: readonly T[]): T[] {
  return [...tasks].sort((left, right) => {
    const lifecycleDifference =
      SUBAGENT_LIFECYCLE_PRIORITY[classifySubagentLifecycle(right.status)] -
      SUBAGENT_LIFECYCLE_PRIORITY[classifySubagentLifecycle(left.status)];
    if (lifecycleDifference !== 0) return lifecycleDifference;
    const leftTime = left.completedAt ?? left.startedAt ?? left.createdAt ?? '';
    const rightTime = right.completedAt ?? right.startedAt ?? right.createdAt ?? '';
    const timeDifference = rightTime.localeCompare(leftTime);
    return timeDifference || left.id.localeCompare(right.id);
  });
}

export function buildSubagentSummaryBySessionId(
  tasksBySessionId: Readonly<Record<string, readonly StructuredSubagentTask[]>>
): Record<string, SidebarSubagentSummary> {
  return Object.fromEntries(
    Object.entries(tasksBySessionId).map(([sessionId, tasks]) => {
      const summary: SidebarSubagentSummary = {
        total: tasks.length,
        queued: 0,
        running: 0,
        needsAttention: 0,
        finished: 0,
      };
      tasks.forEach((task) => {
        const lifecycle = classifySubagentLifecycle(task.status);
        if (lifecycle === 'needs-attention') summary.needsAttention += 1;
        else summary[lifecycle] += 1;
      });
      return [sessionId, summary];
    })
  );
}

/**
 * Compatibility adapter for persisted coordinator events. New renderer code
 * reads structured tasks through getSessionSubTasks; this adapter deliberately
 * accepts only the coordinator's stable task-id contract and never guesses from
 * titles, descriptions, or delegation tool names.
 */
export function buildSubagentActivityBySessionId(
  sourcesBySessionId: Readonly<Record<string, readonly (AgentRunEvent | StructuredSubagentTask)[]>>
): Record<string, SidebarSubagentSummary> {
  const tasksBySessionId: Record<string, StructuredSubagentTask[]> = {};
  for (const [sessionId, sources] of Object.entries(sourcesBySessionId)) {
    if (sources.every(isStructuredSubagentTask)) {
      tasksBySessionId[sessionId] = [...sources];
      continue;
    }

    const latestByTaskId = new Map<string, StructuredSubagentTask>();
    for (const event of sources
      .filter(isAgentRunEvent)
      .sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime())) {
      const match = event.stepId?.match(
        /^subagent:([^:]+):(created|started|complete|error|cancelled|timeout)$/
      );
      if (!match || event.runId !== `subagent-${match[1]}`) continue;
      const [, taskId, lifecycle] = match;
      const status: StructuredSubagentStatus =
        lifecycle === 'created'
          ? 'pending'
          : lifecycle === 'started'
            ? 'running'
            : (lifecycle as StructuredSubagentStatus);
      const timestamp = event.timestamp.toISOString();
      latestByTaskId.set(taskId, {
        id: taskId,
        status,
        createdAt: latestByTaskId.get(taskId)?.createdAt ?? timestamp,
        startedAt: status === 'running' ? timestamp : latestByTaskId.get(taskId)?.startedAt,
        completedAt:
          status === 'complete' ||
          status === 'error' ||
          status === 'cancelled' ||
          status === 'timeout'
            ? timestamp
            : undefined,
      });
    }
    if (latestByTaskId.size > 0) {
      tasksBySessionId[sessionId] = [...latestByTaskId.values()];
    }
  }
  return buildSubagentSummaryBySessionId(tasksBySessionId);
}

function isStructuredSubagentTask(
  source: AgentRunEvent | StructuredSubagentTask
): source is StructuredSubagentTask {
  return !('eventType' in source);
}

function isAgentRunEvent(source: AgentRunEvent | StructuredSubagentTask): source is AgentRunEvent {
  return 'eventType' in source;
}

function taskStatusFromSubagentSummary(summary: SidebarSubagentSummary | undefined): TaskStatus {
  if (!summary || summary.total === 0) return 'idle';
  if (summary.needsAttention > 0) return 'failed';
  if (summary.running > 0) return 'running';
  if (summary.queued > 0) return 'queued';
  return 'completed';
}

export function filterTaskStatuses<T extends { status: TaskStatus }>(
  tasks: readonly T[],
  filter: TaskStatusFilter
): T[] {
  if (filter === 'all') return [...tasks];
  if (filter === 'running') return tasks.filter((task) => task.status === 'running');
  return tasks.filter(
    (task) =>
      task.status === 'needs-approval' || task.status === 'needs-input' || task.status === 'failed'
  );
}

function statusesFromMessage(message: ChatSession['messages'][number]): TaskStatus[] {
  const statuses: TaskStatus[] = [];
  const planSteps = message.planSteps;

  if (planSteps?.some((step) => step.failed)) statuses.push('failed');
  if (planSteps?.length && planSteps.every((step) => step.completed)) statuses.push('completed');

  for (const block of message.runBlocks ?? []) {
    if (block.kind === 'approval' && (block.status === 'pending' || block.status === 'running')) {
      statuses.push('needs-approval');
    } else if (block.status === 'error') {
      statuses.push('failed');
    } else if (block.status === 'complete') {
      statuses.push('completed');
    }
  }

  return statuses;
}

function findLatestStructuredMessage(messages: ChatSession['messages']) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.planSteps !== undefined || message.runBlocks !== undefined) return message;
  }
  return undefined;
}

function statusesFromRunSummary(summary: TaskRunSummary): TaskStatus[] {
  if (summary.tone === 'waiting') {
    return [summary.current?.kind === 'approval' ? 'needs-approval' : 'needs-input'];
  }
  if (summary.tone === 'error') return ['failed'];
  if (summary.tone === 'running') return ['running'];
  if (summary.tone === 'complete') return ['completed'];
  return [];
}

function statusesFromPersistedRunEvents(
  sessionId: string,
  events: readonly AgentRunEvent[]
): TaskStatus[] {
  const activity = buildRunActivity(sessionId, [...events]);
  // Persisted activity is historical evidence, not a live execution lease.
  // A missing terminal may mean an interrupted write or an application restart;
  // only renderer/main-process live state may project `running`.
  const statuses = statusesFromRunSummary({
    tone: activity.statusDigest.tone,
    current: activity.statusDigest.current
      ? { kind: activity.statusDigest.current.kind }
      : undefined,
  }).filter((status) => status !== 'running');
  if (
    activity.runBlocks.some(
      (block) =>
        block.kind === 'approval' && (block.status === 'pending' || block.status === 'running')
    )
  ) {
    statuses.push('needs-approval');
  }
  return statuses;
}

export interface ThreadKey {
  kind: 'local' | 'remote' | 'pending-worktree';
  key: string;
  conversationId?: string;
  taskId?: string;
  pendingWorktreeId?: string;
}

export interface SidebarGroup {
  id: string;
  name: string;
  kind: 'project' | 'connection' | 'custom';
  path?: string;
  isCollapsed: boolean;
  threads: SidebarThread[];
}

export interface SidebarConnection {
  id: string;
  name: string;
  host: string;
  status: 'connected' | 'disconnected' | 'error';
}

export interface SidebarThread {
  id: string;
  threadKey: ThreadKey;
  title: string;
  description?: string;
  status: ThreadStatus;
  isPinned: boolean;
  isUnread: boolean;
  projectId?: string;
  workspaceKind?: string;
  automationId?: string;
  automationName?: string;
  updatedAt: string;
  createdAt: string;
}

export type AutomationToggleAction = 'pause' | 'resume';

export interface AutomationItem {
  id: string;
  name: string;
  schedule: string;
  status: 'running' | 'paused' | 'error';
  toggleAction?: AutomationToggleAction;
  threadId: string;
  lastRunAt?: string;
}

export interface ContextMenuState {
  type: 'thread' | 'project' | 'automation';
  targetId: string;
  x: number;
  y: number;
}

export interface CollapsedState {
  groups: Record<string, boolean>;
  sections: Record<string, boolean>;
}

export interface SidebarStoreState {
  agentDisplayMode: SidebarAgentDisplayMode;
  organizeMode: SidebarOrganizeMode;
  activityFilter: SidebarActivityFilter;
  isActivityMode: boolean;
  collapsedGroups: Record<string, boolean>;
  collapsedSections: Record<string, boolean>;
  /** Batch-2 contract §2.1: chat-search command menu (⌘K single source at the shell). */
  chatSearchOpen: boolean;
  contextMenu: ContextMenuState | null;
  isUserMenuOpen: boolean;
  threadSortKey: ThreadSortKey;
}

export interface SidebarStoreActions {
  setAgentDisplayMode: (mode: SidebarAgentDisplayMode) => void;
  setOrganizeMode: (mode: SidebarOrganizeMode) => void;
  openActivity: (filter?: SidebarActivityFilter) => void;
  closeActivity: () => void;
  toggleActivity: () => void;
  setActivityFilter: (filter: SidebarActivityFilter) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  toggleSectionCollapsed: (sectionId: string) => void;
  setChatSearchOpen: (open: boolean) => void;
  openContextMenu: (state: ContextMenuState) => void;
  closeContextMenu: () => void;
  setUserMenuOpen: (open: boolean) => void;
  setThreadSortKey: (key: ThreadSortKey) => void;
}
