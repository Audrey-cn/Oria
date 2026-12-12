import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => unknown>(),
  getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  isSessionAuthorized: vi.fn(() => true),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
    removeHandler: vi.fn(),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: harness.getByWebContentsId,
    isSessionAuthorized: harness.isSessionAuthorized,
  },
}));

function event(id = 41) {
  return { sender: { id, isDestroyed: () => false } };
}

function coordinatorDouble() {
  return {
    createTask: vi.fn(async () => ({ ok: true, publicSessionId: 'public-1' })),
    deleteTask: vi.fn(async () => ({ ok: true, worktreeRemoved: true })),
    retryCleanup: vi.fn(async () => ({ ok: true, worktreeRemoved: true })),
    reconcile: vi.fn(async () => ({ ok: true, bindings: [] })),
  };
}

const project = { id: 'p_repo', path: '/repo', profile: 'work', isAuto: false };
const deletion = {
  sessionId: 'public-1',
  bindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
};

describe('Hermes worktree IPC security boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.getByWebContentsId.mockReturnValue({ type: 'main' });
    harness.isSessionAuthorized.mockReturnValue(true);
  });

  it('registers additive Hermes channels without changing legacy worktree channels', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    registerOriaCoreWorktreeIpc(coordinatorDouble());

    expect([...harness.handlers.keys()].sort()).toEqual([
      'oria-core-worktree:create',
      'oria-core-worktree:delete',
      'oria-core-worktree:list-all',
      'oria-core-worktree:merge',
      'oria-core-worktree:prune',
      'oria-core-worktree:reconcile',
      'oria-core-worktree:retry-cleanup',
    ]);
    expect(harness.handlers.has('worktree-task:delete')).toBe(false);
  });

  it('requires a main window and validates an exact Hermes project ref for create', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);

    await expect(
      harness.handlers.get('oria-core-worktree:create')?.(event(), project)
    ).resolves.toMatchObject({ ok: true });
    expect(coordinator.createTask).toHaveBeenCalledWith({ ownerId: 41, project });

    harness.getByWebContentsId.mockReturnValue({ type: 'thread' });
    await expect(
      harness.handlers.get('oria-core-worktree:create')?.(event(), project)
    ).resolves.toEqual({
      ok: false,
      error: 'Main window access required.',
    });
    await expect(
      harness.handlers.get('oria-core-worktree:create')?.(event(), { ...project, forged: true })
    ).resolves.toEqual({ ok: false, error: 'Main window access required.' });
  });

  it('validates and routes curated mode separately from project identity', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);
    await expect(
      harness.handlers.get('oria-core-worktree:create')?.(event(), {
        ...project,
        skillCreationMode: 'curated',
      })
    ).resolves.toMatchObject({ ok: true });
    expect(coordinator.createTask).toHaveBeenCalledWith({
      ownerId: 41,
      project,
      skillCreationMode: 'curated',
    });
    await expect(
      harness.handlers.get('oria-core-worktree:create')?.(event(), {
        ...project,
        skillCreationMode: 'unknown',
      })
    ).resolves.toEqual({ ok: false, error: 'Invalid Oria Core project ref.' });
    expect(coordinator.createTask).toHaveBeenCalledTimes(1);
  });

  it('passes the authorized main-window owner into startup reconciliation', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);

    await expect(
      harness.handlers.get('oria-core-worktree:reconcile')?.(event(41))
    ).resolves.toMatchObject({ ok: true });
    expect(coordinator.reconcile).toHaveBeenCalledWith(41);
  });

  it('requires session authorization before exact durable delete and retry', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);
    harness.isSessionAuthorized.mockReturnValue(false);

    await expect(
      harness.handlers.get('oria-core-worktree:delete')?.(event(), deletion)
    ).resolves.toEqual({
      ok: false,
      error: 'Unauthorized session access.',
    });
    expect(coordinator.deleteTask).not.toHaveBeenCalled();

    harness.isSessionAuthorized.mockReturnValue(true);
    await harness.handlers.get('oria-core-worktree:retry-cleanup')?.(event(), deletion);
    expect(coordinator.retryCleanup).toHaveBeenCalledWith({ ownerId: 41, ...deletion });
  });

  it('allows the relaunched main window recovered durable row but rejects an unrelated thread', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);
    const recovered = {
      sessionId: 'fake-stored-3',
      bindingId: deletion.bindingId,
    };

    harness.isSessionAuthorized.mockImplementation(
      (webContentsId: number, sessionId: string) =>
        webContentsId === 1 && sessionId === 'fake-stored-3'
    );
    await expect(
      harness.handlers.get('oria-core-worktree:delete')?.(event(1), recovered)
    ).resolves.toMatchObject({ ok: true });
    expect(coordinator.deleteTask).toHaveBeenCalledWith({ ownerId: 1, ...recovered });

    await expect(
      harness.handlers.get('oria-core-worktree:delete')?.(event(2), recovered)
    ).resolves.toEqual({ ok: false, error: 'Unauthorized session access.' });
  });

  it('fails closed on invalid owner, session, binding, and project identities', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);

    for (const invalid of [
      { ...deletion, sessionId: '' },
      { ...deletion, bindingId: 'not-a-uuid' },
      { ...deletion, owner: { profile: 'work', storedSessionId: 'forged' } },
    ]) {
      await expect(
        harness.handlers.get('oria-core-worktree:delete')?.(event(), invalid)
      ).resolves.toEqual({
        ok: false,
        error: 'Invalid Oria Core worktree delete request.',
      });
    }
    expect(coordinator.deleteTask).not.toHaveBeenCalled();
  });

  it('accepts no renderer-supplied durable owner authority', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    const coordinator = coordinatorDouble();
    registerOriaCoreWorktreeIpc(coordinator);

    await expect(
      harness.handlers.get('oria-core-worktree:delete')?.(event(), deletion)
    ).resolves.toMatchObject({ ok: true });
    expect(coordinator.deleteTask).toHaveBeenCalledWith({ ownerId: 41, ...deletion });

    await expect(
      harness.handlers.get('oria-core-worktree:delete')?.(event(), {
        ...deletion,
        owner: { profile: 'work', storedSessionId: 'forged' },
      })
    ).resolves.toEqual({ ok: false, error: 'Invalid Oria Core worktree delete request.' });
  });

  it('rejects malformed or unauthorized merge requests before touching git', async () => {
    const { registerOriaCoreWorktreeIpc } =
      await import('@electron/modules/worktree/oria-core-ipc');
    registerOriaCoreWorktreeIpc(coordinatorDouble());

    await expect(
      harness.handlers.get('oria-core-worktree:merge')?.(event(), {
        ...deletion,
        bindingId: 'not-a-uuid',
      })
    ).resolves.toEqual({ ok: false, error: 'Invalid Oria Core worktree merge request.' });

    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(
      harness.handlers.get('oria-core-worktree:merge')?.(event(), deletion)
    ).resolves.toEqual({ ok: false, error: 'Unauthorized session access.' });
  });
});

describe('Hermes worktree preload contract', () => {
  it('adds a nested Hermes surface while preserving every legacy method', async () => {
    const { createWorktreeApi } = await import('@electron/preload-api/worktree');
    const invoke = vi.fn(async () => ({ ok: true }));
    const api = createWorktreeApi({ invoke } as never);

    expect(api).toHaveProperty('beginCreate');
    expect(api).toHaveProperty('deleteTask');
    expect(Object.keys(api.oriaCore).sort()).toEqual([
      'create',
      'delete',
      'listAll',
      'merge',
      'prune',
      'reconcile',
      'retryCleanup',
    ]);
    await api.oriaCore.create(project);
    await api.oriaCore.delete(deletion);
    await api.oriaCore.merge(deletion);
    await api.oriaCore.retryCleanup(deletion);
    await api.oriaCore.reconcile();
    const pruneRequest = { sessionId: deletion.sessionId };
    await api.oriaCore.prune(pruneRequest);
    expect(invoke.mock.calls.slice(-6)).toEqual([
      ['oria-core-worktree:create', project],
      ['oria-core-worktree:delete', deletion],
      ['oria-core-worktree:merge', deletion],
      ['oria-core-worktree:retry-cleanup', deletion],
      ['oria-core-worktree:reconcile'],
      ['oria-core-worktree:prune', pruneRequest],
    ]);
  });
});
