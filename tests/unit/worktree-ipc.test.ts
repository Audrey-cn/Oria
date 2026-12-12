import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  isSessionAuthorized: vi.fn(() => true),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-worktree-ipc-user-data') },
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

function coordinatorDouble() {
  return {
    beginCreate: vi.fn(async () => ({ ok: true })),
    finalizeCreate: vi.fn(async () => ({ ok: true })),
    abortCreate: vi.fn(async () => ({ ok: true })),
    deleteTask: vi.fn(async () => ({ ok: true })),
    retryTaskRecordCleanup: vi.fn(async () => ({ ok: true })),
    reconcile: vi.fn(async () => ({ ok: true, bindings: [] })),
  };
}

describe('worktree task IPC', () => {
  beforeEach(() => {
    harness.handlers.clear();
    vi.clearAllMocks();
    harness.getByWebContentsId.mockReturnValue({ type: 'main' });
    harness.isSessionAuthorized.mockReturnValue(true);
  });

  it('registers only task-level lifecycle channels', async () => {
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
    expect([...harness.handlers.keys()]).not.toEqual(
      expect.arrayContaining([
        'worktree:create',
        'worktree:list',
        'worktree:reconcile',
        'worktree:remove',
      ])
    );
    // 负载余量（同 07d0410e flake 治理）：模块动态导入在全量并发 workers 下可超 15s。
  }, 60_000);

  it('rejects invalid task claims before invoking the coordinator', async () => {
    const { registerWorktreeIpc } = await import('@electron/modules/worktree/ipc');
    const coordinator = coordinatorDouble();
    registerWorktreeIpc(coordinator);
    const handler = harness.handlers.get('worktree-task:begin-create');
    const event = { sender: { id: 1, isDestroyed: () => false } };
    const invalidRequests = [
      { projectId: '', baseRef: 'HEAD', branchName: 'codex/test' },
      { projectId: 'project-1', baseRef: '--help', branchName: 'codex/test' },
      { projectId: 'project-1', baseRef: 'HEAD', branchName: '--force' },
      { projectId: 'x'.repeat(257), baseRef: 'HEAD', branchName: 'codex/test' },
      { projectId: 'project-1', baseRef: 'HEAD', branchName: 42 },
    ];

    for (const request of invalidRequests) {
      await expect(handler?.(event, request)).resolves.toEqual({
        ok: false,
        error: 'Invalid worktree task create request.',
      });
    }
    expect(coordinator.beginCreate).not.toHaveBeenCalled();
  });

  it('does not register legacy renderer-controlled path and force channels', async () => {
    const { registerGitPanelIpc } = await import('@electron/modules/git-panel/ipc');
    registerGitPanelIpc();

    expect(harness.handlers.has('git:add-worktree')).toBe(false);
    expect(harness.handlers.has('git:remove-worktree')).toBe(false);
    expect(harness.handlers.has('git:list-worktrees')).toBe(false);
  });
});

describe('worktree task preload API', () => {
  it('exposes only the staged task lifecycle', async () => {
    const { createWorktreeApi } = await import('@electron/preload-api/worktree');
    const invoke = vi.fn().mockResolvedValue({ ok: true });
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
  });

  it('is mounted on the canonical Electron preload API', async () => {
    const { createElectronApi } = await import('@electron/preload-api');
    const api = createElectronApi({
      invoke: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
    } as never);

    expect(Object.keys(api.worktree).sort()).toEqual([
      'abortCreate',
      'beginCreate',
      'deleteTask',
      'finalizeCreate',
      'oriaCore',
      'reconcileTasks',
      'retryTaskRecordCleanup',
    ]);
  });
});

describe('worktree task registration contracts', () => {
  it('uses canonical task channels and removes raw binding/path channels', async () => {
    const { INVOKE_CHANNELS } = await import('@electron/shared/ipc-channels');

    expect(INVOKE_CHANNELS).toMatchObject({
      'worktree-task:begin-create': { type: 'invoke', preloadParamCount: 1 },
      'worktree-task:finalize-create': { type: 'invoke', preloadParamCount: 1 },
      'worktree-task:abort-create': { type: 'invoke', preloadParamCount: 1 },
      'worktree-task:delete': { type: 'invoke', preloadParamCount: 1 },
      'worktree-task:retry-cleanup': { type: 'invoke', preloadParamCount: 1 },
      'worktree-task:reconcile': { type: 'invoke', preloadParamCount: 0 },
    });
    expect(INVOKE_CHANNELS).not.toHaveProperty('worktree:create');
    expect(INVOKE_CHANNELS).not.toHaveProperty('worktree:list');
    expect(INVOKE_CHANNELS).not.toHaveProperty('worktree:reconcile');
    expect(INVOKE_CHANNELS).not.toHaveProperty('worktree:remove');
  });

  it('registers the worktree task IPC module in the main process registry', async () => {
    const source = await readFile(path.join(process.cwd(), 'electron/ipc/index.ts'), 'utf8');

    expect(source).toContain("import { registerWorktreeIpc } from '../modules/worktree/ipc';");
    expect(source).toContain("['Worktree', registerWorktreeIpc]");
  });

  it('keeps Electron verification on the task lifecycle with no raw bypass', async () => {
    const source = await readFile(path.join(process.cwd(), 'tools/verify-electron.mjs'), 'utf8');

    expect(source).toContain('window.electronAPI.worktree.beginCreate');
    expect(source).toMatch(/window\.electronAPI\.worktree\s*\.abortCreate/);
    expect(source).toContain('window.electronAPI.worktree.reconcileTasks');
    expect(source).not.toContain('window.electronAPI.worktree.create');
    expect(source).not.toContain('window.electronAPI.worktree.remove');
  });

  it('publishes the task lifecycle in the renderer type contract', async () => {
    const source = await readFile(
      path.join(process.cwd(), 'src/types/electron-api-workspace.d.ts'),
      'utf8'
    );

    expect(source).toContain('worktree?: {');
    expect(source).toContain('beginCreate: (request: {');
    expect(source).toContain('deleteTask: (sessionId: string)');
    expect(source).not.toContain('remove: (bindingId: string)');
  });
});
