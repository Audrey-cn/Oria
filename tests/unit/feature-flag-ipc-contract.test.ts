import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) =>
      id === 1 ? { id: 'main', webContentsId: 1, type: 'main' } : undefined,
  },
}));

import { registerFeatureFlagHandlers } from '@electron/ipc/handlers/featureFlagHandlers';

// feature-flags:set is main-window-only; reads stay open to every window.
const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

describe('feature flag IPC contract', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerFeatureFlagHandlers();
  });

  it('enumerates the desktop capability flag defaults', async () => {
    const getAll = handlers.get('feature-flags:get-all');
    expect(getAll).toBeDefined();
    await expect(getAll?.()).resolves.toMatchObject({
      enablecomputeruse: true,
      enablebrowser: true,
      enablessh: true,
    });
  });

  it('mutates only main-authoritative runtime capability flags', async () => {
    const set = handlers.get('feature-flags:set');
    const get = handlers.get('feature-flags:get');

    await expect(set?.(mainEvent, 'enableComputerUse', false)).resolves.toBe(true);
    await expect(get?.({}, 'enableComputerUse')).resolves.toBe(false);
    await expect(set?.(mainEvent, 'enableComputerUse', true)).resolves.toBe(true);
    await expect(get?.({}, 'enableComputerUse')).resolves.toBe(true);
  });

  it('fails explicitly for flags without a main-process runtime gate', async () => {
    const set = handlers.get('feature-flags:set');

    await expect(set?.(mainEvent, 'enableBrowser', false)).rejects.toThrow(/cannot be changed/i);
    await expect(set?.(mainEvent, 'enableSSH', 'false')).rejects.toThrow(/cannot be changed/i);
  });

  it('keeps runtime enableSSH toggles working (set then read back)', async () => {
    const set = handlers.get('feature-flags:set');
    const get = handlers.get('feature-flags:get');

    await expect(set?.(mainEvent, 'enableSSH', true)).resolves.toBe(true);
    await expect(get?.({}, 'enableSSH')).resolves.toBe(true);
    await expect(set?.(mainEvent, 'enableSSH', false)).resolves.toBe(true);
    await expect(get?.({}, 'enableSSH')).resolves.toBe(false);
  });
});
