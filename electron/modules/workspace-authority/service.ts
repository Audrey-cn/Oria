import { realpath } from 'node:fs/promises';
import type { ChatSessionDB, ProjectDB } from '../../services/database-types';
import { pathsReferToSameLocation } from '../../shared/path-identity';
import type { ManagedWorktreeBinding } from '../worktree/types';
import type { WorktreeTaskGate, WorktreeTaskReadLease } from '../worktree/task-gate';

export interface SessionWorkspaceAuthorityStore {
  getSessionById(sessionId: string): Promise<ChatSessionDB | undefined>;
  getAllProjects(): Promise<ProjectDB[]>;
}

export interface ResolvedSessionWorkspace {
  sessionId: string;
  projectId?: string;
  workspaceKind: 'project' | 'projectless';
  workspaceRoot?: string;
  worktreeBindingId?: string;
  inheritedFromSessionId?: string;
}

export interface SessionWorkspaceStartupLease {
  workspace: ResolvedSessionWorkspace;
  release(): void;
}

export interface SessionWorkspaceAuthorityOptions {
  store: SessionWorkspaceAuthorityStore;
  listManagedWorktrees: () => Promise<ManagedWorktreeBinding[]>;
  taskGate?: Pick<WorktreeTaskGate, 'acquireRead'>;
  isManagedWorktreeRemoving?: (bindingId: string) => Promise<boolean>;
}

function normalizedWorkspaceKind(session: ChatSessionDB): 'project' | 'projectless' {
  return session.workspace_kind === 'project' ? 'project' : 'projectless';
}

async function canonicalPath(candidate: string, missingMessage: string): Promise<string> {
  try {
    return await realpath(candidate);
  } catch {
    throw new Error(missingMessage);
  }
}

const MAX_SUBAGENT_ANCESTRY_DEPTH = 32;

export class SessionWorkspaceAuthority {
  private readonly store: SessionWorkspaceAuthorityStore;
  private readonly listManagedWorktrees: () => Promise<ManagedWorktreeBinding[]>;
  private readonly taskGate?: Pick<WorktreeTaskGate, 'acquireRead'>;
  private readonly isManagedWorktreeRemoving?: (bindingId: string) => Promise<boolean>;

  constructor(options: SessionWorkspaceAuthorityOptions) {
    this.store = options.store;
    this.listManagedWorktrees = options.listManagedWorktrees;
    this.taskGate = options.taskGate;
    this.isManagedWorktreeRemoving = options.isManagedWorktreeRemoving;
  }

  async acquireStartupLease(sessionId: string): Promise<SessionWorkspaceStartupLease> {
    const workspace = await this.resolve(sessionId);
    const bindingId = workspace.worktreeBindingId;
    if (!bindingId) return { workspace, release: () => undefined };

    let readLease: WorktreeTaskReadLease | undefined;
    try {
      readLease = this.taskGate?.acquireRead(bindingId);
      if (await this.isManagedWorktreeRemoving?.(bindingId)) {
        throw new Error('Managed worktree is removing.');
      }
      return {
        workspace,
        release: () => readLease?.release(),
      };
    } catch (error) {
      readLease?.release();
      throw error;
    }
  }

  async resolve(sessionId: string): Promise<ResolvedSessionWorkspace> {
    const session = await this.store.getSessionById(sessionId);
    if (!session) throw new Error('Session was not found.');

    const workspaceKind = normalizedWorkspaceKind(session);
    if (workspaceKind === 'projectless') {
      if (session.workspace_root || session.worktree_binding_id) {
        throw new Error('Projectless session cannot hold a workspace root.');
      }
      return { sessionId, workspaceKind };
    }

    const persistedRoot = session.workspace_root?.trim();
    if (!persistedRoot) throw new Error('Project session has no persisted workspace root.');

    let bindingId = session.worktree_binding_id?.trim() || undefined;
    let inheritedFromSessionId: string | undefined;
    let canonicalInheritedRoot: string | undefined;
    if (!bindingId && session.session_kind === 'subagent' && session.parent_session_id) {
      const visitedSessionIds = new Set([session.id]);
      let currentSession = session;
      let currentRoot = await canonicalPath(
        persistedRoot,
        'Persisted subagent workspace is missing.'
      );
      let parentSessionId: string | null | undefined = session.parent_session_id;
      let ancestryDepth = 0;

      while (parentSessionId) {
        ancestryDepth += 1;
        if (ancestryDepth > MAX_SUBAGENT_ANCESTRY_DEPTH) {
          throw new Error('Subagent workspace ancestry exceeds the maximum depth.');
        }
        if (visitedSessionIds.has(parentSessionId)) {
          throw new Error('Subagent workspace ancestry contains a cycle.');
        }
        visitedSessionIds.add(parentSessionId);

        const parentSession = await this.store.getSessionById(parentSessionId);
        if (!parentSession) throw new Error('Subagent workspace parent was not found.');
        if (normalizedWorkspaceKind(parentSession) !== 'project') {
          throw new Error('Subagent workspace parent is not project-bound.');
        }
        if (parentSession.project_id !== currentSession.project_id) {
          throw new Error('Subagent project does not match its root task.');
        }
        const parentPersistedRoot = parentSession.workspace_root?.trim();
        if (!parentPersistedRoot) {
          throw new Error(
            parentSession.session_kind === 'root'
              ? 'Subagent root task has no persisted workspace root.'
              : 'Subagent workspace parent has no persisted workspace root.'
          );
        }
        const parentRoot = await canonicalPath(
          parentPersistedRoot,
          parentSession.session_kind === 'root'
            ? 'Persisted root-task workspace is missing.'
            : 'Persisted subagent parent workspace is missing.'
        );
        if (!pathsReferToSameLocation(currentRoot, parentRoot)) {
          throw new Error('Subagent workspace root does not match its root task.');
        }

        if (parentSession.session_kind === 'root') {
          canonicalInheritedRoot = currentRoot;
          bindingId = parentSession.worktree_binding_id?.trim() || undefined;
          if (bindingId) inheritedFromSessionId = parentSession.id;
          break;
        }
        if (parentSession.session_kind !== 'subagent' || !parentSession.parent_session_id) {
          throw new Error('Subagent workspace ancestry did not reach a root task.');
        }

        currentSession = parentSession;
        currentRoot = parentRoot;
        parentSessionId = parentSession.parent_session_id;
      }

      if (!canonicalInheritedRoot) {
        throw new Error('Subagent workspace ancestry did not reach a root task.');
      }
    }

    if (bindingId) {
      if (await this.isManagedWorktreeRemoving?.(bindingId)) {
        throw new Error('Managed worktree is removing.');
      }
      const binding = (await this.listManagedWorktrees()).find(
        (candidate) => candidate.id === bindingId
      );
      if (!binding) throw new Error('Managed worktree binding was not found.');
      if (binding.state === 'missing' || binding.state === 'orphaned') {
        throw new Error(`Managed worktree is ${binding.state}.`);
      }
      if (binding.state !== 'ready' && binding.state !== 'dirty') {
        throw new Error(`Managed worktree is ${binding.state}.`);
      }
      const projectId = session.project_id?.trim();
      if (!projectId) throw new Error('Managed worktree task has no persisted project.');
      const project = (await this.store.getAllProjects()).find(
        (candidate) => candidate.id === projectId
      );
      if (!project) throw new Error('Persisted project was not found.');
      const [projectRoot, bindingRepoRoot] = await Promise.all([
        canonicalPath(project.root_path, 'Persisted project root is missing.'),
        canonicalPath(binding.repoRoot, 'Managed worktree repository is missing.'),
      ]);
      if (!pathsReferToSameLocation(projectRoot, bindingRepoRoot)) {
        throw new Error('Managed worktree repository does not match the persisted project.');
      }
      const [workspaceRoot, bindingRoot] = await Promise.all([
        canonicalInheritedRoot ??
          canonicalPath(persistedRoot, 'Persisted session workspace is missing.'),
        canonicalPath(binding.worktreeRoot, 'Managed worktree is missing.'),
      ]);
      if (!pathsReferToSameLocation(workspaceRoot, bindingRoot)) {
        throw new Error('Managed worktree root does not match the persisted session.');
      }
      return {
        sessionId,
        ...(session.project_id ? { projectId: session.project_id } : {}),
        workspaceKind,
        workspaceRoot,
        worktreeBindingId: binding.id,
        ...(inheritedFromSessionId ? { inheritedFromSessionId } : {}),
      };
    }

    const workspaceRoot = await canonicalPath(
      persistedRoot,
      'Persisted project workspace is missing.'
    );
    const projects = await this.store.getAllProjects();
    const project = session.project_id
      ? projects.find((candidate) => candidate.id === session.project_id)
      : projects.find((candidate) => pathsReferToSameLocation(candidate.root_path, persistedRoot));
    if (!project) throw new Error('Persisted project was not found.');
    const projectRoot = await canonicalPath(
      project.root_path,
      'Persisted project root is missing.'
    );
    if (!pathsReferToSameLocation(projectRoot, workspaceRoot)) {
      throw new Error('Session workspace does not match its persisted project root.');
    }

    return {
      sessionId,
      projectId: project.id,
      workspaceKind,
      workspaceRoot,
    };
  }
}
