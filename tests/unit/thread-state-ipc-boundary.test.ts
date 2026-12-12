import { beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  windows: new Map<number, { type: 'main' | 'thread'; sessionId?: string }>(),
  service: {
    getThreadState: vi.fn(),
    setPinned: vi.fn(),
    putDraft: vi.fn(),
    enqueueTurn: vi.fn(),
    moveQueuedTurn: vi.fn(),
    removeQueuedTurn: vi.fn(),
    claimNextQueuedTurn: vi.fn(),
    releaseClaim: vi.fn(),
    ackClaim: vi.fn(),
    importLegacy: vi.fn(),
    recoverDispatchingTurns: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn((id: number) => harness.windows.get(id)),
    isSessionAuthorized: vi.fn((id: number, sessionId: string) => {
      const entry = harness.windows.get(id);
      return entry?.type === 'main' || entry?.sessionId === sessionId;
    }),
  },
}));

vi.mock('@electron/modules/thread-state/service', () => ({
  threadStateService: harness.service,
}));

describe('thread state IPC boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.windows = new Map([
      [1, { type: 'main' }],
      [2, { type: 'thread', sessionId: 'thread-1' }],
      [3, { type: 'thread', sessionId: 'thread-2' }],
    ]);
    vi.clearAllMocks();
    harness.service.recoverDispatchingTurns.mockResolvedValue(0);
  });

  it('authorizes a thread window only for its assigned session and validates payloads', async () => {
    const { registerThreadStateIpc } = await import('@electron/modules/thread-state/ipc');
    registerThreadStateIpc();
    const getState = harness.handlers.get('thread-state:get');
    const putDraft = harness.handlers.get('thread-state:put-draft');

    await getState?.({ sender: { id: 2 } }, { threadId: 'thread-1' });
    expect(harness.service.getThreadState).toHaveBeenCalledWith('thread-1');
    await expect(getState?.({ sender: { id: 3 } }, { threadId: 'thread-1' })).rejects.toThrow(
      'Thread access denied.'
    );
    await expect(
      putDraft?.(
        { sender: { id: 2 } },
        { threadId: 'thread-1', draft: 'x', attachmentPaths: [], expectedRevision: -1 }
      )
    ).rejects.toThrow();
    expect(harness.service.putDraft).not.toHaveBeenCalled();
  });

  it('limits legacy import to the main window and performs startup recovery', async () => {
    const { registerThreadStateIpc } = await import('@electron/modules/thread-state/ipc');
    registerThreadStateIpc();
    await vi.waitFor(() => expect(harness.service.recoverDispatchingTurns).toHaveBeenCalledOnce());
    const legacyImport = harness.handlers.get('thread-state:import-legacy');
    const payload = { pinnedSessionIds: ['thread-1'], queues: [] };

    await expect(legacyImport?.({ sender: { id: 2 } }, payload)).rejects.toThrow(
      'Main window access required.'
    );
    await expect(legacyImport?.({ sender: { id: 1 } }, payload)).resolves.toEqual({ ok: true });
    expect(harness.service.importLegacy).toHaveBeenCalledWith(payload);
  });
});
