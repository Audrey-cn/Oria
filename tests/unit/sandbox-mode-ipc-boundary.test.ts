import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  getSandboxMode: vi.fn(() => 'strict'),
  setSandboxMode: vi.fn(() => true),
  getWebPreferences: vi.fn(() => ({ sandbox: true })),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/shared/sandbox-mode', () => ({
  getSandboxMode: harness.getSandboxMode,
  setSandboxMode: harness.setSandboxMode,
  getWebPreferences: harness.getWebPreferences,
  RESTART_REQUIRED: true,
}));

describe('sandbox mode IPC boundary', () => {
  beforeAll(async () => {
    const { registerSandboxModeIpc } = await import('@electron/ipc/sandbox.ipc');
    registerSandboxModeIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    harness.getSandboxMode.mockReturnValue('strict');
    harness.setSandboxMode.mockReturnValue(true);
  });

  it.each([
    [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
    [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
    [{}, 'missing sender'],
    [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
    [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
  ])('refuses a sandbox mode flip from a %s', async (event) => {
    await expect(harness.handlers.get('sandbox:set-mode')?.(event, 'compat')).resolves.toEqual({
      mode: 'strict',
      restartRequired: false,
      error: 'Main window access required.',
    });
    expect(harness.setSandboxMode).not.toHaveBeenCalled();
  });

  it('lets the main window change the sandbox mode', async () => {
    await expect(
      harness.handlers.get('sandbox:set-mode')?.(
        { sender: { id: 1, isDestroyed: () => false } },
        'compat'
      )
    ).resolves.toEqual({ mode: 'strict', restartRequired: true });
    expect(harness.setSandboxMode).toHaveBeenCalledWith('compat');
  });

  it('keeps the sandbox mode readable from a thread window', async () => {
    await expect(
      harness.handlers.get('sandbox:get-mode')?.({ sender: { id: 2, isDestroyed: () => false } })
    ).resolves.toEqual({ mode: 'strict' });
    expect(harness.setSandboxMode).not.toHaveBeenCalled();
  });
});
