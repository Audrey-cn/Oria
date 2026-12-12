import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  entries: new Map<number, { type: 'main' | 'thread' }>(),
  mainSend: vi.fn(),
  threadSend: vi.fn(),
  shortcuts: new Map<string, () => void>(),
  registerShortcut: vi.fn<(key: string, callback: () => void) => boolean>(),
  closeBrowser: vi.fn<() => Promise<void>>(),
  quit: null as (() => void) | null,
}));

vi.mock('electron', () => ({
  app: {
    once: (_event: string, listener: () => void) => {
      harness.quit = listener;
    },
  },
  globalShortcut: {
    register: harness.registerShortcut,
    unregister: (key: string) => harness.shortcuts.delete(key),
  },
  BrowserWindow: {
    getAllWindows: () => [
      { webContents: { id: 1, send: harness.mainSend } },
      { webContents: { id: 2, send: harness.threadSend } },
    ],
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    },
  },
}));

vi.mock('../../electron/modules/browser/service', () => ({
  browserRuntimeService: { close: harness.closeBrowser },
}));

vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => harness.entries.get(id),
  },
}));

function event(senderId: number) {
  return { sender: { id: senderId, isDestroyed: () => false } };
}

async function registerHandlers() {
  const { registerComputerUseIpc } = await import('../../electron/modules/computer-use/ipc');
  registerComputerUseIpc();
}

beforeEach(async () => {
  vi.resetModules();
  harness.handlers.clear();
  harness.entries.clear();
  harness.entries.set(1, { type: 'main' });
  harness.entries.set(2, { type: 'thread' });
  harness.mainSend.mockReset();
  harness.threadSend.mockReset();
  harness.shortcuts.clear();
  harness.registerShortcut.mockReset().mockImplementation((key, callback) => {
    harness.shortcuts.set(key, callback);
    return true;
  });
  harness.closeBrowser.mockReset().mockResolvedValue(undefined);
  harness.quit = null;
  await registerHandlers();
});

describe('Computer Use emergency stop', () => {
  it.each(['CommandOrControl+.', 'Escape'])(
    'stops an active browser action with %s',
    async (key) => {
      const { startComputerUse, getComputerUseState } =
        await import('../../electron/modules/computer-use/service');
      expect(harness.shortcuts.size).toBe(0);
      startComputerUse('inspect');
      expect([...harness.shortcuts.keys()]).toEqual(['CommandOrControl+.', 'Escape']);

      harness.shortcuts.get(key)?.();

      expect(harness.closeBrowser).toHaveBeenCalledOnce();
      expect(getComputerUseState().isActive).toBe(false);
      expect(harness.shortcuts.size).toBe(0);
      expect(harness.mainSend).toHaveBeenLastCalledWith(
        'computer-use:state-changed',
        expect.objectContaining({ isActive: false })
      );
    }
  );

  it('releases both keys on IPC stop and app quit', async () => {
    await harness.handlers.get('computer-use:start')?.(event(1), 'inspect');
    expect(harness.shortcuts.size).toBe(2);
    await harness.handlers.get('computer-use:stop')?.(event(1));
    expect(harness.shortcuts.size).toBe(0);

    await harness.handlers.get('computer-use:start')?.(event(1), 'inspect');
    harness.quit?.();
    expect(harness.shortcuts.size).toBe(0);
  });

  it('rolls back a partially registered shortcut set when start throws', async () => {
    harness.registerShortcut
      .mockImplementationOnce((key, callback) => {
        harness.shortcuts.set(key, callback);
        return true;
      })
      .mockImplementationOnce(() => {
        throw new Error('Shortcut unavailable');
      });

    await expect(
      harness.handlers.get('computer-use:start')?.(event(1), 'inspect')
    ).resolves.toEqual({ ok: false, error: 'Shortcut unavailable' });
    expect(harness.shortcuts.size).toBe(0);
    await expect(harness.handlers.get('computer-use:get-state')?.(event(1))).resolves.toMatchObject(
      { isActive: false }
    );
  });
});

describe('Computer Use IPC security', () => {
  it('rejects state mutations and reads from non-main renderers', async () => {
    await expect(
      harness.handlers.get('computer-use:start')?.(event(2), 'inspect')
    ).resolves.toEqual(expect.objectContaining({ ok: false }));
    await expect(harness.handlers.get('computer-use:stop')?.(event(2))).resolves.toEqual(
      expect.objectContaining({ ok: false })
    );
    await expect(
      harness.handlers.get('computer-use:update-screenshot')?.(
        event(2),
        'data:image/png;base64,iVBORw0KGgo='
      )
    ).resolves.toEqual(expect.objectContaining({ ok: false }));
    await expect(harness.handlers.get('computer-use:get-state')?.(event(2))).resolves.toEqual(
      expect.objectContaining({ ok: false })
    );
  });

  it('accepts only bounded raster image data URLs', async () => {
    const update = harness.handlers.get('computer-use:update-screenshot');

    await expect(update?.(event(1), 'data:text/html;base64,PGgxPm5vPC9oMT4=')).resolves.toEqual(
      expect.objectContaining({ ok: false })
    );
    await expect(update?.(event(1), 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).resolves.toEqual(
      expect.objectContaining({ ok: false })
    );
    await expect(
      update?.(event(1), `data:image/png;base64,${'A'.repeat(23_000_000)}`)
    ).resolves.toEqual(expect.objectContaining({ ok: false }));

    await expect(update?.(event(1), 'data:image/png;base64,iVBORw0KGgo=')).resolves.toEqual({
      ok: true,
    });
  });

  it('broadcasts state only to main windows', async () => {
    await harness.handlers.get('computer-use:start')?.(event(1), 'inspect');

    expect(harness.mainSend).toHaveBeenCalledWith(
      'computer-use:state-changed',
      expect.objectContaining({ isActive: true, action: 'inspect' })
    );
    expect(harness.threadSend).not.toHaveBeenCalled();
  });
});
