import type { ChatSession, ProjectItem } from '../../../entities/session';
import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';
import type {
  SidebarConversationItem,
  SidebarProjectGroup,
  SidebarWorkflowGroup,
} from './sidebar-projection';

interface ConversationWorkspaceIdentity {
  profile: string | null;
  projectId: string | null;
  rootPath: string | null;
  workspaceKind: 'project' | 'projectless';
  fallbackId: string;
  fallbackName: string;
  recoveredKeyAuthority: { profile: string | null; id: string } | null;
}

type ProjectWithOriaCoreBindings = ProjectItem & {
  bindings?: readonly { profile: string | null; projectId: string }[];
};

export type AuthoritativeSidebarSession = ChatSession & {
  workspaceKind: 'project' | 'projectless';
};

export interface SidebarPartitionWorkflowGroup {
  group: SidebarWorkflowGroup;
  workspaceSession: AuthoritativeSidebarSession;
}

export function normalizeWorkspaceRoot(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? canonicalWorkspaceRoot(normalized) : null;
}

function profileOf(value: string | null | undefined): string | null {
  return value ?? null;
}

function conversationItemUpdatedAt(item: SidebarConversationItem): Date {
  return item.kind === 'session' ? item.session.updatedAt : item.group.updatedAt;
}

function compareConversationRecency(
  left: SidebarConversationItem,
  right: SidebarConversationItem
): number {
  const updated =
    conversationItemUpdatedAt(right).getTime() - conversationItemUpdatedAt(left).getTime();
  if (updated !== 0) return updated;
  const leftTitle = left.kind === 'session' ? left.session.title : left.group.workflow.title;
  const rightTitle = right.kind === 'session' ? right.session.title : right.group.workflow.title;
  return leftTitle.localeCompare(rightTitle);
}

function buildConversationItems(
  sessions: readonly ChatSession[],
  workflowGroups: readonly SidebarWorkflowGroup[]
): SidebarConversationItem[] {
  return [
    ...sessions.map((session) => ({ kind: 'session' as const, session })),
    ...workflowGroups.map((group) => ({ kind: 'workflow' as const, group })),
  ].sort(compareConversationRecency);
}

function workflowIdentity(input: SidebarPartitionWorkflowGroup): ConversationWorkspaceIdentity {
  const { group, workspaceSession: session } = input;
  const firstSurvivingSegment = group.segments.find((segment) => segment.session)?.session ?? null;
  const durableRootId = group.workflow.root.storedSessionId.trim() || null;
  const recoveredKeyAuthority = group.rootSession
    ? null
    : {
        profile: profileOf(group.workflow.root.profile),
        id: durableRootId ?? firstSurvivingSegment?.id ?? group.workflow.workflowId,
      };
  return {
    profile: profileOf(session.oriaCoreProfile ?? group.workflow.root.profile),
    projectId: session?.projectId ?? group.projectId,
    rootPath: session?.workspaceRoot ?? null,
    workspaceKind: session.workspaceKind,
    fallbackId:
      group.rootSession?.id ??
      durableRootId ??
      firstSurvivingSegment?.id ??
      group.workflow.workflowId,
    fallbackName: group.workflow.title,
    recoveredKeyAuthority,
  };
}

function sessionIdentity(session: AuthoritativeSidebarSession): ConversationWorkspaceIdentity {
  return {
    profile: profileOf(session.oriaCoreProfile),
    projectId: session.projectId ?? null,
    rootPath: session.workspaceRoot ?? null,
    workspaceKind: session.workspaceKind,
    fallbackId: session.id,
    fallbackName: session.title,
    recoveredKeyAuthority: null,
  };
}

function projectMatchesProfile(project: ProjectItem, profile: string | null): boolean {
  return profileOf(project.profile) === profile;
}

function projectBindingKey(profile: string | null, projectId: string): string {
  return `${profile ?? ''}\0${projectId}`;
}

function projectOriaCoreBindings(
  project: ProjectItem
): ProjectWithOriaCoreBindings['bindings'] | null {
  const bindings = (project as ProjectWithOriaCoreBindings).bindings;
  return Array.isArray(bindings) ? bindings : null;
}

function wrappedOriaCoreProjectId(profile: string | null, projectId: string): string {
  return `oria-core-project:${profile ?? 'launch'}:${encodeURIComponent(projectId)}`;
}

function resolvePersistedProject(
  identity: ConversationWorkspaceIdentity,
  projects: readonly ProjectItem[]
): ProjectItem | null {
  if (identity.workspaceKind !== 'project') return null;

  if (identity.projectId) {
    const bindingKey = projectBindingKey(identity.profile, identity.projectId);
    const byExactBinding = projects.find((project) => {
      const bindings = projectOriaCoreBindings(project);
      return bindings?.some(
        (binding) =>
          projectBindingKey(binding.profile, binding.projectId) === bindingKey ||
          (binding.profile === identity.profile &&
            wrappedOriaCoreProjectId(binding.profile, binding.projectId) === identity.projectId)
      );
    });
    if (byExactBinding) return byExactBinding;

    const byLegacyId = projects.find(
      (project) =>
        projectOriaCoreBindings(project) === null &&
        projectMatchesProfile(project, identity.profile) &&
        (project.id === identity.projectId || project.oriaCoreProjectId === identity.projectId)
    );
    if (byLegacyId) return byLegacyId;
  }

  const normalizedRoot = normalizeWorkspaceRoot(identity.rootPath);
  if (!normalizedRoot) return null;
  return (
    projects.find((project) => normalizeWorkspaceRoot(project.rootPath) === normalizedRoot) ?? null
  );
}

function recoveredName(identity: ConversationWorkspaceIdentity): string {
  const normalizedRoot = identity.rootPath?.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const folderName = normalizedRoot?.split('/').filter(Boolean).pop();
  return folderName || identity.projectId || identity.fallbackName;
}

function recoveredKey(identity: ConversationWorkspaceIdentity): string {
  const keyProfile = identity.recoveredKeyAuthority
    ? identity.recoveredKeyAuthority.profile
    : identity.profile;
  return `recovered:${keyProfile ?? 'default'}:${
    identity.recoveredKeyAuthority?.id ??
    identity.projectId ??
    normalizeWorkspaceRoot(identity.rootPath) ??
    identity.fallbackId
  }`;
}

function groupLatestTime(
  group: SidebarProjectGroup,
  projectById: ReadonlyMap<string, ProjectItem>
) {
  const latestConversation = group.items[0];
  if (latestConversation) return conversationItemUpdatedAt(latestConversation).getTime();
  const project = group.projectId ? projectById.get(group.projectId) : undefined;
  return (project?.lastOpenedAt ?? project?.updatedAt ?? new Date(0)).getTime();
}

export function partitionSidebarConversations(input: {
  sessions: AuthoritativeSidebarSession[];
  workflowGroups: SidebarPartitionWorkflowGroup[];
  projects: ProjectItem[];
}): {
  pinnedSessions: ChatSession[];
  pinnedWorkflowGroups: SidebarWorkflowGroup[];
  projectGroups: SidebarProjectGroup[];
  recentSessions: ChatSession[];
  recentWorkflowGroups: SidebarWorkflowGroup[];
} {
  const pinnedSessions = input.sessions.filter((session) => session.pinned === true);
  const remainingSessions = input.sessions.filter((session) => session.pinned !== true);
  const pinnedWorkflowInputs = input.workflowGroups.filter(
    ({ group }) => group.rootSession?.pinned === true
  );
  const remainingWorkflowInputs = input.workflowGroups.filter(
    ({ group }) => group.rootSession?.pinned !== true
  );
  const pinnedWorkflowGroups = pinnedWorkflowInputs.map(({ group }) => group);

  const recentSessions = remainingSessions.filter(
    (session) => session.workspaceKind === 'projectless'
  );
  const projectSessions = remainingSessions.filter(
    (session) => session.workspaceKind === 'project'
  );
  const recentWorkflowInputs = remainingWorkflowInputs.filter(
    (group) => workflowIdentity(group).workspaceKind === 'projectless'
  );
  const projectWorkflowInputs = remainingWorkflowInputs.filter(
    (group) => workflowIdentity(group).workspaceKind === 'project'
  );
  const recentWorkflowGroups = recentWorkflowInputs.map(({ group }) => group);

  const projectById = new Map(input.projects.map((project) => [project.id, project] as const));
  const persistedGroups = new Map<string, SidebarProjectGroup>(
    input.projects.map((project) => [
      project.id,
      {
        key: project.id,
        projectId: project.id,
        name: project.name,
        rootPath: project.rootPath,
        profile: profileOf(project.profile),
        source: 'persisted',
        canRestore: false,
        sessions: [],
        workflowGroups: [],
        items: [],
      },
    ])
  );
  const recoveredGroups = new Map<string, SidebarProjectGroup>();

  const groupFor = (identity: ConversationWorkspaceIdentity): SidebarProjectGroup => {
    const project = resolvePersistedProject(identity, input.projects);
    if (project) return persistedGroups.get(project.id)!;

    const key = recoveredKey(identity);
    const existing = recoveredGroups.get(key);
    if (existing) return existing;
    const group: SidebarProjectGroup = {
      key,
      projectId: identity.projectId,
      name: recoveredName(identity),
      rootPath: identity.rootPath,
      profile: identity.profile,
      source: 'recovered',
      canRestore: normalizeWorkspaceRoot(identity.rootPath) !== null,
      sessions: [],
      workflowGroups: [],
      items: [],
    };
    recoveredGroups.set(key, group);
    return group;
  };

  for (const session of projectSessions) {
    groupFor(sessionIdentity(session)).sessions.push(session);
  }
  for (const workflowInput of projectWorkflowInputs) {
    groupFor(workflowIdentity(workflowInput)).workflowGroups.push(workflowInput.group);
  }

  const projectGroups = [...persistedGroups.values(), ...recoveredGroups.values()]
    .map((group) => ({
      ...group,
      items: buildConversationItems(group.sessions, group.workflowGroups),
    }))
    .sort(
      (left, right) =>
        groupLatestTime(right, projectById) - groupLatestTime(left, projectById) ||
        left.key.localeCompare(right.key)
    );

  return {
    pinnedSessions,
    pinnedWorkflowGroups,
    projectGroups,
    recentSessions,
    recentWorkflowGroups,
  };
}
