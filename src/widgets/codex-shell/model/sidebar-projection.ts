import type {
  ChatSession,
  ConversationProfileHandoffRef,
  ConversationProfileHandoffSegment,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../../entities/session';
import {
  botOwnedSessionIds,
  workbenchDiscoverySessions,
} from '../../../shared/lib/sessionOwnership';
import {
  filterTaskStatuses,
  type AutomationItem,
  type SidebarActivityFilter,
  type SidebarConnection,
  type SidebarOrganizeMode,
  type TaskStatus,
  type TaskStatusFilter,
  type ThreadSortKey,
} from './sidebar-types';

import {
  partitionSidebarConversations,
  type AuthoritativeSidebarSession,
  type SidebarPartitionWorkflowGroup,
} from './sidebar-partitions';

export type SidebarProjectGroupSource = 'persisted' | 'recovered';

export interface SidebarProjectGroup {
  key: string;
  projectId: string | null;
  name: string;
  rootPath: string | null;
  profile: string | null;
  source: SidebarProjectGroupSource;
  canRestore: boolean;
  sessions: ChatSession[];
  workflowGroups: SidebarWorkflowGroup[];
  items: SidebarConversationItem[];
}

export interface SidebarWorkflowSegment {
  segment: ConversationProfileHandoffSegment;
  session: ChatSession | null;
  sourceOrdinal: number | null;
}

export interface SidebarWorkflowGroup {
  workflow: ConversationProfileHandoffWorkflow;
  rootSession: ChatSession | null;
  segments: SidebarWorkflowSegment[];
  projectId: string | null;
  updatedAt: Date;
}

export type SidebarConversationItem =
  { kind: 'session'; session: ChatSession } | { kind: 'workflow'; group: SidebarWorkflowGroup };

export interface SidebarConnectionGroup {
  connection: SidebarConnection;
  sessions: readonly ChatSession[];
}

export interface SidebarLiveItem {
  id: string;
  kind: 'automation';
  title: string;
  description: string;
  status: AutomationItem['status'];
  toggleAction?: AutomationItem['toggleAction'];
  threadId: string;
}

export type SidebarActivityItem =
  | { kind: 'session'; session: ChatSession; status: TaskStatus }
  | { kind: 'automation'; item: SidebarLiveItem };

export interface SidebarProjection {
  pinnedSessions: ChatSession[];
  pinnedWorkflowGroups: SidebarWorkflowGroup[];
  pinnedItems: SidebarConversationItem[];
  projectGroups: SidebarProjectGroup[];
  recentSessions: ChatSession[];
  recentWorkflowGroups: SidebarWorkflowGroup[];
  recentItems: SidebarConversationItem[];
  chronologicalSessions: ChatSession[];
  chronologicalWorkflowGroups: SidebarWorkflowGroup[];
  chronologicalItems: SidebarConversationItem[];
  activityItems: SidebarActivityItem[];
}

interface SidebarProjectionInternals {
  filteredSessions: ChatSession[];
  taskSwitcherSessions: Array<{
    id: string;
    queuedTurnCount: number;
    queuePaused: boolean;
  }>;
  workflowGroups: SidebarWorkflowGroup[];
  ungroupedSessions: ChatSession[];
  connectionGroups: SidebarConnectionGroup[];
  automationByThreadId: Record<string, string>;
}

function requireAuthoritativeSidebarSession(
  session: ChatSession,
  identity: string
): AuthoritativeSidebarSession {
  if (session.workspaceKind === 'project' || session.workspaceKind === 'projectless') {
    return session as AuthoritativeSidebarSession;
  }
  throw new Error(
    `Invalid sidebar workspace identity "${identity}": workspaceKind must be project or projectless.`
  );
}

export function profileHandoffCollapseKey(workflowId: string): string {
  return `profile-handoff:${workflowId}`;
}

export function isSidebarWorkflowSegmentSelectable(segment: SidebarWorkflowSegment): boolean {
  return Boolean(segment.session && segment.segment.profileAvailable && !segment.segment.deleted);
}

export type TaskFilterCounts = Record<TaskStatusFilter, number>;

type SidebarActivityCandidate =
  | { kind: 'session'; session: ChatSession; status: TaskStatus }
  | { kind: 'automation'; item: SidebarLiveItem; status: TaskStatus };

function buildSidebarActivityCandidates({
  sessions,
  automations,
  taskStatusBySessionId,
  queuedTurnCountBySessionId,
}: {
  sessions: readonly ChatSession[];
  automations: readonly AutomationItem[];
  taskStatusBySessionId: Readonly<Record<string, TaskStatus>>;
  queuedTurnCountBySessionId: Readonly<Record<string, number>>;
}): SidebarActivityCandidate[] {
  const rootSessions = workbenchDiscoverySessions(sessions).filter(
    (session) => session.kind !== 'subagent' && !session.id.startsWith('subagent-')
  );
  const activeSessions = rootSessions
    .map((session) => {
      const taskStatus = taskStatusBySessionId[session.id] ?? ('idle' as const);
      const status =
        queuedTurnCountBySessionId[session.id] > 0 &&
        (taskStatus === 'idle' || taskStatus === 'completed')
          ? ('queued' as const)
          : taskStatus;
      return { kind: 'session' as const, session, status };
    })
    .filter((item) => item.status !== 'idle' && item.status !== 'completed');
  const activeSessionIds = new Set(activeSessions.map((item) => item.session.id));
  const standaloneAutomations: SidebarActivityCandidate[] = automations
    .filter(
      (automation) =>
        (automation.status === 'running' || automation.status === 'error') &&
        !activeSessionIds.has(automation.threadId)
    )
    .map((automation) => ({
      kind: 'automation' as const,
      item: {
        id: automation.id,
        kind: 'automation' as const,
        title: automation.name,
        description: automation.schedule,
        status: automation.status,
        ...(automation.toggleAction ? { toggleAction: automation.toggleAction } : {}),
        threadId: automation.threadId,
      },
      status: automation.status === 'running' ? ('running' as const) : ('failed' as const),
    }));

  return [...activeSessions, ...standaloneAutomations];
}

export function buildTaskFilterCounts({
  sessions,
  automations = [],
  taskStatusBySessionId = {},
  queuedTurnCountBySessionId = {},
}: {
  sessions: readonly ChatSession[];
  automations?: readonly AutomationItem[];
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
}): TaskFilterCounts {
  const tasks = buildSidebarActivityCandidates({
    sessions,
    automations,
    taskStatusBySessionId,
    queuedTurnCountBySessionId,
  });

  return {
    all: tasks.length,
    running: filterTaskStatuses(tasks, 'running').length,
    'needs-attention': filterTaskStatuses(tasks, 'needs-attention').length,
  };
}

function compareBySortKey(sortKey: ThreadSortKey) {
  return (a: ChatSession, b: ChatSession) => {
    if (a.pinned && !b.pinned) return -1;
    if (!a.pinned && b.pinned) return 1;

    if (sortKey === 'created_at') {
      const aCreatedAt = a.messages[0]?.timestamp ?? a.updatedAt;
      const bCreatedAt = b.messages[0]?.timestamp ?? b.updatedAt;
      return bCreatedAt.getTime() - aCreatedAt.getTime();
    }
    if (sortKey === 'title') return a.title.localeCompare(b.title);
    return b.updatedAt.getTime() - a.updatedAt.getTime();
  };
}

function durableKey(identity: ConversationProfileHandoffRef): string {
  const profile =
    identity.profile === null ? 'null' : `profile:${identity.profile.length}:${identity.profile}`;
  return `${profile}\0${identity.storedSessionId.length}:${identity.storedSessionId}`;
}

function sessionDurableKey(session: ChatSession): string | null {
  if (!session.storedSessionId) return null;
  return durableKey({
    profile: session.oriaCoreProfile ?? null,
    storedSessionId: session.storedSessionId,
  });
}

function compareConversationItems(sortKey: ThreadSortKey) {
  return (left: SidebarConversationItem, right: SidebarConversationItem) => {
    if (left.kind === 'session' && right.kind === 'session') {
      return compareBySortKey(sortKey)(left.session, right.session);
    }
    const leftTitle = left.kind === 'session' ? left.session.title : left.group.workflow.title;
    const rightTitle = right.kind === 'session' ? right.session.title : right.group.workflow.title;
    if (sortKey === 'title') return leftTitle.localeCompare(rightTitle);

    const leftDate =
      left.kind === 'session'
        ? sortKey === 'created_at'
          ? (left.session.messages[0]?.timestamp ?? left.session.updatedAt)
          : left.session.updatedAt
        : sortKey === 'created_at'
          ? (left.group.rootSession?.messages[0]?.timestamp ??
            left.group.rootSession?.updatedAt ??
            left.group.updatedAt)
          : left.group.updatedAt;
    const rightDate =
      right.kind === 'session'
        ? sortKey === 'created_at'
          ? (right.session.messages[0]?.timestamp ?? right.session.updatedAt)
          : right.session.updatedAt
        : sortKey === 'created_at'
          ? (right.group.rootSession?.messages[0]?.timestamp ??
            right.group.rootSession?.updatedAt ??
            right.group.updatedAt)
          : right.group.updatedAt;
    return rightDate.getTime() - leftDate.getTime() || leftTitle.localeCompare(rightTitle);
  };
}

function buildConversationItems(
  sessions: readonly ChatSession[],
  workflowGroups: readonly SidebarWorkflowGroup[],
  sortKey: ThreadSortKey
): SidebarConversationItem[] {
  return [
    ...sessions.map((session) => ({ kind: 'session' as const, session })),
    ...workflowGroups.map((group) => ({ kind: 'workflow' as const, group })),
  ].sort(compareConversationItems(sortKey));
}

export function buildSidebarProjection({
  sessions,
  projects,
  automations = [],
  organizeMode = 'projects',
  sortKey = 'updated_at',
  activityFilter = 'all',
  taskStatusBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  connectionGroups: suppliedConnectionGroups = [],
  profileHandoffWorkflows = [],
}: {
  sessions: ChatSession[];
  projects: ProjectItem[];
  automations?: AutomationItem[];
  organizeMode?: SidebarOrganizeMode;
  sortKey?: ThreadSortKey;
  activityFilter?: SidebarActivityFilter;
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  connectionGroups?: readonly SidebarConnectionGroup[];
  profileHandoffWorkflows?: readonly ConversationProfileHandoffWorkflow[];
}): SidebarProjection & SidebarProjectionInternals {
  const botSessionIds = botOwnedSessionIds(sessions);
  const botDurableKeys = new Set(
    sessions.filter((session) => botSessionIds.has(session.id)).map(sessionDurableKey)
  );
  const rootSessions = sessions.filter(
    (session) =>
      !botSessionIds.has(session.id) &&
      session.kind !== 'subagent' &&
      !session.id.startsWith('subagent-')
  );
  const filteredSessions = rootSessions;
  const sortedSessions = [...filteredSessions].sort(compareBySortKey(sortKey));
  const sessionsById = new Map(rootSessions.map((session) => [session.id, session] as const));
  const sessionsByDurable = new Map<string, ChatSession>();
  for (const session of rootSessions) {
    const key = sessionDurableKey(session);
    if (key && !sessionsByDurable.has(key)) sessionsByDurable.set(key, session);
  }
  const filteredIds = new Set(filteredSessions.map((session) => session.id));
  const groupedSessionIds = new Set<string>();
  const workflowGroups = profileHandoffWorkflows
    .map<SidebarWorkflowGroup | null>((workflow) => {
      const orderedSegments = workflow.segments
        .filter(
          (segment) =>
            !(segment.sessionId && botSessionIds.has(segment.sessionId)) &&
            !botDurableKeys.has(durableKey(segment.durable))
        )
        .sort(
          (left, right) =>
            left.ordinal - right.ordinal ||
            durableKey(left.durable).localeCompare(durableKey(right.durable))
        );
      const ordinalByDurable = new Map(
        orderedSegments.map((segment) => [durableKey(segment.durable), segment.ordinal] as const)
      );
      const segments = orderedSegments.map<SidebarWorkflowSegment>((segment) => {
        const expectedDurableKey = durableKey(segment.durable);
        const publicCandidate = segment.sessionId ? sessionsById.get(segment.sessionId) : undefined;
        const session =
          (publicCandidate && sessionDurableKey(publicCandidate) === expectedDurableKey
            ? publicCandidate
            : undefined) ??
          sessionsByDurable.get(expectedDurableKey) ??
          null;
        if (session) groupedSessionIds.add(session.id);
        return {
          segment,
          session,
          sourceOrdinal: segment.from
            ? (ordinalByDurable.get(durableKey(segment.from)) ?? null)
            : null,
        };
      });
      const surviving = segments.flatMap((item) => (item.session ? [item.session] : []));
      if (!surviving.some((session) => filteredIds.has(session.id))) return null;
      const rootSession = sessionsByDurable.get(durableKey(workflow.root)) ?? null;
      const firstSurvivingSession = surviving[0] ?? null;
      const projectId = rootSession?.projectId ?? firstSurvivingSession?.projectId ?? null;
      const updatedAt = surviving.reduce(
        (latest, session) =>
          session.updatedAt.getTime() > latest.getTime() ? session.updatedAt : latest,
        rootSession?.updatedAt ?? new Date(0)
      );
      return { workflow, rootSession, segments, projectId, updatedAt };
    })
    .filter((group): group is SidebarWorkflowGroup => group !== null);
  const ungroupedSessions = sortedSessions.filter((session) => !groupedSessionIds.has(session.id));
  const authoritativeSessions = ungroupedSessions.map((session) =>
    requireAuthoritativeSidebarSession(session, session.id)
  );
  const authoritativeWorkflowGroups = workflowGroups.map<SidebarPartitionWorkflowGroup>((group) => {
    const workspaceSession =
      group.rootSession ?? group.segments.find((segment) => segment.session)?.session ?? null;
    if (!workspaceSession) {
      throw new Error(
        `Invalid sidebar workspace identity "${group.workflow.workflowId}": no surviving workflow session.`
      );
    }
    return {
      group,
      workspaceSession: requireAuthoritativeSidebarSession(
        workspaceSession,
        group.workflow.workflowId
      ),
    };
  });
  const automationByThreadId = Object.fromEntries(
    automations
      .filter((automation) => automation.threadId)
      .map((automation) => [automation.threadId, automation.name])
  );
  const partitions = partitionSidebarConversations({
    sessions: authoritativeSessions,
    workflowGroups: authoritativeWorkflowGroups,
    projects,
  });
  const projectGroups = partitions.projectGroups.map((group) => ({
    ...group,
    items: buildConversationItems(group.sessions, group.workflowGroups, sortKey),
  }));
  const pinnedItems = buildConversationItems(
    partitions.pinnedSessions,
    partitions.pinnedWorkflowGroups,
    sortKey
  );
  const recentItems = buildConversationItems(
    partitions.recentSessions,
    partitions.recentWorkflowGroups,
    sortKey
  );
  const chronologicalSessions = [
    ...projectGroups.flatMap((group) => group.sessions),
    ...partitions.recentSessions,
  ];
  const chronologicalWorkflowGroups = [
    ...projectGroups.flatMap((group) => group.workflowGroups),
    ...partitions.recentWorkflowGroups,
  ];
  const chronologicalItems = buildConversationItems(
    chronologicalSessions,
    chronologicalWorkflowGroups,
    sortKey
  );

  const filteredSessionIds = new Set(filteredSessions.map((session) => session.id));
  const connectionGroups =
    organizeMode === 'connections'
      ? suppliedConnectionGroups
          .map(({ connection, sessions }) => ({
            connection,
            sessions: sessions.filter((session) => filteredSessionIds.has(session.id)),
          }))
          .filter((group) => group.sessions.length > 0)
      : [];
  const activityCandidates = buildSidebarActivityCandidates({
    sessions: rootSessions,
    automations,
    taskStatusBySessionId,
    queuedTurnCountBySessionId,
  });
  const activityItems = filterTaskStatuses(activityCandidates, activityFilter).map(
    (item): SidebarActivityItem =>
      item.kind === 'session' ? item : { kind: 'automation', item: item.item }
  );

  return {
    filteredSessions,
    taskSwitcherSessions: rootSessions.map((session) => ({
      id: session.id,
      queuedTurnCount: queuedTurnCountBySessionId[session.id] ?? 0,
      queuePaused: pausedTurnQueueBySessionId[session.id] ?? false,
    })),
    pinnedSessions: partitions.pinnedSessions,
    pinnedWorkflowGroups: partitions.pinnedWorkflowGroups,
    pinnedItems,
    workflowGroups,
    ungroupedSessions,
    projectGroups,
    connectionGroups,
    recentSessions: partitions.recentSessions,
    recentWorkflowGroups: partitions.recentWorkflowGroups,
    recentItems,
    chronologicalSessions,
    chronologicalWorkflowGroups,
    chronologicalItems,
    activityItems,
    automationByThreadId,
  };
}
