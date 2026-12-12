import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  fromWebContents: vi.fn(),
  appOn: vi.fn(),
  getPath: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { on: harness.appOn, getPath: harness.getPath },
  BrowserWindow: { fromWebContents: harness.fromWebContents },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

const hookHarness = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock('react', () => ({
  useEffect: (effect: () => void | (() => void)) => {
    hookHarness.effects.push(effect);
  },
  useRef: <T>(initialValue: T) => ({ current: initialValue }),
}));

let nextWebContentsId = 1;

function webContentsDouble(options: { destroyed?: boolean } = {}) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const double = {
    id: nextWebContentsId++,
    isDestroyed: vi.fn(() => options.destroyed ?? false),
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
    emit(name: string, ...args: unknown[]) {
      for (const listener of listeners.get(name) ?? []) {
        listener(...args);
      }
    },
  };
  return double;
}

async function waitForCondition(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitForCondition timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'preview-watch-'));
}

// ─── Pure helpers ─────────────────────────────────────────────────────────

describe('preview-watch pure helpers', () => {
  it('normalizes paths, file URLs, and fails closed on bad input', async () => {
    const { normalizePreviewWatchPath } = await import('@electron/modules/preview-watch');

    expect(normalizePreviewWatchPath('/tmp/dir/notes.md')).toEqual({
      ok: true,
      filePath: '/tmp/dir/notes.md',
    });
    expect(normalizePreviewWatchPath('file:///tmp/dir/notes.md')).toEqual({
      ok: true,
      filePath: '/tmp/dir/notes.md',
    });
    expect(normalizePreviewWatchPath('notes.md')).toEqual({
      ok: true,
      filePath: path.resolve('notes.md'),
    });

    expect(normalizePreviewWatchPath(undefined).ok).toBe(false);
    expect(normalizePreviewWatchPath(42).ok).toBe(false);
    expect(normalizePreviewWatchPath('').ok).toBe(false);
    expect(normalizePreviewWatchPath('   ').ok).toBe(false);
    expect(normalizePreviewWatchPath('file:///tmp/%zz').ok).toBe(false);
  });

  it('filters watch events to the watched basename, treating missing names as potential matches', async () => {
    const { isWatchedFileChange } = await import('@electron/modules/preview-watch');

    expect(isWatchedFileChange(null, 'notes.md')).toBe(true);
    expect(isWatchedFileChange(undefined, 'notes.md')).toBe(true);
    expect(isWatchedFileChange('', 'notes.md')).toBe(true);
    expect(isWatchedFileChange('notes.md', 'notes.md')).toBe(true);
    expect(isWatchedFileChange('sub/notes.md', 'notes.md')).toBe(true);
    expect(isWatchedFileChange('other.md', 'notes.md')).toBe(false);
  });

  it('mints unguessable, unique base64url watch ids', async () => {
    const { randomPreviewWatchId } = await import('@electron/modules/preview-watch');

    const ids = new Set(Array.from({ length: 64 }, () => randomPreviewWatchId()));
    expect(ids.size).toBe(64);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    }
  });
});

// ─── Registry semantics (fake timers + injected fs port) ──────────────────

interface FakeWatchEntry {
  dir: string;
  listener: (filename: string | null) => void;
  closed: boolean;
}

function fakeFsPort(
  options: { fileExists?: boolean; isDirectory?: boolean; watchThrows?: boolean } = {}
) {
  const entries: FakeWatchEntry[] = [];
  const port = {
    watch(dir: string, listener: (filename: string | null) => void) {
      if (options.watchThrows) throw new Error('ENOENT');
      const entry: FakeWatchEntry = { dir, listener, closed: false };
      entries.push(entry);
      return {
        close: () => {
          entry.closed = true;
        },
      };
    },
    fileExists: vi.fn(() => options.fileExists ?? true),
    isDirectory: vi.fn(() => options.isDirectory ?? true),
  };
  return { port, entries };
}

describe('PreviewWatchRegistry semantics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits a debounced change payload for the watched file', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    const result = registry.watchFile('/tmp/dir/notes.md', (payload) => emitted.push(payload));

    expect(result).toEqual({ ok: true, id: result.ok ? result.id : '', path: '/tmp/dir/notes.md' });
    expect(result.ok && result.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.dir).toBe('/tmp/dir');

    entries[0]!.listener('notes.md');
    vi.advanceTimersByTime(119);
    expect(emitted).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([
      {
        id: result.ok ? result.id : '',
        path: '/tmp/dir/notes.md',
        url: pathToFileURL('/tmp/dir/notes.md').toString(),
      },
    ]);
  });

  it('coalesces rapid churn into a single debounced emit', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    registry.watchFile('/tmp/dir/notes.md', (payload) => emitted.push(payload));

    entries[0]!.listener('notes.md');
    vi.advanceTimersByTime(80);
    entries[0]!.listener('notes.md');
    vi.advanceTimersByTime(80);
    entries[0]!.listener('notes.md');
    vi.advanceTimersByTime(119);
    expect(emitted).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(emitted).toHaveLength(1);
  });

  it('ignores events for other files in the watched directory', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    registry.watchFile('/tmp/dir/notes.md', (payload) => emitted.push(payload));

    entries[0]!.listener('other.md');
    entries[0]!.listener('notes.md.tmp');
    vi.advanceTimersByTime(500);
    expect(emitted).toHaveLength(0);

    // Platforms that omit the filename still pass the debounce gate.
    entries[0]!.listener(null);
    vi.advanceTimersByTime(120);
    expect(emitted).toHaveLength(1);
  });

  it('skips the emit when the file no longer exists', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort({ fileExists: false });
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    registry.watchFile('/tmp/dir/notes.md', (payload) => emitted.push(payload));

    entries[0]!.listener('notes.md');
    vi.advanceTimersByTime(500);
    expect(emitted).toHaveLength(0);
    expect(port.fileExists).toHaveBeenCalledWith('/tmp/dir/notes.md');
  });

  it('rejects a non-directory watchDirectory target with an error envelope', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort({ isDirectory: false });
    const registry = new PreviewWatchRegistry({ fs: port });

    const result = registry.watchDirectory('/tmp/dir/notes.md', () => undefined);

    expect(result).toEqual({ ok: false, error: 'Not a directory: /tmp/dir/notes.md' });
    expect(entries).toHaveLength(0);
    expect(registry.size).toBe(0);
  });

  it('watches directories without the file-existence gate', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort({ fileExists: false });
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    const result = registry.watchDirectory('/tmp/dir', (payload) => emitted.push(payload));

    expect(result.ok).toBe(true);
    entries[0]!.listener('anything');
    vi.advanceTimersByTime(120);
    expect(emitted).toHaveLength(1);
    expect(port.fileExists).not.toHaveBeenCalled();
  });

  it('fails closed on invalid watch input', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const registry = new PreviewWatchRegistry({ fs: port });

    expect(registry.watchFile('', () => undefined).ok).toBe(false);
    expect(registry.watchFile(42, () => undefined).ok).toBe(false);
    expect(registry.watchDirectory('   ', () => undefined).ok).toBe(false);
    expect(entries).toHaveLength(0);
  });

  it('reports an error envelope when the directory cannot be watched', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port } = fakeFsPort({ watchThrows: true });
    const registry = new PreviewWatchRegistry({ fs: port });

    const result = registry.watchFile('/missing/dir/notes.md', () => undefined);

    expect(result).toEqual({ ok: false, error: 'Cannot watch directory: /missing/dir' });
    expect(registry.size).toBe(0);
  });

  it('stops by id, returns false for unknown ids, and clears pending timers', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    const result = registry.watchFile('/tmp/dir/notes.md', (payload) => emitted.push(payload));
    if (!result.ok) throw new Error('expected watch to start');

    // A pending debounce timer must not survive stop.
    entries[0]!.listener('notes.md');
    expect(registry.stop(result.id)).toBe(true);
    vi.advanceTimersByTime(500);
    expect(emitted).toHaveLength(0);
    expect(entries[0]!.closed).toBe(true);
    expect(registry.size).toBe(0);

    expect(registry.stop(result.id)).toBe(false);
    expect(registry.stop('never-issued')).toBe(false);
    expect(registry.stop(123)).toBe(false);
    expect(registry.stop(null)).toBe(false);
  });

  it('keeps sibling watches in the same directory independent', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const emittedA: Array<{ id: string }> = [];
    const emittedB: Array<{ id: string }> = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    const watchA = registry.watchFile('/tmp/dir/a.md', (payload) => emittedA.push(payload));
    const watchB = registry.watchFile('/tmp/dir/b.md', (payload) => emittedB.push(payload));
    if (!watchA.ok || !watchB.ok) throw new Error('expected both watches to start');
    expect(watchA.id).not.toBe(watchB.id);

    entries[0]!.listener('a.md');
    vi.advanceTimersByTime(120);
    expect(emittedA).toHaveLength(1);
    expect(emittedB).toHaveLength(0);
  });

  it('closeAll closes every watcher and clears every pending timer', async () => {
    const { PreviewWatchRegistry } = await import('@electron/modules/preview-watch');
    const { port, entries } = fakeFsPort();
    const emitted: unknown[] = [];
    const registry = new PreviewWatchRegistry({ fs: port });

    registry.watchFile('/tmp/dir/a.md', (payload) => emitted.push(payload));
    registry.watchDirectory('/tmp/dir', (payload) => emitted.push(payload));
    expect(registry.size).toBe(2);

    entries[0]!.listener('a.md');
    registry.closeAll();
    vi.advanceTimersByTime(500);

    expect(emitted).toHaveLength(0);
    expect(entries.every((entry) => entry.closed)).toBe(true);
    expect(registry.size).toBe(0);
  });
});

// ─── IPC routing (real node:fs against temp dirs) ─────────────────────────

describe('preview-watch IPC handlers', () => {
  const tempDirs: string[] = [];
  let appData: string;

  beforeEach(async () => {
    harness.handlers.clear();
    harness.fromWebContents.mockReset();
    harness.appOn.mockClear();
    appData = trackTempDir();
    harness.getPath.mockReturnValue(appData);
    const { registerPreviewWatchIpc } = await import('@electron/modules/preview-watch/ipc');
    registerPreviewWatchIpc();
  });

  afterEach(async () => {
    const { closePreviewWatchers, setPreviewWatchFsForTesting } =
      await import('@electron/modules/preview-watch/ipc');
    closePreviewWatchers();
    setPreviewWatchFsForTesting(null);
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function trackTempDir(): string {
    const dir = fs.realpathSync(makeTempDir());
    tempDirs.push(dir);
    return dir;
  }

  interface FakeWatchRecord {
    dir: string;
    listener: (filename: string | null) => void;
    closed: boolean;
  }

  /**
   * Deterministic fs port for IPC tests: the assertions here target routing,
   * envelopes, and lifecycle — not OS file-watch delivery, whose latency on
   * macOS is load-dependent and made real-fs variants of these tests flaky.
   * Watch semantics (debounce, basename filter, existence gate) stay covered
   * by the registry section above against the same port shape.
   */
  async function installFakeFsPort(): Promise<FakeWatchRecord[]> {
    const { setPreviewWatchFsForTesting } = await import('@electron/modules/preview-watch/ipc');
    const records: FakeWatchRecord[] = [];
    setPreviewWatchFsForTesting({
      watch(dir, listener) {
        const record: FakeWatchRecord = { dir, listener, closed: false };
        records.push(record);
        return {
          close: () => {
            record.closed = true;
          },
        };
      },
      fileExists: () => true,
      isDirectory: () => true,
    });
    return records;
  }

  it('registers exactly the three invoke channels and installs the quit hook', () => {
    expect([...harness.handlers.keys()].sort()).toEqual([
      'preview-watch:directory',
      'preview-watch:file',
      'preview-watch:stop',
    ]);
    expect(harness.appOn).toHaveBeenCalledWith('will-quit', expect.any(Function));
  });

  it('watches a preview file and forwards the debounced change to the sender window', async () => {
    const records = await installFakeFsPort();
    const filePath = path.join(appData, 'notes.md');
    fs.writeFileSync(filePath, 'v1');

    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const result = (await harness.handlers.get('preview-watch:file')!(
      { sender: contents },
      filePath
    )) as {
      ok: boolean;
      id?: string;
      path?: string;
    };

    expect(result.ok).toBe(true);
    expect(result.path).toBe(filePath);
    expect(harness.fromWebContents).toHaveBeenCalledWith(contents);
    expect(records).toHaveLength(1);
    expect(records[0].dir).toBe(path.dirname(filePath));

    records[0].listener('notes.md');
    await waitForCondition(() => contents.send.mock.calls.length > 0);

    expect(contents.send).toHaveBeenCalledWith('preview-watch:changed', {
      id: result.id,
      path: filePath,
      url: pathToFileURL(filePath).toString(),
    });
  });

  it('fails closed on invalid input without crashing', async () => {
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const empty = (await harness.handlers.get('preview-watch:file')!({ sender: contents }, '')) as {
      ok: boolean;
      error?: string;
    };
    expect(empty.ok).toBe(false);
    expect(empty.error).toBeTruthy();

    const missingParent = (await harness.handlers.get('preview-watch:file')!(
      { sender: contents },
      path.join(appData, 'no-such-dir', 'file.md')
    )) as { ok: boolean; error?: string };
    expect(missingParent.ok).toBe(false);

    const notADirectory = (await harness.handlers.get('preview-watch:directory')!(
      { sender: contents },
      path.join(appData, 'no-such-dir')
    )) as { ok: boolean; error?: string };
    expect(notADirectory.ok).toBe(false);
    expect(notADirectory.error).toContain('outside the workspace or app data');
    const outside = trackTempDir();
    const file = path.join(appData, 'notes.md');
    fs.writeFileSync(file, 'text');
    await expect(
      harness.handlers.get('preview-watch:directory')!({ sender: contents }, file)
    ).resolves.toEqual({ ok: false, error: 'Invalid preview watch target.' });
    await expect(
      harness.handlers.get('preview-watch:directory')!({ sender: contents }, outside)
    ).resolves.toEqual({
      ok: false,
      error: 'Preview watch path is outside the workspace or app data.',
    });

    expect(contents.send).not.toHaveBeenCalled();
  });

  it('fails closed when the sender has no live window', async () => {
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue(null);

    const file = await harness.handlers.get('preview-watch:file')!(
      { sender: contents },
      '/tmp/x.md'
    );
    const dir = await harness.handlers.get('preview-watch:directory')!(
      { sender: contents },
      '/tmp'
    );
    const stop = await harness.handlers.get('preview-watch:stop')!({ sender: contents }, 'any');

    const expected = { ok: false, error: 'No window available for preview watch.' };
    expect(file).toEqual(expected);
    expect(dir).toEqual(expected);
    expect(stop).toEqual(expected);
  });

  it('stops by id per sender: true once, then false', async () => {
    const dir = appData;
    const filePath = path.join(dir, 'notes.md');
    fs.writeFileSync(filePath, 'v1');

    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const started = (await harness.handlers.get('preview-watch:file')!(
      { sender: contents },
      filePath
    )) as {
      ok: boolean;
      id?: string;
    };
    if (!started.ok || !started.id) throw new Error('expected watch to start');

    expect(
      await harness.handlers.get('preview-watch:stop')!({ sender: contents }, started.id)
    ).toEqual({
      ok: true,
      stopped: true,
    });
    expect(
      await harness.handlers.get('preview-watch:stop')!({ sender: contents }, started.id)
    ).toEqual({
      ok: true,
      stopped: false,
    });
    expect(
      await harness.handlers.get('preview-watch:stop')!({ sender: contents }, 'never-issued')
    ).toEqual({
      ok: true,
      stopped: false,
    });

    // The stopped watch must not emit even when the file changes.
    fs.writeFileSync(filePath, 'v2');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(contents.send).not.toHaveBeenCalled();
  });

  it('reports stopped:false for a sender that never watched', async () => {
    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    expect(
      await harness.handlers.get('preview-watch:stop')!({ sender: contents }, 'some-id')
    ).toEqual({
      ok: true,
      stopped: false,
    });
  });

  it('watches a directory for entry churn', async () => {
    const records = await installFakeFsPort();
    const dir = path.join(appData, 'plugins');
    fs.mkdirSync(dir);

    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const result = (await harness.handlers.get('preview-watch:directory')!(
      { sender: contents },
      dir
    )) as {
      ok: boolean;
      id?: string;
      path?: string;
    };
    expect(result.ok).toBe(true);
    expect(result.path).toBe(dir);
    expect(records).toHaveLength(1);

    records[0].listener('new-folder-signal.txt');
    await waitForCondition(() => contents.send.mock.calls.length > 0);

    expect(contents.send).toHaveBeenCalledWith('preview-watch:changed', {
      id: result.id,
      path: dir,
      url: pathToFileURL(dir).toString(),
    });
  });

  it('forwards change events only to the sender that created the watch', async () => {
    const records = await installFakeFsPort();
    const filePath = path.join(appData, 'notes.md');
    fs.writeFileSync(filePath, 'v1');

    const senderA = webContentsDouble();
    const senderB = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: senderA });

    const started = (await harness.handlers.get('preview-watch:file')!(
      { sender: senderA },
      filePath
    )) as {
      ok: boolean;
      id?: string;
    };
    if (!started.ok) throw new Error('expected watch to start');
    expect(records).toHaveLength(1);

    records[0].listener('notes.md');
    await waitForCondition(() => senderA.send.mock.calls.length > 0);

    expect(senderA.send).toHaveBeenCalledTimes(1);
    expect(senderB.send).not.toHaveBeenCalled();
  });

  it('prunes watches when the sender webContents is destroyed', async () => {
    const records = await installFakeFsPort();
    const filePath = path.join(appData, 'notes.md');
    fs.writeFileSync(filePath, 'v1');

    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const started = (await harness.handlers.get('preview-watch:file')!(
      { sender: contents },
      filePath
    )) as {
      ok: boolean;
      id?: string;
    };
    if (!started.ok || !started.id) throw new Error('expected watch to start');
    expect(records).toHaveLength(1);

    contents.emit('destroyed');

    // The OS watcher closes with the sender, so no further events can be
    // scheduled, and the sender's registry is gone with it.
    expect(records[0].closed).toBe(true);
    expect(
      await harness.handlers.get('preview-watch:stop')!({ sender: contents }, started.id)
    ).toEqual({
      ok: true,
      stopped: false,
    });
  });

  it('closePreviewWatchers tears down every active watch on quit', async () => {
    const dir = appData;
    const filePath = path.join(dir, 'notes.md');
    fs.writeFileSync(filePath, 'v1');

    const contents = webContentsDouble();
    harness.fromWebContents.mockReturnValue({ isDestroyed: () => false, webContents: contents });

    const started = (await harness.handlers.get('preview-watch:file')!(
      { sender: contents },
      filePath
    )) as {
      ok: boolean;
      id?: string;
    };
    if (!started.ok || !started.id) throw new Error('expected watch to start');

    const { closePreviewWatchers } = await import('@electron/modules/preview-watch/ipc');
    closePreviewWatchers();

    fs.writeFileSync(filePath, 'v2');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(contents.send).not.toHaveBeenCalled();

    // The registry is gone with it: stopping afterwards reports false.
    expect(
      await harness.handlers.get('preview-watch:stop')!({ sender: contents }, started.id)
    ).toEqual({
      ok: true,
      stopped: false,
    });
  });
});

// ─── Preload surface ──────────────────────────────────────────────────────

describe('preview-watch preload surface', () => {
  it('invokes the exact channels with positional args and supports subscribe/unsubscribe', async () => {
    const { createPreviewWatchApi } = await import('@electron/preload-api/preview-watch');

    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const on = vi.fn();
    const removeListener = vi.fn();
    const api = createPreviewWatchApi({ invoke, on, removeListener } as never);

    await api.watchPreviewFile('/tmp/dir/notes.md');
    await api.watchDirectory('/tmp/dir');
    await api.stopPreviewFileWatch('watch-id');

    expect(invoke.mock.calls).toEqual([
      ['preview-watch:file', '/tmp/dir/notes.md'],
      ['preview-watch:directory', '/tmp/dir'],
      ['preview-watch:stop', 'watch-id'],
    ]);

    const callback = vi.fn();
    const unsubscribe = api.onPreviewFileChanged(callback);
    expect(on).toHaveBeenCalledTimes(1);
    expect(on.mock.calls[0]![0]).toBe('preview-watch:changed');

    const handler = on.mock.calls[0]![1] as (event: unknown, payload: unknown) => void;
    const payload = { id: 'w1', path: '/tmp/dir/notes.md', url: 'file:///tmp/dir/notes.md' };
    handler({}, payload);
    expect(callback).toHaveBeenCalledWith(payload);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('preview-watch:changed', handler);
  });
});

// ─── Renderer hook (smoke-level, mocked React) ────────────────────────────

interface FakeBridge {
  watchPreviewFile: ReturnType<typeof vi.fn>;
  stopPreviewFileWatch: ReturnType<typeof vi.fn>;
  onPreviewFileChanged: ReturnType<typeof vi.fn>;
  changeCallbacks: Array<(payload: { id: string; path: string; url: string }) => void>;
  unsubscribes: number;
}

function fakeBridge(watchResult: { ok: boolean; id?: string } = { ok: true, id: 'watch-1' }) {
  const bridge: FakeBridge = {
    watchPreviewFile: vi.fn(() => Promise.resolve(watchResult)),
    stopPreviewFileWatch: vi.fn(() => Promise.resolve({ ok: true, stopped: true })),
    onPreviewFileChanged: vi.fn(),
    changeCallbacks: [],
    unsubscribes: 0,
  };
  bridge.onPreviewFileChanged.mockImplementation(
    (callback: (payload: { id: string; path: string; url: string }) => void) => {
      bridge.changeCallbacks.push(callback);
      return () => {
        bridge.unsubscribes += 1;
      };
    }
  );
  return bridge;
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('usePreviewFileWatch renderer hook', () => {
  type UsePreviewFileWatch = (
    watchPath: string | null,
    onReload: () => void,
    bridge?: FakeBridge
  ) => void;
  let usePreviewFileWatchImpl: UsePreviewFileWatch = () => undefined;

  beforeEach(async () => {
    hookHarness.effects = [];
    vi.clearAllMocks();
    ({ usePreviewFileWatch: usePreviewFileWatchImpl } =
      await import('@/modules/oria-shell/hooks/usePreviewFileWatch'));
  });

  function useMountedPreviewWatch(
    watchPath: string | null,
    onReload: () => void,
    bridge: FakeBridge
  ): () => void {
    usePreviewFileWatchImpl(watchPath, onReload, bridge);
    const cleanups: Array<void | (() => void)> = [];
    for (const effect of hookHarness.effects) {
      cleanups.push(effect());
    }
    return () => {
      for (const cleanup of cleanups) {
        if (typeof cleanup === 'function') cleanup();
      }
    };
  }

  it('watches the open preview path, reloads only on the matching id, and stops on unmount', async () => {
    const bridge = fakeBridge({ ok: true, id: 'watch-1' });
    const onReload = vi.fn();

    const unmount = useMountedPreviewWatch('/tmp/dir/notes.md', onReload, bridge);
    await flushMicrotasks();

    expect(bridge.watchPreviewFile).toHaveBeenCalledWith('/tmp/dir/notes.md');
    expect(bridge.changeCallbacks).toHaveLength(1);

    const emit = bridge.changeCallbacks[0]!;
    emit({ id: 'some-other-watch', path: '/tmp/dir/notes.md', url: 'file:///tmp/dir/notes.md' });
    expect(onReload).not.toHaveBeenCalled();

    emit({ id: 'watch-1', path: '/tmp/dir/notes.md', url: 'file:///tmp/dir/notes.md' });
    expect(onReload).toHaveBeenCalledTimes(1);

    unmount();
    expect(bridge.stopPreviewFileWatch).toHaveBeenCalledWith('watch-1');
    expect(bridge.unsubscribes).toBe(1);
  });

  it('stops an in-flight watch granted after unmount', async () => {
    let grantWatch!: (result: { ok: boolean; id?: string }) => void;
    const bridge = fakeBridge();
    bridge.watchPreviewFile.mockReturnValue(
      new Promise((resolve) => {
        grantWatch = resolve;
      })
    );
    const onReload = vi.fn();

    const unmount = useMountedPreviewWatch('/tmp/dir/notes.md', onReload, bridge);
    unmount();

    grantWatch({ ok: true, id: 'late-watch' });
    await flushMicrotasks();

    expect(bridge.stopPreviewFileWatch).toHaveBeenCalledWith('late-watch');
    expect(onReload).not.toHaveBeenCalled();
  });

  it('does not watch without a path or when the watch fails to start', async () => {
    const noPathBridge = fakeBridge();
    const unmountNoPath = useMountedPreviewWatch(null, vi.fn(), noPathBridge);
    await flushMicrotasks();
    expect(noPathBridge.watchPreviewFile).not.toHaveBeenCalled();
    unmountNoPath();
    expect(noPathBridge.stopPreviewFileWatch).not.toHaveBeenCalled();

    const failingBridge = fakeBridge({ ok: false });
    const onReload = vi.fn();
    const unmount = useMountedPreviewWatch('/tmp/dir/notes.md', onReload, failingBridge);
    await flushMicrotasks();
    for (const emit of failingBridge.changeCallbacks) {
      emit({ id: 'anything', path: '/tmp/dir/notes.md', url: 'file:///tmp/dir/notes.md' });
    }
    expect(onReload).not.toHaveBeenCalled();
    unmount();
    expect(failingBridge.stopPreviewFileWatch).not.toHaveBeenCalled();
  });
});
