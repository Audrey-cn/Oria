import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  isSessionAuthorized: vi.fn(() => true),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-worktree-task-ipc') },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: harness.getByWebContentsId,
    isSessionAuthorized: harness.isSessionAuthorized,
  },
}));

function event(id = 11) {
  return { sender: { id, isDestroyed: () => false } };
}

function coordinatorDouble() {
  return {
    beginCreate: vi.fn(async () => ({ ok: true, creationId: 'creation-1' })),
    finalizeCreate: vi.fn(async () => ({ ok: true, sessionId: 'session-1' })),
    abortCreate: vi.fn(async () => ({ ok: true, worktreeRemoved: true })),
    deleteTask: vi.fn(async () => ({ ok: true, sessionId: 'session-1' })),
    retryTaskRecordCleanup: vi.fn(async () => ({ ok: true, sessionId: 'session-1' })),
    reconcile: vi.fn(async () => ({ ok: true, bindings: [] })),
  };
}

describe('worktree task IPC security boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.getByWebContentsId.mockReset();
    harness.getByWebContentsId.mockReturnValue({ type: 'main' });
    harness.isSessionAuthorized.mockReset();
    harness.isSessionAuthorized.mockReturnValue(true);
  });

  it('replaces raw create/remove with staged task-level lifecycle channels', async () => {
    const { registerWorktreeIpc } = await import('@electron/modules/worktree/ipc');
    registerWorktreeIpc(coordinatorDouble());

    expect([...harness.handlers.keys()].sort()).toEqual([
      'worktree-task:abort-create',
      'worktree-task:begin-create',
      'worktree-task:delete',
      'worktree-task:finalize-create',
      'worktree-task:reconcile',
      'worktree-task:retry-cleanup',
    ]);
    expect(harness.handlers.has('worktree:create')).toBe(false);
    expect(harness.handlers.has('worktree:remove')).toBe(false);
    expect(harness.handlers.has('worktree:list')).toBe(false);
    expect(harness.handlers.has('worktree:reconcile')).toBe(false);
  });

  it('strips renderer paths from create and validates a persisted project id', async () => {
    const { registerWorktreeIpc } = await import('@electron/modules/worktree/ipc');
    const coordinator = coordinatorDouble();
    registerWorktreeIpc(coordinator);

    await expect(
      harness.handlers.get('worktree-task:begin-create')?.(event(), {
        projectId: 'project-1',
        baseRef: 'HEAD',
        branchName: 'newcc/task-1',
        repoRoot: '/renderer/forged',
        targetPath: '/tmp/escape',
      })
    ).resolves.toMatchObject({ ok: true });
    expect(coordinator.beginCreate).toHaveBeenCalledWith({
      projectId: 'project-1',
      baseRef: 'HEAD',
      branchName: 'newcc/task-1',
    });
  });

  it('authorizes session-owned finalize/delete/retry operations and main-only claims', async () => {
    const { registerWorktreeIpc } = await import('@electron/modules/worktree/ipc');
    const coordinator = coordinatorDouble();
    registerWorktreeIpc(coordinator);

    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(
      harness.handlers.get('worktree-task:delete')?.(event(22), 'session-1')
    ).resolves.toEqual({ ok: false, error: 'Unauthorized session access.' });
    expect(coordinator.deleteTask).not.toHaveBeenCalled();

    harness.getByWebContentsId.mockReturnValue({ type: 'thread' });
    await expect(
      harness.handlers.get('worktree-task:begin-create')?.(event(22), {
        projectId: 'project-1',
        baseRef: 'HEAD',
        branchName: 'newcc/task-1',
      })
    ).resolves.toEqual({ ok: false, error: 'Main window access required.' });
    expect(coordinator.beginCreate).not.toHaveBeenCalled();
  });
});

describe('worktree task preload contract', () => {
  it('exposes only staged task methods and no raw binding/path reads or mutations', async () => {
    const { createWorktreeApi } = await import('@electron/preload-api/worktree');
    const invoke = vi.fn(async () => ({ ok: true }));
    const api = createWorktreeApi({ invoke } as never);

    expect(Object.keys(api).sort()).toEqual([
      'abortCreate',
      'beginCreate',
      'deleteTask',
      'finalizeCreate',
      'oriaCore',
      'reconcileTasks',
      'retryTaskRecordCleanup',
    ]);
    expect(api).not.toHaveProperty('create');
    expect(api).not.toHaveProperty('remove');
    expect(api).not.toHaveProperty('list');
    expect(api).not.toHaveProperty('reconcile');

    await api.beginCreate({
      projectId: 'project-1',
      baseRef: 'HEAD',
      branchName: 'newcc/task-1',
    });
    await api.finalizeCreate({ creationId: 'creation-1', sessionId: 'session-1' });
    await api.abortCreate('creation-1');
    await api.deleteTask('session-1');
    await api.retryTaskRecordCleanup('session-1');
    await api.reconcileTasks();

    expect(invoke.mock.calls.slice(0, 6)).toEqual([
      [
        'worktree-task:begin-create',
        { projectId: 'project-1', baseRef: 'HEAD', branchName: 'newcc/task-1' },
      ],
      ['worktree-task:finalize-create', { creationId: 'creation-1', sessionId: 'session-1' }],
      ['worktree-task:abort-create', 'creation-1'],
      ['worktree-task:delete', 'session-1'],
      ['worktree-task:retry-cleanup', 'session-1'],
      ['worktree-task:reconcile'],
    ]);
  });
});
