import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  order: [] as string[],
  database: {
    getSessionById: vi.fn(async () => ({ id: 'root-task' })),
    getSessionTreeIds: vi.fn(async () => ['root-task', 'child-task']),
    deleteSession: vi.fn(async () => {
      harness.order.push('delete');
    }),
  },
  cancel: vi.fn(async () => {
    harness.order.push('cancel');
    return { ok: true as const };
  }),
  stopTerminals: vi.fn(async () => {
    harness.order.push('pty');
    return { ok: true as const, stopped: 2 };
  }),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: Handler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/services/database', () => ({ databaseService: harness.database }));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn(() => ({ type: 'main' })),
    isSessionAuthorized: vi.fn(() => true),
  },
}));

describe('session tree deletion lifecycle', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.order = [];
    vi.clearAllMocks();
  });

  async function register() {
    const { registerDatabaseIpcHandlers } = await import('@electron/ipc/database.ipc');
    registerDatabaseIpcHandlers(
      { persistSessionWithClaim: vi.fn() },
      { cancelSessionTree: harness.cancel, stopTaskTerminals: harness.stopTerminals }
    );
    return harness.handlers.get('database:delete-session')!;
  }

  it('acks run cancellation and owned PTY shutdown before deleting the projection', async () => {
    const deleteSession = await register();
    await expect(
      deleteSession({ sender: { id: 1, isDestroyed: () => false } }, 'root-task')
    ).resolves.toBe(true);

    expect(harness.cancel).toHaveBeenCalledWith('root-task', ['root-task', 'child-task']);
    expect(harness.stopTerminals).toHaveBeenCalledWith(['root-task', 'child-task']);
    expect(harness.order).toEqual(['cancel', 'pty', 'delete']);
  });

  it('does not delete when any active cancellation is rejected', async () => {
    harness.cancel.mockResolvedValueOnce({ ok: false, error: 'kernel rejected cancellation' });
    const deleteSession = await register();

    await expect(
      deleteSession({ sender: { id: 1, isDestroyed: () => false } }, 'root-task')
    ).rejects.toThrow('kernel rejected cancellation');
    expect(harness.stopTerminals).not.toHaveBeenCalled();
    expect(harness.database.deleteSession).not.toHaveBeenCalled();
  });

  it('does not delete when PTY shutdown cannot be acknowledged', async () => {
    harness.stopTerminals.mockResolvedValueOnce({ ok: false, error: 'PTY stop failed' });
    const deleteSession = await register();

    await expect(
      deleteSession({ sender: { id: 1, isDestroyed: () => false } }, 'root-task')
    ).rejects.toThrow('PTY stop failed');
    expect(harness.database.deleteSession).not.toHaveBeenCalled();
  });
});
