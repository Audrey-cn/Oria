import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  createThreadWindow: vi.fn(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
}));

vi.mock('electron', () => ({
  app: { getVersion: vi.fn(() => '1.0.0'), getPath: vi.fn(() => '/tmp/newcc-app-ipc') },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
    on: vi.fn(),
  },
  shell: {
    openPath: vi.fn(async () => ''),
    openExternal: vi.fn(async () => undefined),
    showItemInFolder: vi.fn(),
  },
}));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const patched = { ...actual, execFile: vi.fn() };
  return { ...patched, default: patched };
});
vi.mock('@electron/modules/agent-bridge', () => ({
  agentBridgeService: { sendMessage: vi.fn() },
}));
vi.mock('@electron/modules/provider-registry', () => ({
  providerRegistryService: { createFromConfig: vi.fn() },
}));
vi.mock('@electron/modules/quick-window', () => ({ toggleQuickWindow: vi.fn() }));
vi.mock('@electron/app/main-window', () => ({ createThreadWindow: harness.createThreadWindow }));
vi.mock('@electron/shared/url-safety', () => ({
  validateExternalNavigationUrl: vi.fn(() => ({ ok: false, error: 'blocked' })),
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

describe('app thread-window IPC authorization', () => {
  beforeAll(async () => {
    const { registerAppIpcHandlers } = await import('@electron/ipc/app.ipc');
    registerAppIpcHandlers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not register the unused commit-message generator', () => {
    expect(harness.handlers.has('git:generate-commit-message')).toBe(false);
  });

  it.each([
    [{ sender: { id: 2, isDestroyed: () => false } }, 'registered thread'],
    [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
    [{}, 'missing sender'],
    [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  ])('refuses to mint a window for another session from a %s', async (event) => {
    await expect(
      harness.handlers.get('app:open-thread-window')?.(event, 'session-b')
    ).resolves.toEqual({ ok: false, error: 'Main window access required.' });
    expect(harness.createThreadWindow).not.toHaveBeenCalled();
  });

  it('keeps Dream diagnostics behind the main-window and main-frame check', async () => {
    const getSnapshot = harness.handlers.get('memory:vault-dream-snapshot')!;
    const mainFrame = {};
    for (const [id, senderFrame] of [
      [2, mainFrame],
      [3, mainFrame],
      [1, {}],
      [1, undefined],
    ]) {
      await expect(getSnapshot({ sender: { id, mainFrame }, senderFrame })).rejects.toThrow(
        /Main window/
      );
    }
  });

  it('allows a live registered main window to open a thread', async () => {
    const event = { sender: { id: 1, isDestroyed: () => false } };

    await expect(
      harness.handlers.get('app:open-thread-window')?.(event, ' session-b ')
    ).resolves.toEqual({ ok: true });
    expect(harness.createThreadWindow).toHaveBeenCalledWith('session-b');
  });
});
