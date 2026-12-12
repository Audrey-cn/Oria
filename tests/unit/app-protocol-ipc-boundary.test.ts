import { beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  windows: [] as Array<{
    isDestroyed: () => boolean;
    webContents: { id: number; isDestroyed: () => boolean; send: ReturnType<typeof vi.fn> };
  }>,
  windowEntries: new Map<number, { type: 'main' | 'thread' | 'quick'; sessionId?: string }>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
  BrowserWindow: { getAllWindows: vi.fn(() => harness.windows) },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn((id: number) => harness.windowEntries.get(id)),
    isSessionAuthorized: vi.fn(
      (id: number, sessionId: string) =>
        harness.windowEntries.get(id)?.type === 'main' ||
        harness.windowEntries.get(id)?.sessionId === sessionId
    ),
  },
}));

vi.mock('@electron/modules/app-protocol/service', () => ({
  appProtocolService: {
    getAppSnapshot: vi.fn(),
    listThreadSnapshots: vi.fn(),
    getThreadSnapshot: vi.fn(),
    getCapabilitySnapshot: vi.fn(),
  },
}));

function unsafeEnvelope(revision = 1) {
  return {
    schemaVersion: 1,
    epoch: '11111111-1111-4111-8111-111111111111',
    revision,
    generatedAt: '2026-08-01T00:00:00.000Z',
    snapshot: {
      schemaVersion: 1,
      generatedAt: '2026-08-01T00:00:00.000Z',
      threads: [
        {
          schemaVersion: 1,
          id: 'thread-1',
          title: 'Thread',
          description: '',
          mode: 'code',
          updatedAt: '2026-08-01T00:00:00.000Z',
          status: { type: 'idle' },
          pendingApprovalCount: 0,
          subagents: [],
          secret: 'provider-token',
        },
        {
          schemaVersion: 1,
          id: 'thread-2',
          title: 'Other thread',
          description: '',
          mode: 'code',
          updatedAt: '2026-08-01T00:00:00.000Z',
          status: { type: 'idle' },
          pendingApprovalCount: 0,
          subagents: [],
        },
      ],
      capabilities: {
        schemaVersion: 1,
        generatedAt: '2026-08-01T00:00:00.000Z',
        entries: [],
      },
      secret: 'top-secret',
    },
  };
}

describe('App Protocol IPC boundary', () => {
  beforeEach(() => {
    vi.resetModules();
    harness.handlers.clear();
    harness.windowEntries = new Map([
      [1, { type: 'main' }],
      [2, { type: 'thread', sessionId: 'thread-1' }],
      [4, { type: 'quick' }],
    ]);
    harness.windows = [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: vi.fn() },
      },
      {
        isDestroyed: () => false,
        webContents: { id: 2, isDestroyed: () => false, send: vi.fn() },
      },
      {
        isDestroyed: () => false,
        webContents: { id: 3, isDestroyed: () => false, send: vi.fn() },
      },
    ];
    harness.windowEntries.set(3, { type: 'main' });
    vi.clearAllMocks();
  });

  it('authorizes main windows, strips unknown fields and broadcasts monotonic revisions', async () => {
    let notify: ((value: unknown) => void) | undefined;
    const { registerAppProtocolIpc } = await import('@electron/modules/app-protocol/ipc');
    registerAppProtocolIpc({
      getSnapshot: async () => unsafeEnvelope(),
      subscribe: (listener) => {
        notify = listener;
        return () => undefined;
      },
    });
    const getSnapshot = harness.handlers.get('app-protocol:get-snapshot');

    const threadFetched = await getSnapshot?.({ sender: { id: 2, isDestroyed: () => false } });
    expect(threadFetched).toMatchObject({ snapshot: { threads: [{ id: 'thread-1' }] } });
    await expect(getSnapshot?.({ sender: { id: 4, isDestroyed: () => false } })).rejects.toThrow(
      'App Protocol access required.'
    );

    const fetched = await getSnapshot?.({ sender: { id: 1, isDestroyed: () => false } });
    expect(fetched.revision).toBe(1);
    expect(fetched.snapshot.threads.map((thread: { id: string }) => thread.id)).toEqual([
      'thread-1',
      'thread-2',
    ]);
    expect(JSON.stringify(fetched)).not.toMatch(/provider-token|top-secret|secret/);

    notify?.(unsafeEnvelope(2));
    notify?.(unsafeEnvelope(1));
    expect(harness.windows[0]!.webContents.send).toHaveBeenCalledOnce();
    expect(harness.windows[0]!.webContents.send).toHaveBeenCalledWith(
      'app-protocol:snapshot-changed',
      expect.objectContaining({ revision: 2 })
    );
    expect(harness.windows[1]!.webContents.send).toHaveBeenCalledWith(
      'app-protocol:snapshot-changed',
      expect.objectContaining({
        snapshot: expect.objectContaining({
          threads: [expect.objectContaining({ id: 'thread-1' })],
        }),
      })
    );
    expect(harness.windows[1]!.webContents.send.mock.calls[0]?.[1].snapshot.threads).toHaveLength(
      1
    );
    expect(harness.windows[2]!.webContents.send).toHaveBeenCalledWith(
      'app-protocol:snapshot-changed',
      expect.objectContaining({ revision: 2 })
    );
  });

  it('authorizes strict cursor reconnects and returns a new-epoch reset envelope', async () => {
    const { registerAppProtocolIpc } = await import('@electron/modules/app-protocol/ipc');
    registerAppProtocolIpc({
      getSnapshot: async () => unsafeEnvelope(),
      subscribe: () => () => undefined,
      replayAfter: async () => ({
        reset: true,
        cursor: { epoch: '11111111-1111-4111-8111-111111111111', revision: 1 },
        events: [unsafeEnvelope()],
      }),
    });
    const reconnect = harness.handlers.get('app-protocol:reconnect');

    await expect(
      reconnect?.(
        { sender: { id: 4, isDestroyed: () => false } },
        { epoch: '22222222-2222-4222-8222-222222222222', revision: 9 }
      )
    ).rejects.toThrow('App Protocol access required.');
    await expect(
      reconnect?.(
        { sender: { id: 1, isDestroyed: () => false } },
        { epoch: '22222222-2222-4222-8222-222222222222', revision: 9, extra: true }
      )
    ).rejects.toThrow('Invalid App Protocol cursor.');
    await expect(
      reconnect?.(
        { sender: { id: 1, isDestroyed: () => false } },
        { epoch: '22222222-2222-4222-8222-222222222222', revision: 9 }
      )
    ).resolves.toEqual({
      reset: true,
      cursor: { epoch: '11111111-1111-4111-8111-111111111111', revision: 1 },
      events: [expect.objectContaining({ revision: 1 })],
    });
    const threadReplay = await reconnect?.(
      { sender: { id: 2, isDestroyed: () => false } },
      { epoch: '22222222-2222-4222-8222-222222222222', revision: 9 }
    );
    expect(
      threadReplay.events[0].snapshot.threads.map((thread: { id: string }) => thread.id)
    ).toEqual(['thread-1']);
  });
});
