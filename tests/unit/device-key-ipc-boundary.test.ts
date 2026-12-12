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
  getDeviceKey: vi.fn(),
  generateDeviceKey: vi.fn(),
  rotateDeviceKey: vi.fn(),
  signPayload: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/device-key/service', () => ({
  getDeviceKey: harness.getDeviceKey,
  generateDeviceKey: harness.generateDeviceKey,
  rotateDeviceKey: harness.rotateDeviceKey,
  signPayload: harness.signPayload,
}));

const pair = {
  deviceId: 'device-1',
  deviceKey: 'never-leave-main',
  enrollmentKey: 'never-leave-main-either',
  createdAt: 1,
  lastUsedAt: null,
};

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

// `generate` and `rotate` replace the machine identity; `sign` is a signing
// oracle over caller-supplied bytes and also rewrites `lastUsedAt`.
const guardedChannels: Array<[string, 'generateDeviceKey' | 'rotateDeviceKey' | 'signPayload']> = [
  ['device-key:generate', 'generateDeviceKey'],
  ['device-key:rotate', 'rotateDeviceKey'],
  ['device-key:sign', 'signPayload'],
];

describe('device key IPC boundary', () => {
  beforeAll(async () => {
    const { registerDeviceKeyIpc } = await import('@electron/modules/device-key/ipc');
    registerDeviceKeyIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    harness.getDeviceKey.mockReturnValue(pair);
    harness.generateDeviceKey.mockReturnValue(pair);
    harness.rotateDeviceKey.mockReturnValue(pair);
    harness.signPayload.mockReturnValue('signature');
  });

  describe.each(guardedChannels)('%s', (channel, method) => {
    const arg = channel === 'device-key:sign' ? 'attacker-controlled payload' : undefined;

    it.each(nonMainEvents)('rejects a %s without touching the key service', async (event) => {
      await expect(harness.handlers.get(channel)?.(event, arg)).resolves.toEqual({
        ok: false,
        error: 'Main window access required.',
      });
      expect(harness[method]).not.toHaveBeenCalled();
    });

    it('allows the main window through to the key service', async () => {
      await harness.handlers.get(channel)?.(mainEvent, arg);
      expect(harness[method]).toHaveBeenCalledTimes(1);
      if (channel === 'device-key:sign') {
        expect(harness.signPayload).toHaveBeenCalledWith(arg);
      }
    });
  });

  it('never returns key material to the main window', async () => {
    await expect(harness.handlers.get('device-key:rotate')?.(mainEvent)).resolves.toEqual({
      deviceId: 'device-1',
      createdAt: 1,
      lastUsedAt: null,
    });
  });

  it('keeps device metadata readable from a thread window', async () => {
    await expect(
      harness.handlers.get('device-key:get')?.({ sender: { id: 2, isDestroyed: () => false } })
    ).resolves.toEqual({ deviceId: 'device-1', createdAt: 1, lastUsedAt: null });
    expect(harness.generateDeviceKey).not.toHaveBeenCalled();
    expect(harness.rotateDeviceKey).not.toHaveBeenCalled();
    expect(harness.signPayload).not.toHaveBeenCalled();
  });
});
