import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  fromWebContents: vi.fn(),
  // Replaced per-test in the IPC suites' beforeEach before registration.
  userDataDir: '/tmp/zoom-userdata-uninitialized',
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name !== 'userData') throw new Error(`unexpected getPath(${name})`);
      return harness.userDataDir;
    }),
  },
  BrowserWindow: { fromWebContents: harness.fromWebContents },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      harness.listeners.set(channel, listener);
    }),
  },
}));

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ─── Fakes ────────────────────────────────────────────────────────────────

type FakeCall =
  { kind: 'setZoomLevel'; level: number } | { kind: 'send'; channel: string; payload: unknown };

function fakeWebContents(options: { zoomLevel?: number; destroyed?: boolean } = {}) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const calls: FakeCall[] = [];
  let zoomLevel = options.zoomLevel ?? 0;

  const webContents = {
    calls,
    isDestroyed: vi.fn(() => options.destroyed ?? false),
    getZoomLevel: vi.fn(() => zoomLevel),
    setZoomLevel: vi.fn((level: number) => {
      calls.push({ kind: 'setZoomLevel' as const, level });
      zoomLevel = level;
    }),
    send: vi.fn((channel: string, payload: unknown) => {
      calls.push({ kind: 'send' as const, channel, payload });
    }),
    on: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
    }),
    emit(name: string, ...args: unknown[]) {
      for (const listener of listeners.get(name) ?? []) {
        listener(...args);
      }
    },
    listenerNames: () => [...listeners.keys()],
  };
  return webContents;
}

function fakeWindow(
  webContents: ReturnType<typeof fakeWebContents>,
  options: { destroyed?: boolean } = {}
) {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  const window = {
    webContents,
    isDestroyed: vi.fn(() => options.destroyed ?? false),
    on: vi.fn((name: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
    }),
    emit(name: string, ...args: unknown[]) {
      for (const listener of listeners.get(name) ?? []) {
        listener(...args);
      }
    },
    listenerNames: () => [...listeners.keys()],
  };
  return window;
}

function fakeZoomPort(initialLevel = 0) {
  const calls: Array<'set' | 'notify'> = [];
  let level = initialLevel;
  const port = {
    calls,
    payloads: [] as Array<{ level: number; percent: number }>,
    getZoomLevel: vi.fn(() => level),
    setZoomLevel: vi.fn((next: number) => {
      calls.push('set');
      level = next;
    }),
    notifyZoomChanged: vi.fn((payload: { level: number; percent: number }) => {
      calls.push('notify');
      port.payloads.push(payload);
    }),
  };
  return port;
}

// ─── 1. Official math table ───────────────────────────────────────────────

describe('zoom pure math (official table)', () => {
  it('exposes the official constants', async () => {
    const zoom = await import('@electron/modules/zoom');

    expect(zoom.ZOOM_FACTOR_BASE).toBe(1.2);
    expect(zoom.MIN_ZOOM_LEVEL).toBe(-9);
    expect(zoom.MAX_ZOOM_LEVEL).toBe(9);
    expect(zoom.ZOOM_STEP).toBe(0.1);
    expect(zoom.DEFAULT_ZOOM_LEVEL).toBe(0);
    // The ship default renders as the Appearance 100% preset.
    expect(zoom.zoomLevelToPercent(zoom.DEFAULT_ZOOM_LEVEL)).toBe(100);
  });

  it('clamps levels into [-9, 9] and falls back to the default on non-finite', async () => {
    const { clampZoomLevel, DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');

    expect(clampZoomLevel(0)).toBe(0);
    expect(clampZoomLevel(4.5)).toBe(4.5);
    expect(clampZoomLevel(9)).toBe(9);
    expect(clampZoomLevel(-9)).toBe(-9);
    expect(clampZoomLevel(9.5)).toBe(9);
    expect(clampZoomLevel(-9.5)).toBe(-9);
    expect(clampZoomLevel(Number.NaN)).toBe(DEFAULT_ZOOM_LEVEL);
    expect(clampZoomLevel(Number.POSITIVE_INFINITY)).toBe(DEFAULT_ZOOM_LEVEL);
    expect(clampZoomLevel(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_ZOOM_LEVEL);
  });

  it('converts levels to rounded percents on the official 1.2 grid', async () => {
    const { zoomLevelToPercent, DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');

    expect(zoomLevelToPercent(0)).toBe(100);
    expect(zoomLevelToPercent(1)).toBe(120);
    expect(zoomLevelToPercent(-1)).toBe(83);
    expect(zoomLevelToPercent(0.5)).toBe(110);
    expect(zoomLevelToPercent(3)).toBe(173);
    expect(zoomLevelToPercent(9)).toBe(516);
    expect(zoomLevelToPercent(-9)).toBe(19);
    expect(zoomLevelToPercent(DEFAULT_ZOOM_LEVEL)).toBe(100);
    // Out-of-range input clamps before conversion.
    expect(zoomLevelToPercent(42)).toBe(516);
    expect(zoomLevelToPercent(-42)).toBe(19);
  });

  it('converts percents to levels with the official default fallbacks', async () => {
    const { percentToZoomLevel, DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');

    expect(percentToZoomLevel(100)).toBe(0);
    expect(percentToZoomLevel(120)).toBeCloseTo(1, 12);
    expect(percentToZoomLevel(90)).toBeCloseTo(Math.log(0.9) / Math.log(1.2), 12);
    // Non-finite or ≤ 0 → ship default (official semantics).
    expect(percentToZoomLevel(Number.NaN)).toBe(DEFAULT_ZOOM_LEVEL);
    expect(percentToZoomLevel(Number.POSITIVE_INFINITY)).toBe(DEFAULT_ZOOM_LEVEL);
    expect(percentToZoomLevel(0)).toBe(DEFAULT_ZOOM_LEVEL);
    expect(percentToZoomLevel(-100)).toBe(DEFAULT_ZOOM_LEVEL);
  });

  it('round-trips percent → level → percent on the official grid', async () => {
    const { percentToZoomLevel, zoomLevelToPercent } = await import('@electron/modules/zoom');

    for (const percent of [50, 83, 90, 100, 110, 120, 144, 200]) {
      expect(zoomLevelToPercent(percentToZoomLevel(percent))).toBe(percent);
    }
    // Off-grid percents land on the nearest grid point through the clamp.
    expect(zoomLevelToPercent(percentToZoomLevel(19))).toBe(19); // clamps to -9
    expect(zoomLevelToPercent(percentToZoomLevel(516))).toBe(516); // clamps to 9
  });
});

// ─── 2. Apply funnel ──────────────────────────────────────────────────────

describe('zoom apply funnel', () => {
  it('sets BEFORE it notifies and returns the clamped level', async () => {
    const { applyZoomLevel } = await import('@electron/modules/zoom');
    const port = fakeZoomPort();

    const result = applyZoomLevel(port, 3);

    expect(result).toBe(3);
    expect(port.calls).toEqual(['set', 'notify']);
    expect(port.setZoomLevel).toHaveBeenCalledWith(3);
    expect(port.payloads).toEqual([{ level: 3, percent: 173 }]);
  });

  it('clamps out-of-range levels and notifies the clamped payload', async () => {
    const { applyZoomLevel } = await import('@electron/modules/zoom');
    const port = fakeZoomPort();

    expect(applyZoomLevel(port, 999)).toBe(9);
    expect(applyZoomLevel(port, -999)).toBe(-9);

    expect(port.payloads).toEqual([
      { level: 9, percent: 516 },
      { level: -9, percent: 19 },
    ]);
  });

  it('falls back to the 100% default for non-finite input', async () => {
    const { applyZoomLevel, DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');
    const port = fakeZoomPort();

    const result = applyZoomLevel(port, Number.NaN);

    expect(result).toBe(DEFAULT_ZOOM_LEVEL);
    expect(port.payloads).toEqual([{ level: DEFAULT_ZOOM_LEVEL, percent: 100 }]);
  });
});

// ─── 3. Re-assert wiring ──────────────────────────────────────────────────

describe('zoom re-assert wiring', () => {
  it('lists the official per-platform window events', async () => {
    const { zoomReassertWindowEvents } = await import('@electron/modules/zoom');

    expect(zoomReassertWindowEvents('darwin')).toEqual(['show', 'restore', 'resized', 'moved']);
    expect(zoomReassertWindowEvents('win32')).toEqual(['show', 'restore', 'resized', 'moved']);
    expect(zoomReassertWindowEvents('linux')).toEqual(['show', 'restore', 'resize', 'move']);
  });

  it('re-asserts immediately on show/restore/resized/moved', async () => {
    const { installZoomReassertOnWindowEvents } = await import('@electron/modules/zoom');
    const win = fakeWindow(fakeWebContents());
    const reassert = vi.fn();

    installZoomReassertOnWindowEvents(win, reassert, 'darwin');

    win.emit('show');
    win.emit('restore');
    win.emit('resized');
    win.emit('moved');
    expect(reassert).toHaveBeenCalledTimes(4);
  });

  it('debounces Linux resize/move into one re-assert per drag', async () => {
    vi.useFakeTimers();
    try {
      const { installZoomReassertOnWindowEvents, ZOOM_RESIZE_REASSERT_DELAY_MS } =
        await import('@electron/modules/zoom');
      const win = fakeWindow(fakeWebContents());
      const reassert = vi.fn();

      installZoomReassertOnWindowEvents(win, reassert, 'linux');

      win.emit('resize');
      win.emit('move');
      win.emit('resize');
      expect(reassert).not.toHaveBeenCalled();

      vi.advanceTimersByTime(ZOOM_RESIZE_REASSERT_DELAY_MS);
      expect(reassert).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips destroyed windows and tolerates a null window', async () => {
    vi.useFakeTimers();
    try {
      const { installZoomReassertOnWindowEvents, ZOOM_RESIZE_REASSERT_DELAY_MS } =
        await import('@electron/modules/zoom');
      const reassert = vi.fn();

      const destroyed = fakeWindow(fakeWebContents(), { destroyed: true });
      installZoomReassertOnWindowEvents(destroyed, reassert, 'linux');
      destroyed.emit('show');
      destroyed.emit('resize');
      vi.advanceTimersByTime(ZOOM_RESIZE_REASSERT_DELAY_MS);
      expect(reassert).not.toHaveBeenCalled();

      expect(() => installZoomReassertOnWindowEvents(null, reassert)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── 4. Persistence helpers ───────────────────────────────────────────────

describe('zoom persistence helpers', () => {
  it('serializes the official { zoomLevel } JSON shape', async () => {
    const { serializeZoomState } = await import('@electron/modules/zoom');

    expect(serializeZoomState(1.5)).toBe(JSON.stringify({ zoomLevel: 1.5 }, null, 2));
  });

  it('loads only finite levels and defaults on any failure', async () => {
    const { loadPersistedZoomLevel } = await import('@electron/modules/zoom');

    const store = (text: string | null) => ({
      readText: () => text,
      writeAtomic: () => undefined,
    });

    expect(loadPersistedZoomLevel(store(JSON.stringify({ zoomLevel: 2 })))).toBe(2);
    expect(loadPersistedZoomLevel(store(JSON.stringify({ zoomLevel: '1.5' })))).toBe(1.5);
    expect(loadPersistedZoomLevel(store(null))).toBeNull();
    expect(loadPersistedZoomLevel(store('not-json{'))).toBeNull();
    expect(loadPersistedZoomLevel(store(JSON.stringify({ zoomLevel: 'abc' })))).toBeNull();
    expect(loadPersistedZoomLevel(store(JSON.stringify({})))).toBeNull();
    expect(
      loadPersistedZoomLevel({
        readText: () => {
          throw new Error('disk');
        },
        writeAtomic: () => undefined,
      })
    ).toBeNull();
  });
});

// ─── 5. Window-kind wiring contract ───────────────────────────────────────

describe('zoom window-kind contract', () => {
  it('keeps chat windows zoomed and opts the Quick Entry composer out', async () => {
    const { zoomWiringForWindowKind, ZOOM_WINDOW_CONFIG } = await import('@electron/modules/zoom');

    expect(ZOOM_WINDOW_CONFIG.chat).toEqual({ zoom: true });
    expect(ZOOM_WINDOW_CONFIG.quickEntry).toEqual({ zoom: false });
    expect(zoomWiringForWindowKind('chat')).toEqual({ zoom: true });
    expect(zoomWiringForWindowKind('quickEntry')).toEqual({ zoom: false });
    // Official fallback: unknown kinds inherit the chat default.
    expect(zoomWiringForWindowKind('something-new')).toEqual({ zoom: true });
  });
});

// ─── 6. IPC handlers ──────────────────────────────────────────────────────

describe('zoom IPC handlers', () => {
  const tempDirs: string[] = [];

  function trackTempDir(prefix: string): string {
    const dir = makeTempDir(prefix);
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(async () => {
    harness.handlers.clear();
    harness.listeners.clear();
    harness.fromWebContents.mockReset();
    harness.userDataDir = trackTempDir('zoom-userdata-');
    const { resetZoomIpcForTesting, registerZoomIpc } = await import('@electron/modules/zoom/ipc');
    resetZoomIpcForTesting();
    registerZoomIpc();
  });

  afterEach(async () => {
    const { setZoomPortsForTesting, resetZoomIpcForTesting } =
      await import('@electron/modules/zoom/ipc');
    setZoomPortsForTesting(null);
    resetZoomIpcForTesting();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers exactly the F10 invoke/send channels', () => {
    expect([...harness.handlers.keys()]).toEqual(['zoom:get']);
    expect([...harness.listeners.keys()]).toEqual(['zoom:set-percent']);
  });

  it('serves the asking window level with the official get shape', async () => {
    const webContents = fakeWebContents({ zoomLevel: 0.5 });
    const window = fakeWindow(webContents);
    const sender = {};
    harness.fromWebContents.mockImplementation((target: unknown) =>
      target === sender ? window : null
    );

    const result = (await harness.handlers.get('zoom:get')!({ sender })) as {
      ok: boolean;
      level: number;
      percent: number;
    };

    expect(result).toEqual({ ok: true, level: 0.5, percent: 110 });
  });

  it('falls back to the ship default when the sender window is gone', async () => {
    const { DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');
    const sender = {};
    harness.fromWebContents.mockReturnValue(null);

    const missing = (await harness.handlers.get('zoom:get')!({ sender })) as {
      level: number;
      percent: number;
    };
    expect(missing).toEqual({ ok: true, level: DEFAULT_ZOOM_LEVEL, percent: 100 });

    const destroyedWebContents = fakeWebContents({ zoomLevel: 2 });
    harness.fromWebContents.mockReturnValue(fakeWindow(destroyedWebContents, { destroyed: true }));
    const destroyed = (await harness.handlers.get('zoom:get')!({ sender })) as {
      level: number;
      percent: number;
    };
    expect(destroyed).toEqual({ ok: true, level: DEFAULT_ZOOM_LEVEL, percent: 100 });
    expect(destroyedWebContents.getZoomLevel).not.toHaveBeenCalled();
  });

  it.each([90, 100, 110, 125])(
    'applies, notifies, and persists %i%% through one funnel',
    async (percent) => {
      const { percentToZoomLevel } = await import('@electron/modules/zoom');
      const webContents = fakeWebContents({ zoomLevel: 0 });
      const window = fakeWindow(webContents);
      const sender = {};
      harness.fromWebContents.mockImplementation((target: unknown) =>
        target === sender ? window : null
      );

      harness.listeners.get('zoom:set-percent')!({ sender }, percent);

      const expectedLevel = percentToZoomLevel(percent);
      // Set BEFORE notify, clamped payload, exactly one notification.
      expect(webContents.calls).toEqual([
        { kind: 'setZoomLevel', level: expectedLevel },
        { kind: 'send', channel: 'zoom:changed', payload: { level: expectedLevel, percent } },
      ]);

      // Persisted under userData with the official file name and shape.
      const configPath = path.join(harness.userDataDir, 'zoom-state.json');
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({ zoomLevel: expectedLevel });
      expect(fs.readdirSync(harness.userDataDir)).toEqual(['zoom-state.json']);
    }
  );

  it('set-percent clamps extreme input and defaults non-numeric input', async () => {
    const { DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');
    const webContents = fakeWebContents({ zoomLevel: 0 });
    const window = fakeWindow(webContents);
    const sender = {};
    harness.fromWebContents.mockReturnValue(window);

    harness.listeners.get('zoom:set-percent')!({ sender }, 999999);
    expect(webContents.calls.at(-1)).toEqual({
      kind: 'send',
      channel: 'zoom:changed',
      payload: { level: 9, percent: 516 },
    });

    harness.listeners.get('zoom:set-percent')!({ sender }, 'not-a-number');
    expect(webContents.calls.at(-1)).toEqual({
      kind: 'send',
      channel: 'zoom:changed',
      payload: { level: DEFAULT_ZOOM_LEVEL, percent: 100 },
    });
  });

  it('set-percent is a no-op for a gone sender window', async () => {
    const webContents = fakeWebContents();
    const sender = {};
    harness.fromWebContents.mockReturnValue(fakeWindow(webContents, { destroyed: true }));

    harness.listeners.get('zoom:set-percent')!({ sender }, 125);

    expect(webContents.setZoomLevel).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(harness.userDataDir, 'zoom-state.json'))).toBe(false);
  });

  it('keeps the funnel working when persistence fails (official log-and-continue)', async () => {
    const { setZoomPortsForTesting } = await import('@electron/modules/zoom/ipc');
    setZoomPortsForTesting({
      readText: () => null,
      writeAtomic: () => {
        throw new Error('disk on fire');
      },
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const webContents = fakeWebContents({ zoomLevel: 0 });
      harness.fromWebContents.mockReturnValue(fakeWindow(webContents));

      expect(() => harness.listeners.get('zoom:set-percent')!({ sender: {} }, 120)).not.toThrow();
      expect(webContents.calls).toHaveLength(2);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('restorePersistedZoomLevel applies a previously persisted level', async () => {
    const { percentToZoomLevel } = await import('@electron/modules/zoom');
    const persisted = percentToZoomLevel(110);
    fs.writeFileSync(
      path.join(harness.userDataDir, 'zoom-state.json'),
      JSON.stringify({ zoomLevel: persisted }),
      'utf8'
    );
    const { resetZoomIpcForTesting, registerZoomIpc, restorePersistedZoomLevel } =
      await import('@electron/modules/zoom/ipc');
    resetZoomIpcForTesting();
    registerZoomIpc();

    const webContents = fakeWebContents({ zoomLevel: 0 });
    restorePersistedZoomLevel(fakeWindow(webContents) as never);

    expect(webContents.calls).toEqual([
      { kind: 'setZoomLevel', level: persisted },
      { kind: 'send', channel: 'zoom:changed', payload: { level: persisted, percent: 110 } },
    ]);
  });

  it('restorePersistedZoomLevel paints the ship default on corrupt JSON', async () => {
    const { DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');
    fs.writeFileSync(path.join(harness.userDataDir, 'zoom-state.json'), 'not-json{', 'utf8');
    const { resetZoomIpcForTesting, registerZoomIpc, restorePersistedZoomLevel } =
      await import('@electron/modules/zoom/ipc');
    resetZoomIpcForTesting();
    registerZoomIpc();

    const webContents = fakeWebContents({ zoomLevel: 3 });
    restorePersistedZoomLevel(fakeWindow(webContents) as never);

    expect(webContents.calls).toEqual([
      { kind: 'setZoomLevel', level: DEFAULT_ZOOM_LEVEL },
      {
        kind: 'send',
        channel: 'zoom:changed',
        payload: { level: DEFAULT_ZOOM_LEVEL, percent: 100 },
      },
    ]);
  });
});

// ─── 7. Window wiring (installZoomOnAppWindow) ────────────────────────────

describe('zoom window wiring', () => {
  const tempDirs: string[] = [];
  // The module reads process.platform once; mirror its modifier choice.
  const MOD_KEY = process.platform === 'darwin' ? 'meta' : 'control';

  function trackTempDir(prefix: string): string {
    const dir = makeTempDir(prefix);
    tempDirs.push(dir);
    return dir;
  }

  async function wireWindow(webContentsLevel = 0) {
    const webContents = fakeWebContents({ zoomLevel: webContentsLevel });
    const window = fakeWindow(webContents);
    const { installZoomOnAppWindow } = await import('@electron/modules/zoom/ipc');
    installZoomOnAppWindow(window as never);
    return { webContents, window };
  }

  beforeEach(async () => {
    harness.userDataDir = trackTempDir('zoom-wiring-userdata-');
    const { resetZoomIpcForTesting } = await import('@electron/modules/zoom/ipc');
    resetZoomIpcForTesting();
  });

  afterEach(async () => {
    const { setZoomPortsForTesting, resetZoomIpcForTesting } =
      await import('@electron/modules/zoom/ipc');
    setZoomPortsForTesting(null);
    resetZoomIpcForTesting();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers the official shortcut, wheel, re-assert, and load listeners', async () => {
    const { webContents, window } = await wireWindow();

    expect(webContents.listenerNames()).toEqual([
      'before-input-event',
      'zoom-changed',
      'did-finish-load',
    ]);
    expect(new Set(window.listenerNames())).toEqual(
      new Set(
        process.platform === 'linux'
          ? ['show', 'restore', 'resize', 'move']
          : ['show', 'restore', 'resized', 'moved']
      )
    );
  });

  it('restores the ship default on every did-finish-load when nothing is persisted', async () => {
    const { DEFAULT_ZOOM_LEVEL } = await import('@electron/modules/zoom');
    const { webContents } = await wireWindow(0);

    webContents.emit('did-finish-load');
    webContents.emit('did-finish-load'); // crash-recovery reload fires again

    expect(webContents.calls.filter((call) => call.kind === 'setZoomLevel')).toEqual([
      { kind: 'setZoomLevel', level: DEFAULT_ZOOM_LEVEL },
      { kind: 'setZoomLevel', level: DEFAULT_ZOOM_LEVEL },
    ]);
  });

  it('restores the persisted level on load and re-assert', async () => {
    const { percentToZoomLevel } = await import('@electron/modules/zoom');
    const persisted = percentToZoomLevel(144);
    fs.writeFileSync(
      path.join(harness.userDataDir, 'zoom-state.json'),
      JSON.stringify({ zoomLevel: persisted }),
      'utf8'
    );

    const { webContents, window } = await wireWindow(0);
    webContents.emit('did-finish-load');
    window.emit(process.platform === 'linux' ? 'show' : 'resized');

    for (const call of webContents.calls.filter((entry) => entry.kind === 'setZoomLevel')) {
      expect(call).toEqual({ kind: 'setZoomLevel', level: persisted });
    }
    expect(webContents.calls.filter((entry) => entry.kind === 'setZoomLevel')).toHaveLength(2);
  });

  it('routes Ctrl/Cmd + 0/=/+/- through the funnel with official half-steps', async () => {
    const { DEFAULT_ZOOM_LEVEL, ZOOM_STEP } = await import('@electron/modules/zoom');
    const { webContents } = await wireWindow(0);

    const inputFor = (key: string, extra: Record<string, boolean | string> = {}) => ({
      type: 'keyDown',
      key,
      [MOD_KEY]: true,
      shift: false,
      alt: false,
      ...extra,
    });
    const fireKey = (key: string, extra: Record<string, boolean | string> = {}) => {
      const event = { preventDefault: vi.fn() };
      webContents.emit('before-input-event', event, inputFor(key, extra));
      return event;
    };

    // Zoom in accepts '=' and '+' (with shift — US layout Plus is Shift+=).
    expect(fireKey('=').preventDefault).toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(ZOOM_STEP, 10);
    expect(fireKey('+', { shift: true }).preventDefault).toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(2 * ZOOM_STEP, 10);

    // Zoom out uses the same half-step; Shift+'-' is not a zoom chord.
    expect(fireKey('-').preventDefault).toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(ZOOM_STEP, 10);
    const shiftMinus = fireKey('-', { shift: true });
    expect(shiftMinus.preventDefault).not.toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(ZOOM_STEP, 10);

    expect(fireKey('=', { type: 'keyUp' }).preventDefault).not.toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(ZOOM_STEP, 10);

    // Reset lands on the 100% default.
    expect(fireKey('0').preventDefault).toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBe(DEFAULT_ZOOM_LEVEL);
    // Ctrl/Cmd+Shift+0 is not a zoom chord.
    const shiftZero = fireKey('0', { shift: true });
    expect(shiftZero.preventDefault).not.toHaveBeenCalled();

    // No modifier / alt → untouched.
    const plain = { preventDefault: vi.fn() };
    webContents.emit('before-input-event', plain, {
      type: 'keyDown',
      key: '=',
      shift: false,
      alt: false,
    });
    expect(plain.preventDefault).not.toHaveBeenCalled();
    const alt = { preventDefault: vi.fn() };
    webContents.emit('before-input-event', alt, {
      type: 'keyDown',
      key: '=',
      [MOD_KEY]: true,
      alt: true,
    });
    expect(alt.preventDefault).not.toHaveBeenCalled();

    // Every applied change notified the renderer with the clamped payload.
    const notifications = webContents.calls.filter((call) => call.kind === 'send');
    expect(notifications).toHaveLength(4); // =, +shift, -, 0
    expect(notifications.at(-1)).toEqual({
      kind: 'send',
      channel: 'zoom:changed',
      payload: { level: DEFAULT_ZOOM_LEVEL, percent: 100 },
    });

    // …and persisted to the device-local store.
    const persisted = JSON.parse(
      fs.readFileSync(path.join(harness.userDataDir, 'zoom-state.json'), 'utf8')
    ) as { zoomLevel: number };
    expect(persisted.zoomLevel).toBe(DEFAULT_ZOOM_LEVEL);
  });

  it('routes Ctrl+wheel zoom-changed events through the same funnel', async () => {
    const { ZOOM_STEP } = await import('@electron/modules/zoom');
    const { webContents } = await wireWindow(0);

    const wheelIn = { preventDefault: vi.fn() };
    webContents.emit('zoom-changed', wheelIn, 'in');
    expect(wheelIn.preventDefault).toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(ZOOM_STEP, 10);

    const wheelOut = { preventDefault: vi.fn() };
    webContents.emit('zoom-changed', wheelOut, 'out');
    expect(wheelOut.preventDefault).toHaveBeenCalled();
    expect(webContents.getZoomLevel()).toBeCloseTo(0, 10);

    expect(webContents.calls.filter((call) => call.kind === 'send')).toHaveLength(2);
  });
});

// ─── 8. Preload surface ───────────────────────────────────────────────────

describe('zoom preload surface', () => {
  it('uses the exact official namespaced shape, channels, and args', async () => {
    const { createZoomApi } = await import('@electron/preload-api/zoom');

    const invoke = vi.fn().mockResolvedValue({ ok: true, level: 0, percent: 100 });
    const send = vi.fn();
    const on = vi.fn();
    const removeListener = vi.fn();
    const api = createZoomApi({ invoke, send, on, removeListener } as never);

    expect(Object.keys(api)).toEqual(['get', 'setPercent', 'onChanged']);

    await api.get();
    api.setPercent(125);
    expect(invoke.mock.calls).toEqual([['zoom:get']]);
    expect(send.mock.calls).toEqual([['zoom:set-percent', 125]]);

    const callback = vi.fn();
    const unsubscribe = api.onChanged(callback);
    expect(on).toHaveBeenCalledTimes(1);
    const [channel, handler] = on.mock.calls[0];
    expect(channel).toBe('zoom:changed');

    const payload = { level: 1, percent: 120 };
    handler({ bogus: 'event' }, payload);
    expect(callback).toHaveBeenCalledWith(payload);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('zoom:changed', handler);
  });
});
