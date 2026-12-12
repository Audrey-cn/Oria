import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  fromWebContents: vi.fn(),
}));

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: harness.fromWebContents },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

interface WebContentsDoubleOptions {
  destroyed?: boolean;
}

let nextWebContentsId = 1;

function webContentsDouble(options: WebContentsDoubleOptions = {}) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const double = {
    id: nextWebContentsId++,
    isDestroyed: vi.fn(() => options.destroyed ?? false),
    findInPage: vi.fn(),
    stopFindInPage: vi.fn(),
    send: vi.fn(),
    on: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
    }),
    once: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
    }),
    off: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      listeners.set(
        name,
        list.filter((entry) => entry !== listener)
      );
    }),
    emit(name: string, ...args: unknown[]) {
      for (const listener of listeners.get(name) ?? []) {
        listener(...args);
      }
    },
    listenerCount(name: string) {
      return (listeners.get(name) ?? []).length;
    },
  };
  return double;
}

describe('find-in-page pure helpers', () => {
  it('projects Electron found-in-page results into the auditable wire shape', async () => {
    const { formatFoundInPage } = await import('@electron/modules/find-in-page');

    expect(formatFoundInPage(undefined)).toEqual({
      requestId: 0,
      activeMatchOrdinal: 0,
      matches: 0,
      finalUpdate: false,
    });
    expect(
      formatFoundInPage({ requestId: 7, activeMatchOrdinal: 3, matches: 12, finalUpdate: true })
    ).toEqual({ requestId: 7, activeMatchOrdinal: 3, matches: 12, finalUpdate: true });
    // Unknown extra Electron fields (selectionArea, ...) never leak through.
    expect(formatFoundInPage({ matches: 4, activeMatchOrdinal: 1 } as never)).toEqual({
      requestId: 0,
      activeMatchOrdinal: 1,
      matches: 4,
      finalUpdate: false,
    });
  });

  it('issues findInPage with normalized options', async () => {
    const { performFind } = await import('@electron/modules/find-in-page');
    const contents = webContentsDouble();

    performFind(contents as never, 'hello', undefined);
    expect(contents.findInPage).toHaveBeenCalledWith('hello', { forward: true, findNext: false });

    performFind(contents as never, 'hello', { forward: false, findNext: true });
    expect(contents.findInPage).toHaveBeenCalledWith('hello', { forward: false, findNext: true });
  });

  it('treats an empty query as stop-and-clear instead of searching', async () => {
    const { performFind } = await import('@electron/modules/find-in-page');
    const contents = webContentsDouble();

    performFind(contents as never, '', { forward: true, findNext: false });
    expect(contents.findInPage).not.toHaveBeenCalled();
    expect(contents.stopFindInPage).toHaveBeenCalledWith('clearSelection');
  });

  it('no-ops when the webContents is missing or destroyed', async () => {
    const { performFind, stopFind } = await import('@electron/modules/find-in-page');
    const destroyed = webContentsDouble({ destroyed: true });

    performFind(null, 'x', undefined);
    performFind(destroyed as never, 'x', undefined);
    stopFind(undefined);
    stopFind(destroyed as never);

    expect(destroyed.findInPage).not.toHaveBeenCalled();
    expect(destroyed.stopFindInPage).not.toHaveBeenCalled();
  });

  it('forwards found-in-page results to the same sender and uninstalls cleanly', async () => {
    const { installFoundInPageForwarder } = await import('@electron/modules/find-in-page');
    const contents = webContentsDouble();

    const uninstall = installFoundInPageForwarder(contents as never);
    expect(contents.listenerCount('found-in-page')).toBe(1);

    contents.emit('found-in-page', {}, { requestId: 2, activeMatchOrdinal: 1, matches: 5 });
    expect(contents.send).toHaveBeenCalledWith('find-in-page:result', {
      requestId: 2,
      activeMatchOrdinal: 1,
      matches: 5,
      finalUpdate: false,
    });

    uninstall();
    expect(contents.listenerCount('found-in-page')).toBe(0);
    contents.send.mockClear();
    contents.emit('found-in-page', {}, { matches: 9 });
    expect(contents.send).not.toHaveBeenCalled();
  });

  it('does not forward results once the sender is destroyed', async () => {
    const { installFoundInPageForwarder } = await import('@electron/modules/find-in-page');
    const contents = webContentsDouble();

    installFoundInPageForwarder(contents as never);
    contents.isDestroyed.mockReturnValue(true);
    contents.emit('found-in-page', {}, { matches: 3 });
    expect(contents.send).not.toHaveBeenCalled();
  });
});

describe('find-in-page IPC handlers', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.fromWebContents.mockReset();
    vi.clearAllMocks();
  });

  async function register() {
    const { registerFindInPageIpc } = await import('@electron/modules/find-in-page/ipc');
    registerFindInPageIpc();
  }

  it('registers exactly the start/stop channels', async () => {
    await register();
    expect([...harness.handlers.keys()].sort()).toEqual([
      'find-in-page:start',
      'find-in-page:stop',
    ]);
  });

  it('searches the sender window and confirms asynchronously-reported matches', async () => {
    await register();
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const result = harness.handlers.get('find-in-page:start')!(
      { sender: contents },
      'hello',
      undefined
    );

    expect(result).toEqual({ ok: true });
    expect(harness.fromWebContents).toHaveBeenCalledWith(contents);
    expect(contents.findInPage).toHaveBeenCalledWith('hello', { forward: true, findNext: false });
  });

  it('forwards found-in-page results back to the requesting sender only once', async () => {
    await register();
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });
    const start = harness.handlers.get('find-in-page:start')!;

    start({ sender: contents }, 'a', undefined);
    start({ sender: contents }, 'ab', undefined);
    expect(contents.listenerCount('found-in-page')).toBe(1);

    contents.emit(
      'found-in-page',
      {},
      { requestId: 3, activeMatchOrdinal: 2, matches: 8, finalUpdate: true }
    );
    expect(contents.send).toHaveBeenCalledWith('find-in-page:result', {
      requestId: 3,
      activeMatchOrdinal: 2,
      matches: 8,
      finalUpdate: true,
    });

    // Destroying the sender prunes the forwarder.
    contents.emit('destroyed');
    expect(contents.listenerCount('found-in-page')).toBe(0);
  });

  it('stops the find when the renderer sends an empty query', async () => {
    await register();
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const result = harness.handlers.get('find-in-page:start')!({ sender: contents }, '', undefined);

    expect(result).toEqual({ ok: true });
    expect(contents.findInPage).not.toHaveBeenCalled();
    expect(contents.stopFindInPage).toHaveBeenCalledWith('clearSelection');
  });

  it('rejects non-string queries as empty and coerces options defensively', async () => {
    await register();
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    harness.handlers.get('find-in-page:start')!({ sender: contents }, 42, 'not-an-object');
    expect(contents.findInPage).not.toHaveBeenCalled();
    expect(contents.stopFindInPage).toHaveBeenCalledWith('clearSelection');

    harness.handlers.get('find-in-page:start')!({ sender: contents }, 'x', {
      forward: false,
      findNext: 'yes',
      evil: true,
    });
    expect(contents.findInPage).toHaveBeenCalledWith('x', { forward: false, findNext: false });
  });

  it('fails closed when the sender has no live window', async () => {
    await register();
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue(null);

    const start = harness.handlers.get('find-in-page:start')!({ sender: contents }, 'x', undefined);
    const stop = harness.handlers.get('find-in-page:stop')!({ sender: contents });

    expect(start).toEqual({ ok: false, error: 'No window available for find-in-page.' });
    expect(stop).toEqual({ ok: false, error: 'No window available for find-in-page.' });
    expect(contents.findInPage).not.toHaveBeenCalled();
    expect(contents.stopFindInPage).not.toHaveBeenCalled();
  });

  it('stop clears the selection on the sender window', async () => {
    await register();
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const result = harness.handlers.get('find-in-page:stop')!({ sender: contents });

    expect(result).toEqual({ ok: true });
    expect(contents.stopFindInPage).toHaveBeenCalledWith('clearSelection');
  });
});

describe('find-in-page preload surface', () => {
  it('invokes the registered channels with the official trio shape', async () => {
    const { createFindInPageApi } = await import('@electron/preload-api/find-in-page');
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const on = vi.fn();
    const removeListener = vi.fn();
    const api = createFindInPageApi({ invoke, on, removeListener } as never);

    await api.findInPage('hello', { forward: true, findNext: false });
    await api.stopFindInPage();

    expect(invoke.mock.calls).toEqual([
      ['find-in-page:start', 'hello', { forward: true, findNext: false }],
      ['find-in-page:stop'],
    ]);

    const received: unknown[] = [];
    const unsubscribe = api.onFoundInPage((result) => received.push(result));
    expect(on).toHaveBeenCalledWith('find-in-page:result', expect.any(Function));

    const handler = on.mock.calls[0][1] as (event: unknown, result: unknown) => void;
    handler({}, { requestId: 1, activeMatchOrdinal: 2, matches: 3, finalUpdate: true });
    expect(received).toEqual([
      { requestId: 1, activeMatchOrdinal: 2, matches: 3, finalUpdate: true },
    ]);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('find-in-page:result', handler);
  });
});
