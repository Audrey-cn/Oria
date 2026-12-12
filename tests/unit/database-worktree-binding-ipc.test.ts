import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  createSession: vi.fn(async () => undefined),
  persistSessionWithClaim: vi.fn(async (_request: unknown, persist: () => Promise<void>) => {
    await persist();
    return { ok: true, sessionId: 'root-task' };
  }),
  getByWebContentsId: vi.fn(() => ({ type: 'main' })),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/services/database', () => ({
  databaseService: {
    createSession: harness.createSession,
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: harness.getByWebContentsId,
    isSessionAuthorized: vi.fn(() => true),
  },
}));

function event() {
  return { sender: { id: 1, isDestroyed: () => false } };
}

const BINDING_ID = '6d36f582-a575-42e8-a322-e95dbdf50f8d';

describe('database worktree binding IPC', () => {
  beforeEach(async () => {
    harness.handlers.clear();
    vi.clearAllMocks();
    const { registerDatabaseIpcHandlers } = await import('@electron/ipc/database.ipc');
    registerDatabaseIpcHandlers({ persistSessionWithClaim: harness.persistSessionWithClaim });
  });

  it('maps a project root binding into the database row contract', async () => {
    const handler = harness.handlers.get('database:create-session');

    await expect(
      handler?.(event(), {
        id: 'root-task',
        title: 'Root task',
        description: '',
        mode: 'code',
        projectId: 'project-1',
        workspaceRoot: '/managed/worktree',
        workspaceKind: 'project',
        worktreeBindingId: BINDING_ID,
        kind: 'root',
      })
    ).resolves.toBe(true);
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_root: '/managed/worktree',
        workspace_kind: 'project',
        worktree_binding_id: BINDING_ID,
        session_kind: 'root',
      })
    );
    expect(harness.persistSessionWithClaim).toHaveBeenCalledWith(
      {
        sessionId: 'root-task',
        projectId: 'project-1',
        bindingId: BINDING_ID,
        workspaceRoot: '/managed/worktree',
      },
      expect.any(Function)
    );
  });

  it('rejects a known binding without a pending creation claim', async () => {
    harness.persistSessionWithClaim.mockResolvedValueOnce({
      ok: false,
      reason: 'claim-missing',
    });
    const handler = harness.handlers.get('database:create-session');

    await expect(
      handler?.(event(), {
        id: 'forged-task',
        title: 'Forged task',
        description: '',
        mode: 'code',
        projectId: 'project-1',
        workspaceRoot: '/managed/worktree',
        workspaceKind: 'project',
        worktreeBindingId: BINDING_ID,
        kind: 'root',
      })
    ).resolves.toMatchObject({ ok: false, reason: 'claim-missing' });
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('rejects invalid UUIDs and binding ownership on projectless or subagent sessions', async () => {
    const handler = harness.handlers.get('database:create-session');
    const base = {
      id: 'root-task',
      title: 'Root task',
      description: '',
      mode: 'code',
      projectId: 'project-1',
      workspaceRoot: '/managed/worktree',
      workspaceKind: 'project',
      worktreeBindingId: BINDING_ID,
      kind: 'root',
    };
    const invalidRequests = [
      { ...base, worktreeBindingId: 'not-a-uuid' },
      { ...base, workspaceKind: 'projectless' },
      { ...base, kind: 'subagent', parentSessionId: 'root-task' },
    ];

    for (const request of invalidRequests) {
      await expect(handler?.(event(), request)).resolves.toMatchObject({ ok: false });
    }
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('publishes and forwards the binding through preload and renderer database types', async () => {
    const { createDatabaseApi } = await import('@electron/preload-api/database');
    const invoke = vi.fn(async () => true);
    const api = createDatabaseApi({ invoke } as never);

    await api.createSession({
      id: 'root-task',
      title: 'Root task',
      description: '',
      mode: 'code',
      projectId: 'project-1',
      workspaceRoot: '/managed/worktree',
      workspaceKind: 'project',
      worktreeBindingId: BINDING_ID,
      kind: 'root',
    });

    expect(invoke).toHaveBeenCalledWith(
      'database:create-session',
      expect.objectContaining({ worktreeBindingId: BINDING_ID, workspaceKind: 'project' })
    );
    const typeSource = await readFile(
      path.join(process.cwd(), 'src/types/electron-api-features.d.ts'),
      'utf8'
    );
    expect(typeSource.match(/worktree_binding_id\?: string \| null;/g)).toHaveLength(3);
    expect(typeSource).toContain('worktreeBindingId?: string;');
  });
});
