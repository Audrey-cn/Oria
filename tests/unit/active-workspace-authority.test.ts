import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import { resolveActiveWorkspace } from '../../src/modules/chat-shell/model/activeWorkspace';
import {
  SessionWorkspaceAuthority,
  type SessionWorkspaceAuthorityStore,
} from '../../electron/modules/workspace-authority/service';
import type { ManagedWorktreeBinding } from '../../electron/modules/worktree/types';
import { WorktreeTaskGate } from '../../electron/modules/worktree/task-gate';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'session-1',
    title: 'Task',
    description: '',
    updatedAt: new Date('2026-07-29T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    projectId: 'project-1',
    workspaceKind: 'project',
    workspaceRoot: '/managed/worktrees/task-1',
    worktreeBindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
    ...overrides,
  };
}

function project(overrides: Partial<ProjectItem> = {}): ProjectItem {
  return {
    id: 'project-1',
    name: 'New CC',
    rootPath: '/repo/main',
    description: '',
    createdAt: new Date('2026-07-29T00:00:00.000Z'),
    updatedAt: new Date('2026-07-29T00:00:00.000Z'),
    ...overrides,
  };
}

describe('active workspace projection', () => {
  it('projects the active session worktree root without changing the main project identity', () => {
    const result = resolveActiveWorkspace({
      session: session(),
      selectedProject: project(),
    });

    expect(result).toMatchObject({
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot: '/managed/worktrees/task-1',
      worktreeBindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
      project: {
        id: 'project-1',
        name: 'New CC',
        rootPath: '/managed/worktrees/task-1',
      },
    });
  });

  it('falls back to the selected project only for a legacy project session without its own root', () => {
    const result = resolveActiveWorkspace({
      session: session({ workspaceRoot: undefined, worktreeBindingId: undefined }),
      selectedProject: project(),
    });

    expect(result.workspaceRoot).toBe('/repo/main');
    expect(result.project?.rootPath).toBe('/repo/main');
    expect(result.projectId).toBe('project-1');
  });

  it('does not attach a selected project root to a projectless session', () => {
    const result = resolveActiveWorkspace({
      session: session({
        projectId: undefined,
        workspaceRoot: undefined,
        workspaceKind: 'projectless',
        worktreeBindingId: undefined,
      }),
      selectedProject: project(),
    });

    expect(result.workspaceRoot).toBeUndefined();
    expect(result.project).toBeUndefined();
  });
});

function binding(overrides: Partial<ManagedWorktreeBinding> = {}): ManagedWorktreeBinding {
  return {
    id: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
    repoRoot: '/repo/main',
    gitCommonDir: '/repo/main/.git',
    worktreeRoot: '/managed/worktrees/task-1',
    branch: 'newcc/task-1',
    baseRef: 'HEAD',
    baseHead: 'a'.repeat(40),
    head: 'a'.repeat(40),
    state: 'ready',
    createdAt: '2026-07-29T00:00:00.000Z',
    updatedAt: '2026-07-29T00:00:00.000Z',
    ...overrides,
  };
}

async function makeWorkspacePair() {
  const mainRoot = await mkdtemp(path.join(tmpdir(), 'newcc-main-workspace-'));
  const worktreeRoot = await mkdtemp(path.join(tmpdir(), 'newcc-managed-worktree-'));
  tempDirs.push(mainRoot, worktreeRoot);
  return { mainRoot: await realpath(mainRoot), worktreeRoot: await realpath(worktreeRoot) };
}

function createStore(values: {
  session: Awaited<ReturnType<SessionWorkspaceAuthorityStore['getSessionById']>>;
  projects?: Awaited<ReturnType<SessionWorkspaceAuthorityStore['getAllProjects']>>;
}): SessionWorkspaceAuthorityStore {
  return {
    getSessionById: vi.fn(async () => values.session),
    getAllProjects: vi.fn(async () => values.projects ?? []),
  };
}

function databaseProject(id: string, rootPath: string) {
  return {
    id,
    name: id,
    root_path: rootPath,
    description: '',
    created_at: '2026-07-29T00:00:00.000Z',
    updated_at: '2026-07-29T00:00:00.000Z',
  };
}

describe('persisted session workspace authority', () => {
  it('rejects a durable removing receipt before returning a managed workspace', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const authority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: worktreeBinding.id,
        },
        projects: [databaseProject('project-1', mainRoot)],
      }),
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
      taskGate: new WorktreeTaskGate(),
      isManagedWorktreeRemoving: vi.fn(async () => true),
    });

    await expect(authority.acquireStartupLease('session-1')).rejects.toThrow(/removing/i);
  });

  it('cannot acquire a startup lease when deletion closes the gate during resolution', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const gate = new WorktreeTaskGate();
    let releaseRemovingRead!: () => void;
    const removingReadMayFinish = new Promise<void>((resolve) => {
      releaseRemovingRead = resolve;
    });
    let removingReadStarted!: () => void;
    const removingReadDidStart = new Promise<void>((resolve) => {
      removingReadStarted = resolve;
    });
    const authority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: worktreeBinding.id,
        },
        projects: [databaseProject('project-1', mainRoot)],
      }),
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
      taskGate: gate,
      isManagedWorktreeRemoving: vi.fn(async () => {
        removingReadStarted();
        await removingReadMayFinish;
        return false;
      }),
    });

    const startup = authority.acquireStartupLease('session-1');
    await removingReadDidStart;
    const removal = gate.beginRemoval(worktreeBinding.id);
    releaseRemovingRead();

    await expect(startup).rejects.toThrow(/removing/i);
    removal.rollback();
  });

  it('allows a persisted normal project root and never accepts a renderer path', async () => {
    const { mainRoot } = await makeWorkspacePair();
    const authority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: mainRoot,
        },
        projects: [
          {
            id: 'project-1',
            name: 'New CC',
            root_path: mainRoot,
            description: '',
            created_at: '2026-07-29T00:00:00.000Z',
            updated_at: '2026-07-29T00:00:00.000Z',
          },
        ],
      }),
      listManagedWorktrees: vi.fn(async () => []),
    });

    await expect(authority.resolve('session-1')).resolves.toMatchObject({
      sessionId: 'session-1',
      projectId: 'project-1',
      workspaceRoot: mainRoot,
    });
  });

  it('accepts only the binding root persisted for a ready or dirty managed worktree', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot, state: 'dirty' });
    const authority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: worktreeBinding.id,
        },
        projects: [databaseProject('project-1', mainRoot)],
      }),
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
    });

    await expect(authority.resolve('session-1')).resolves.toMatchObject({
      workspaceRoot: worktreeRoot,
      worktreeBindingId: worktreeBinding.id,
    });
  });

  it('validates an inherited subagent root through its root-task binding without giving it ownership', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const getSessionById = vi.fn(async (sessionId: string) =>
      sessionId === 'subagent-1'
        ? {
            id: 'subagent-1',
            title: 'Worker',
            description: '',
            updated_at: '2026-07-29T00:00:00.000Z',
            mode: 'act',
            project_id: 'project-1',
            workspace_kind: 'project',
            workspace_root: worktreeRoot,
            worktree_binding_id: null,
            session_kind: 'subagent',
            parent_session_id: 'session-1',
          }
        : {
            id: 'session-1',
            title: 'Task',
            description: '',
            updated_at: '2026-07-29T00:00:00.000Z',
            mode: 'act',
            project_id: 'project-1',
            workspace_kind: 'project',
            workspace_root: worktreeRoot,
            worktree_binding_id: worktreeBinding.id,
            session_kind: 'root',
          }
    );
    const authority = new SessionWorkspaceAuthority({
      store: {
        getSessionById,
        getAllProjects: vi.fn(async () => [databaseProject('project-1', mainRoot)]),
      },
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
    });

    await expect(authority.resolve('subagent-1')).resolves.toMatchObject({
      sessionId: 'subagent-1',
      workspaceRoot: worktreeRoot,
      inheritedFromSessionId: 'session-1',
      worktreeBindingId: worktreeBinding.id,
    });
  });

  it('resolves a nested subagent through direct parents to the bounded root authority', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const sessions = new Map([
      [
        'root-session',
        {
          id: 'root-session',
          title: 'Root',
          description: '',
          updated_at: '2026-08-04T00:00:00.000Z',
          mode: 'agent',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: worktreeBinding.id,
          session_kind: 'root',
          parent_session_id: null,
        },
      ],
      [
        'child-session',
        {
          id: 'child-session',
          title: 'Child',
          description: '',
          updated_at: '2026-08-04T00:00:00.000Z',
          mode: 'agent',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: null,
          session_kind: 'subagent',
          parent_session_id: 'root-session',
        },
      ],
      [
        'grandchild-session',
        {
          id: 'grandchild-session',
          title: 'Grandchild',
          description: '',
          updated_at: '2026-08-04T00:00:00.000Z',
          mode: 'agent',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: null,
          session_kind: 'subagent',
          parent_session_id: 'child-session',
        },
      ],
    ]);
    const authority = new SessionWorkspaceAuthority({
      store: {
        getSessionById: vi.fn(async (sessionId) => sessions.get(sessionId)),
        getAllProjects: vi.fn(async () => [databaseProject('project-1', mainRoot)]),
      },
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
    });

    await expect(authority.resolve('grandchild-session')).resolves.toMatchObject({
      sessionId: 'grandchild-session',
      projectId: 'project-1',
      workspaceRoot: worktreeRoot,
      worktreeBindingId: worktreeBinding.id,
      inheritedFromSessionId: 'root-session',
    });
    expect(sessions.get('grandchild-session')?.parent_session_id).toBe('child-session');
  });

  it.each([
    ['project', { project_id: 'project-2' }, /project does not match/i],
    ['workspace', { workspace_root: '__MAIN_ROOT__' }, /workspace root does not match/i],
  ] as const)(
    'rejects a nested subagent whose direct parent has a different %s',
    async (_label, patch, expected) => {
      const { mainRoot, worktreeRoot } = await makeWorkspacePair();
      const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
      const root = {
        id: 'root-session',
        title: 'Root',
        description: '',
        updated_at: '2026-08-04T00:00:00.000Z',
        mode: 'agent',
        project_id: 'project-1',
        workspace_kind: 'project',
        workspace_root: worktreeRoot,
        worktree_binding_id: worktreeBinding.id,
        session_kind: 'root',
        parent_session_id: null,
      };
      const parent = {
        ...root,
        id: 'child-session',
        title: 'Child',
        worktree_binding_id: null,
        session_kind: 'subagent',
        parent_session_id: 'root-session',
        ...patch,
        ...('workspace_root' in patch && patch.workspace_root === '__MAIN_ROOT__'
          ? { workspace_root: mainRoot }
          : {}),
      };
      const grandchild = {
        ...root,
        id: 'grandchild-session',
        title: 'Grandchild',
        worktree_binding_id: null,
        session_kind: 'subagent',
        parent_session_id: 'child-session',
      };
      const sessions = new Map([
        [root.id, root],
        [parent.id, parent],
        [grandchild.id, grandchild],
      ]);
      const authority = new SessionWorkspaceAuthority({
        store: {
          getSessionById: vi.fn(async (sessionId) => sessions.get(sessionId)),
          getAllProjects: vi.fn(async () => [databaseProject('project-1', mainRoot)]),
        },
        listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
      });

      await expect(authority.resolve('grandchild-session')).rejects.toThrow(expected);
    }
  );

  it('rejects cyclic and over-depth subagent ancestry before reaching a root', async () => {
    const { worktreeRoot } = await makeWorkspacePair();
    const base = {
      title: 'Subagent',
      description: '',
      updated_at: '2026-08-04T00:00:00.000Z',
      mode: 'agent',
      project_id: 'project-1',
      workspace_kind: 'project',
      workspace_root: worktreeRoot,
      worktree_binding_id: null,
      session_kind: 'subagent',
    };
    const cyclic = new Map([
      ['cycle-a', { ...base, id: 'cycle-a', parent_session_id: 'cycle-b' }],
      ['cycle-b', { ...base, id: 'cycle-b', parent_session_id: 'cycle-a' }],
    ]);
    const cycleAuthority = new SessionWorkspaceAuthority({
      store: {
        getSessionById: vi.fn(async (sessionId) => cyclic.get(sessionId)),
        getAllProjects: vi.fn(async () => []),
      },
      listManagedWorktrees: vi.fn(async () => []),
    });
    await expect(cycleAuthority.resolve('cycle-a')).rejects.toThrow(/cycle/i);

    const deep = new Map(
      Array.from({ length: 35 }, (_, index) => [
        `deep-${index}`,
        {
          ...base,
          id: `deep-${index}`,
          parent_session_id: index === 34 ? null : `deep-${index + 1}`,
        },
      ])
    );
    const depthAuthority = new SessionWorkspaceAuthority({
      store: {
        getSessionById: vi.fn(async (sessionId) => deep.get(sessionId)),
        getAllProjects: vi.fn(async () => []),
      },
      listManagedWorktrees: vi.fn(async () => []),
    });
    await expect(depthAuthority.resolve('deep-0')).rejects.toThrow(/maximum depth/i);
  });

  it('rejects a binding from a different persisted project repository', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const foreignRoot = await realpath(
      await mkdtemp(path.join(tmpdir(), 'newcc-foreign-project-'))
    );
    tempDirs.push(foreignRoot);
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const authority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-foreign',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: worktreeBinding.id,
        },
        projects: [databaseProject('project-foreign', foreignRoot)],
      }),
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
    });

    await expect(authority.resolve('session-1')).rejects.toThrow(
      'Managed worktree repository does not match the persisted project.'
    );
  });

  it.each([
    {
      label: 'non-root parent',
      parentPatch: { session_kind: 'subagent' },
      expected: 'Subagent workspace ancestry did not reach a root task.',
    },
    {
      label: 'different parent root',
      parentPatch: { workspace_root: '__MAIN_ROOT__' },
      expected: 'Subagent workspace root does not match its root task.',
    },
    {
      label: 'different parent project',
      parentPatch: { project_id: 'project-2' },
      expected: 'Subagent project does not match its root task.',
    },
  ])('rejects corrupt inherited binding metadata: $label', async ({ parentPatch, expected }) => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const child = {
      id: 'subagent-1',
      title: 'Worker',
      description: '',
      updated_at: '2026-07-29T00:00:00.000Z',
      mode: 'act',
      project_id: 'project-1',
      workspace_kind: 'project',
      workspace_root: worktreeRoot,
      worktree_binding_id: null,
      session_kind: 'subagent',
      parent_session_id: 'session-1',
    };
    const parent = {
      id: 'session-1',
      title: 'Task',
      description: '',
      updated_at: '2026-07-29T00:00:00.000Z',
      mode: 'act',
      project_id: 'project-1',
      workspace_kind: 'project',
      workspace_root: worktreeRoot,
      worktree_binding_id: worktreeBinding.id,
      session_kind: 'root',
      ...parentPatch,
      ...('workspace_root' in parentPatch && parentPatch.workspace_root === '__MAIN_ROOT__'
        ? { workspace_root: mainRoot }
        : {}),
    };
    const authority = new SessionWorkspaceAuthority({
      store: {
        getSessionById: vi.fn(async (sessionId: string) =>
          sessionId === 'subagent-1' ? child : parent
        ),
        getAllProjects: vi.fn(async () => []),
      },
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
    });

    await expect(authority.resolve('subagent-1')).rejects.toThrow(expected);
  });

  it.each(['missing', 'orphaned'] as const)(
    'rejects a managed worktree whose binding is %s',
    async (state) => {
      const { mainRoot, worktreeRoot } = await makeWorkspacePair();
      const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot, state });
      const authority = new SessionWorkspaceAuthority({
        store: createStore({
          session: {
            id: 'session-1',
            title: 'Task',
            description: '',
            updated_at: '2026-07-29T00:00:00.000Z',
            mode: 'act',
            project_id: 'project-1',
            workspace_kind: 'project',
            workspace_root: worktreeRoot,
            worktree_binding_id: worktreeBinding.id,
          },
        }),
        listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
      });

      await expect(authority.resolve('session-1')).rejects.toThrow(`Managed worktree is ${state}.`);
    }
  );

  it('rejects a missing binding and a persisted root mismatch', async () => {
    const { mainRoot, worktreeRoot } = await makeWorkspacePair();
    const worktreeBinding = binding({ repoRoot: mainRoot, worktreeRoot });
    const missingAuthority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: worktreeRoot,
          worktree_binding_id: worktreeBinding.id,
        },
        projects: [databaseProject('project-1', mainRoot)],
      }),
      listManagedWorktrees: vi.fn(async () => []),
    });
    await expect(missingAuthority.resolve('session-1')).rejects.toThrow(
      'Managed worktree binding was not found.'
    );

    const mismatchAuthority = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          project_id: 'project-1',
          workspace_kind: 'project',
          workspace_root: mainRoot,
          worktree_binding_id: worktreeBinding.id,
        },
        projects: [databaseProject('project-1', mainRoot)],
      }),
      listManagedWorktrees: vi.fn(async () => [worktreeBinding]),
    });
    await expect(mismatchAuthority.resolve('session-1')).rejects.toThrow(
      'Managed worktree root does not match the persisted session.'
    );
  });

  it('rejects an unknown session and clears authority for projectless sessions', async () => {
    const unknown = new SessionWorkspaceAuthority({
      store: createStore({ session: undefined }),
      listManagedWorktrees: vi.fn(async () => []),
    });
    await expect(unknown.resolve('session-1')).rejects.toThrow('Session was not found.');

    const projectless = new SessionWorkspaceAuthority({
      store: createStore({
        session: {
          id: 'session-1',
          title: 'Task',
          description: '',
          updated_at: '2026-07-29T00:00:00.000Z',
          mode: 'act',
          workspace_kind: 'projectless',
          workspace_root: null,
        },
      }),
      listManagedWorktrees: vi.fn(async () => []),
    });
    await expect(projectless.resolve('session-1')).resolves.toEqual({
      sessionId: 'session-1',
      workspaceKind: 'projectless',
    });
  });
});
