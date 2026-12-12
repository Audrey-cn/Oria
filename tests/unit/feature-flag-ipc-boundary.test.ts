import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  saveSettings: vi.fn(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  flags: {
    getFlag: vi.fn(),
    setFlag: vi.fn(),
    isEnabled: vi.fn(() => false),
    registerDefaultFlags: vi.fn(),
    hasEnvFlagOverride: vi.fn(() => false),
    readEnvFeatureFlags: vi.fn(() => ({})),
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/shared/featureFlags', () => harness.flags);

vi.mock('@electron/modules/session-store/service', () => ({
  sessionStore: { getSettings: vi.fn(() => ({})), saveSettings: harness.saveSettings },
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };
const threadEvent = { sender: { id: 2, isDestroyed: () => false } };

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

describe('feature flag IPC boundary', () => {
  beforeAll(async () => {
    const { registerFeatureFlagHandlers } =
      await import('@electron/ipc/handlers/featureFlagHandlers');
    registerFeatureFlagHandlers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('feature-flags:set', () => {
    const set = (event: unknown, name: unknown, value: unknown) =>
      harness.handlers.get('feature-flags:set')?.(event, name, value);

    // A valid, runtime-mutable payload so only the sender gate can reject.
    it.each(nonMainEvents)('rejects a %s without mutating any flag', async (event) => {
      await expect(set(event, 'enableSSH', true)).rejects.toThrow('Main window access required.');
      expect(harness.flags.setFlag).not.toHaveBeenCalled();
      expect(harness.saveSettings).not.toHaveBeenCalled();
    });

    it.each(nonMainEvents)('rejects a %s trying to enable Computer Use', async (event) => {
      await expect(set(event, 'enableComputerUse', true)).rejects.toThrow(
        'Main window access required.'
      );
      expect(harness.flags.setFlag).not.toHaveBeenCalled();
    });

    it.each([true, false])('applies and persists SSH=%s from the main window', async (value) => {
      await expect(set(mainEvent, 'ENABLESSH', value)).resolves.toBe(true);
      expect(harness.flags.setFlag).toHaveBeenCalledWith('enableSSH', value);
      expect(harness.saveSettings).toHaveBeenCalledExactlyOnceWith({ enableSSH: value });
    });

    it('applies the SSH toggle even when the settings write fails', async () => {
      harness.saveSettings.mockImplementationOnce(() => {
        throw new Error('Store unavailable');
      });
      await expect(set(mainEvent, 'enableSSH', true)).resolves.toBe(true);
      expect(harness.flags.setFlag).toHaveBeenCalledWith('enableSSH', true);
      expect(harness.saveSettings).toHaveBeenCalledOnce();
    });

    it('allows the main window to flip enableComputerUse', async () => {
      await expect(set(mainEvent, 'enableComputerUse', false)).resolves.toBe(true);
      expect(harness.flags.setFlag).toHaveBeenCalledWith('enableComputerUse', false);
      expect(harness.saveSettings).not.toHaveBeenCalled();
    });

    it('keeps the runtime-mutable membership check for main-window callers', async () => {
      for (const name of ['enableBrowser', 'constructor']) {
        await expect(set(mainEvent, name, true)).rejects.toThrow(/cannot be changed/i);
      }
      expect(harness.flags.setFlag).not.toHaveBeenCalled();
    });

    it('keeps the boolean-value check for main-window callers', async () => {
      await expect(set(mainEvent, 'enableSSH', 'true')).rejects.toThrow(/cannot be changed/i);
      expect(harness.flags.setFlag).not.toHaveBeenCalled();
    });
  });

  describe('reads stay available to every window', () => {
    it('lets a thread window read a flag', async () => {
      harness.flags.getFlag.mockReturnValueOnce(true);
      await expect(
        harness.handlers.get('feature-flags:get')?.(threadEvent, 'enableSSH')
      ).resolves.toBe(true);
      expect(harness.flags.getFlag).toHaveBeenCalledWith('enableSSH');
    });

    it('lets a thread window query is-enabled', async () => {
      await harness.handlers.get('feature-flags:is-enabled')?.(threadEvent, 'enableSSH');
      expect(harness.flags.isEnabled).toHaveBeenCalledWith('enableSSH');
    });

    it('lets a thread window enumerate flags', async () => {
      await harness.handlers.get('feature-flags:get-all')?.(threadEvent);
      expect(harness.flags.getFlag).toHaveBeenCalledWith('enablessh');
    });
  });
});
