import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import {
  buildManagedWorktreeBranchName,
  createManagedWorktreeTask,
  deleteManagedWorktreeTask,
  type ManagedWorktreeBindingSnapshot,
  type ManagedWorktreeRendererApi,
} from '../../src/modules/chat-shell/hooks/useManagedWorktreeTasks';
import {
  canDuplicateSession,
  fallbackWorkspaceAfterArchive,
  workspaceSessionFields,
} from '../../src/modules/chat-shell/hooks/useSessionMutations';

type WorktreeLifecycleModule = {
  buildManagedWorktreeBranchName: (seed: string) => string;
  createManagedWorktreeTask: (...args: never[]) => Promise<unknown>;
  deleteManagedWorktreeTask: (...args: never[]) => Promise<unknown>;
  useManagedWorktreeTasks: (...args: never[]) => unknown;
};

const project: ProjectItem = {
  id: 'project-main',
  name: 'New CC',
  rootPath: '/repo/new-cc',
  description: '',
  createdAt: new Date('2026-07-29T00:00:00Z'),
  updatedAt: new Date('2026-07-29T00:00:00Z'),
};

const readyBinding: ManagedWorktreeBindingSnapshot = {
  id: 'binding-1',
  worktreeRoot: '/managed/binding-1',
  branch: 'newcc/task-abc12345',
  state: 'ready',
};

function worktreeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'session-worktree',
    title: 'Worktree task',
    description: '',
    updatedAt: new Date('2026-07-29T00:00:00Z'),
    messages: [],
    mode: 'act',
    projectId: project.id,
    workspaceKind: 'project',
    workspaceRoot: readyBinding.worktreeRoot,
    worktreeBindingId: readyBinding.id,
    ...overrides,
  };
}

function createApi(
  overrides: Partial<ManagedWorktreeRendererApi> = {}
): ManagedWorktreeRendererApi {
  return {
    beginCreate: vi.fn(async () => ({
      ok: true,
      creationId: 'creation-1',
      binding: readyBinding,
    })),
    finalizeCreate: vi.fn(async ({ sessionId }) => ({ ok: true, sessionId })),
    abortCreate: vi.fn(async () => ({ ok: true, worktreeRemoved: true })),
    deleteTask: vi.fn(async (sessionId) => ({
      ok: true,
      sessionId,
      worktreeRemoved: true,
    })),
    retryTaskRecordCleanup: vi.fn(async (sessionId) => ({
      ok: true,
      sessionId,
      worktreeRemoved: true,
    })),
    reconcileTasks: vi.fn(async () => ({ ok: true, bindings: [readyBinding] })),
    ...overrides,
  };
}

describe('managed worktree task lifecycle', () => {
  it('has a dedicated renderer orchestration boundary', () => {
    expect(
      existsSync(resolve(process.cwd(), 'src/modules/chat-shell/hooks/useManagedWorktreeTasks.ts'))
    ).toBe(true);
  });

  it('exposes focused create, delete, branch, and hook contracts', async () => {
    const lifecycle =
      (await import('../../src/modules/chat-shell/hooks/useManagedWorktreeTasks')) as unknown as Partial<WorktreeLifecycleModule>;

    expect(lifecycle.buildManagedWorktreeBranchName).toBeTypeOf('function');
    expect(lifecycle.createManagedWorktreeTask).toBeTypeOf('function');
    expect(lifecycle.deleteManagedWorktreeTask).toBeTypeOf('function');
    expect(lifecycle.useManagedWorktreeTasks).toBeTypeOf('function');
  });

  it('creates a stable valid branch suffix from a short operation id', () => {
    expect(buildManagedWorktreeBranchName('  AB_cd.12/3456789  ')).toBe('oria/task-abcd1234');
    expect(buildManagedWorktreeBranchName('___')).toBe('oria/task-task');
  });

  it('keeps the managed binding only on a root project workspace assignment', () => {
    expect(
      workspaceSessionFields({
        projectId: project.id,
        workspaceRoot: readyBinding.worktreeRoot,
        workspaceKind: 'project',
        worktreeBindingId: readyBinding.id,
      })
    ).toEqual({
      projectId: project.id,
      workspaceRoot: readyBinding.worktreeRoot,
      workspaceKind: 'project',
      worktreeBindingId: readyBinding.id,
    });

    expect(
      workspaceSessionFields({
        workspaceKind: 'projectless',
        worktreeBindingId: readyBinding.id,
      })
    ).toEqual({
      projectId: undefined,
      workspaceRoot: undefined,
      workspaceKind: 'projectless',
      worktreeBindingId: undefined,
    });
  });

  it('rejects duplication and avoids reusing a worktree for the archive fallback', () => {
    expect(canDuplicateSession(worktreeSession())).toBe(false);
    expect(fallbackWorkspaceAfterArchive(worktreeSession())).toBeUndefined();
    expect(canDuplicateSession(worktreeSession({ worktreeBindingId: undefined }))).toBe(true);
  });

  it('creates through begin, database persistence, and finalize in order', async () => {
    const order: string[] = [];
    const api = createApi({
      beginCreate: vi.fn(async () => {
        order.push('begin');
        return { ok: true, creationId: 'creation-1', binding: readyBinding };
      }),
      finalizeCreate: vi.fn(async ({ sessionId }) => {
        order.push('finalize');
        return { ok: true, sessionId };
      }),
    });
    const createSession = vi.fn(async () => {
      order.push('persist');
      return 'session-worktree';
    });

    await expect(
      createManagedWorktreeTask({
        project,
        api,
        createSession,
        operationId: 'ABC-12345-more',
        inFlightProjectIds: new Set(),
      })
    ).resolves.toEqual({ ok: true, sessionId: 'session-worktree' });

    expect(order).toEqual(['begin', 'persist', 'finalize']);
    expect(api.beginCreate).toHaveBeenCalledWith({
      projectId: project.id,
      baseRef: 'HEAD',
      branchName: 'oria/task-abc12345',
    });
    expect(createSession).toHaveBeenCalledWith({
      projectId: project.id,
      workspaceRoot: readyBinding.worktreeRoot,
      workspaceKind: 'project',
      worktreeBindingId: readyBinding.id,
    });
    expect(api.finalizeCreate).toHaveBeenCalledWith({
      creationId: 'creation-1',
      sessionId: 'session-worktree',
    });
    expect(api.abortCreate).not.toHaveBeenCalled();
  });

  it('aborts the pending creation when database persistence fails', async () => {
    const api = createApi();

    await expect(
      createManagedWorktreeTask({
        project,
        api,
        createSession: vi.fn(async () => ''),
        operationId: 'rollback1',
        inFlightProjectIds: new Set(),
      })
    ).resolves.toMatchObject({ ok: false, reason: 'persist-failed' });

    expect(api.abortCreate).toHaveBeenCalledWith('creation-1');
    expect(api.finalizeCreate).not.toHaveBeenCalled();
  });

  it('reports cleanup failure when abort cannot reclaim a failed persistence', async () => {
    const api = createApi({
      abortCreate: vi.fn(async () => ({
        ok: false,
        reason: 'cleanup-failed',
        error: 'worktree became dirty',
      })),
    });

    await expect(
      createManagedWorktreeTask({
        project,
        api,
        createSession: vi.fn(async () => {
          throw new Error('database unavailable');
        }),
        operationId: 'rollback2',
        inFlightProjectIds: new Set(),
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'cleanup-failed',
      error: 'database unavailable; worktree became dirty',
    });
  });

  it('preserves the persisted task and recovery receipt when finalize fails', async () => {
    const api = createApi({
      finalizeCreate: vi.fn(async () => ({
        ok: false,
        reason: 'claim-missing',
        error: 'journal unavailable',
      })),
    });

    await expect(
      createManagedWorktreeTask({
        project,
        api,
        createSession: vi.fn(async () => 'session-worktree'),
        operationId: 'recover1',
        inFlightProjectIds: new Set(),
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'finalize-failed',
      error: 'journal unavailable',
      sessionId: 'session-worktree',
    });

    expect(api.abortCreate).not.toHaveBeenCalled();
  });

  it('rejects a concurrent create for the same project and releases the guard', async () => {
    let resolveBegin:
      | ((value: { ok: true; creationId: string; binding: ManagedWorktreeBindingSnapshot }) => void)
      | null = null;
    const api = createApi({
      beginCreate: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveBegin = resolve;
          })
      ),
    });
    const inFlightProjectIds = new Set<string>();
    const input = {
      project,
      api,
      createSession: vi.fn(async () => 'session-worktree'),
      operationId: 'guard123',
      inFlightProjectIds,
    };

    const first = createManagedWorktreeTask(input);
    await expect(createManagedWorktreeTask({ ...input, operationId: 'guard456' })).resolves.toEqual(
      { ok: false, reason: 'busy' }
    );
    expect(api.beginCreate).toHaveBeenCalledTimes(1);

    resolveBegin?.({ ok: true, creationId: 'creation-1', binding: readyBinding });
    await expect(first).resolves.toEqual({ ok: true, sessionId: 'session-worktree' });
    expect(inFlightProjectIds.size).toBe(0);
  });

  it('delegates deletion atomically to the main coordinator', async () => {
    const api = createApi();

    await expect(
      deleteManagedWorktreeTask({
        session: worktreeSession(),
        api,
        retryRecordCleanup: false,
        inFlightSessionIds: new Set(),
      })
    ).resolves.toEqual({
      ok: true,
      sessionId: 'session-worktree',
      worktreeRemoved: true,
    });

    expect(api.deleteTask).toHaveBeenCalledWith('session-worktree');
    expect(api.retryTaskRecordCleanup).not.toHaveBeenCalled();
  });

  it('uses the coordinator receipt endpoint for record-only recovery', async () => {
    const api = createApi();

    await expect(
      deleteManagedWorktreeTask({
        session: worktreeSession(),
        api,
        retryRecordCleanup: true,
        inFlightSessionIds: new Set(),
      })
    ).resolves.toEqual({
      ok: true,
      sessionId: 'session-worktree',
      worktreeRemoved: true,
    });

    expect(api.retryTaskRecordCleanup).toHaveBeenCalledWith('session-worktree');
    expect(api.deleteTask).not.toHaveBeenCalled();
  });

  it('preserves coordinator partial-cleanup state for an explicit retry', async () => {
    const api = createApi({
      deleteTask: vi.fn(async () => ({
        ok: false,
        reason: 'partial-cleanup',
        error: 'database locked',
        worktreeRemoved: true,
      })),
    });

    await expect(
      deleteManagedWorktreeTask({
        session: worktreeSession(),
        api,
        retryRecordCleanup: false,
        inFlightSessionIds: new Set(),
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'partial-cleanup',
      error: 'database locked',
      worktreeRemoved: true,
    });
  });

  it('uses a localized fallback when worktree creation throws without a message', async () => {
    const api = createApi({
      beginCreate: vi.fn(async () => {
        throw new Error();
      }),
    });

    await expect(
      createManagedWorktreeTask({
        project,
        api,
        createSession: vi.fn(async () => 'session-worktree'),
        operationId: 'fallback-zh',
        inFlightProjectIds: new Set(),
        fallbacks: { createFailed: '创建受管 Worktree 失败。' },
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'create-failed',
      error: '创建受管 Worktree 失败。',
    });
  });

  it('uses a localized fallback when worktree deletion throws without a message', async () => {
    const api = createApi({
      deleteTask: vi.fn(async () => {
        throw new Error();
      }),
    });

    await expect(
      deleteManagedWorktreeTask({
        session: worktreeSession(),
        api,
        retryRecordCleanup: false,
        inFlightSessionIds: new Set(),
        fallbacks: { deleteFailed: '受管 Worktree 任务删除失败。' },
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'delete-failed',
      error: '受管 Worktree 任务删除失败。',
    });
  });

  it('keeps all raw worktree and renderer-side database deletion calls out of the hook', () => {
    const hookSource = readFileSync(
      resolve(process.cwd(), 'src/modules/chat-shell/hooks/useManagedWorktreeTasks.ts'),
      'utf8'
    );
    expect(hookSource).toContain('api.beginCreate(');
    expect(hookSource).toContain('api.finalizeCreate(');
    expect(hookSource).toContain('api.abortCreate(');
    expect(hookSource).toContain('api.deleteTask(');
    expect(hookSource).toContain('api.retryTaskRecordCleanup(');
    expect(hookSource).toContain('api.reconcileTasks(');
    expect(hookSource).not.toContain('api.create(');
    expect(hookSource).not.toContain('api.remove(');
    expect(hookSource).not.toContain('api.reconcile(');
    expect(hookSource).not.toContain('deleteTaskRecordWithRetries');
  });

  it('wires lifecycle UI into active and archived task deletion surfaces', () => {
    const shellSource = readFileSync(
      resolve(process.cwd(), 'src/modules/oria-shell/components/OriaCoreChatShell.tsx'),
      'utf8'
    );

    // 53965bed6 moved UI ownership to the frame and settings renderers.
    const frameSource = readFileSync(
      resolve(process.cwd(), 'src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx'),
      'utf8'
    );
    const settingsSource = readFileSync(
      resolve(process.cwd(), 'src/modules/oria-shell/components/renderOriaCoreSettingsOverlay.tsx'),
      'utf8'
    );
    expect(shellSource).toContain('renderOriaCoreShellFrame({');
    expect(shellSource).toContain('renderOriaCoreSettingsOverlay({');
    expect(frameSource).toContain('onCreateManagedWorktreeTask');
    expect(frameSource).toContain('managedWorktrees.requestDelete');
    expect(frameSource).toContain('<ConfirmDialog');
    expect(frameSource).toContain('managedWorktrees.confirmDelete');
    expect(settingsSource).toContain('onDeleteArchivedSession={chat.deleteArchivedSession}');
    expect(frameSource).toContain('<Toast');
  });
});
