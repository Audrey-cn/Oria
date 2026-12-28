import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = vi.hoisted(() => ({
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  // Replaced per-test before registration.
  userDataDir: '/tmp/window-chrome-userdata-uninitialized',
  allWindows: [] as Array<Record<string, unknown>>,
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name !== 'userData') throw new Error(`unexpected getPath(${name})`);
      return harness.userDataDir;
    }),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => harness.allWindows),
  },
  ipcMain: {
    on: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      harness.listeners.set(channel, listener);
    }),
    handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, listener);
    }),
  },
  nativeTheme: {
    themeSource: 'system',
    shouldUseDarkColors: false,
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  powerSaveBlocker: {
    start: vi.fn(() => 0),
    stop: vi.fn(),
    isStarted: vi.fn(() => false),
  },
}));

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ─── Fakes ────────────────────────────────────────────────────────────────

function fakeStore(initial: string | null = null, options: { failWrites?: boolean } = {}) {
  const writes: string[] = [];
  let content = initial;
  return {
    writes,
    get content() {
      return content;
    },
    readText: vi.fn(() => content),
    writeAtomic: vi.fn((json: string) => {
      if (options.failWrites) throw new Error('disk on fire');
      writes.push(json);
      content = json;
    }),
  };
}

function fakeNativeTheme(initial: 'dark' | 'light' | 'system' = 'system') {
  const sets: Array<'dark' | 'light' | 'system'> = [];
  const updatedListeners: Array<() => void> = [];
  let source = initial;
  // Effective darkness after light/dark/system resolution. Explicit sources
  // set it directly; 'system' follows whatever the test's OS simulation says.
  let dark = initial === 'dark';
  return {
    sets,
    get source() {
      return source;
    },
    getThemeSource: vi.fn(() => source),
    setThemeSource: vi.fn((mode: 'dark' | 'light' | 'system') => {
      sets.push(mode);
      source = mode;
      if (mode !== 'system') dark = mode === 'dark';
    }),
    shouldUseDarkColors: vi.fn(() => dark),
    onUpdated: vi.fn((listener: () => void) => {
      updatedListeners.push(listener);
      return () => {
        const index = updatedListeners.indexOf(listener);
        if (index >= 0) updatedListeners.splice(index, 1);
      };
    }),
    /** Test control: simulate an OS appearance change while in auto. */
    emitUpdated(nextDark: boolean) {
      dark = nextDark;
      for (const listener of [...updatedListeners]) listener();
    },
    /** Test control: move the effective darkness without firing 'updated'. */
    setEffectiveDark(nextDark: boolean) {
      dark = nextDark;
    },
  };
}

function fakeBlocker() {
  const started: Array<'prevent-app-suspension' | 'prevent-display-sleep'> = [];
  const stopped: number[] = [];
  const active = new Set<number>();
  let nextId = 1;
  return {
    started,
    stopped,
    start: vi.fn((type: 'prevent-app-suspension' | 'prevent-display-sleep') => {
      const id = nextId++;
      started.push(type);
      active.add(id);
      return id;
    }),
    stop: vi.fn((id: number) => {
      stopped.push(id);
      active.delete(id);
    }),
    isStarted: vi.fn((id: number) => active.has(id)),
  };
}

function fakeWindow(
  options: {
    destroyed?: boolean;
    noSetOpacity?: boolean;
    noSetBackgroundColor?: boolean;
    noSetTitleBarOverlay?: boolean;
  } = {}
) {
  const opacities: number[] = [];
  const backgrounds: string[] = [];
  const overlays: unknown[] = [];
  const window: Record<string, unknown> = {
    opacities,
    backgrounds,
    overlays,
    isDestroyed: vi.fn(() => options.destroyed ?? false),
    setOpacity: vi.fn((opacity: number) => {
      opacities.push(opacity);
    }),
    setBackgroundColor: vi.fn((color: string) => {
      backgrounds.push(color);
    }),
    setTitleBarOverlay: vi.fn((overlay: unknown) => {
      overlays.push(overlay);
    }),
  };
  if (options.noSetOpacity) delete window.setOpacity;
  if (options.noSetBackgroundColor) delete window.setBackgroundColor;
  if (options.noSetTitleBarOverlay) delete window.setTitleBarOverlay;
  return window;
}

async function registerWithFakes(
  overrides: {
    theme?: string | null;
    modelSettings?: string | null;
    translucency?: string | null;
    keepAwake?: string | null;
    themeSource?: 'dark' | 'light' | 'system';
    windows?: Array<Record<string, unknown>>;
    failThemeWrites?: boolean;
  } = {}
) {
  const { registerWindowChromeIpc, setWindowChromePortsForTesting } =
    await import('@electron/modules/window-chrome/ipc');

  const themeStore = fakeStore(overrides.theme ?? null, {
    failWrites: overrides.failThemeWrites,
  });
  const modelSettingsStore = fakeStore(overrides.modelSettings ?? null);
  const translucencyStore = fakeStore(overrides.translucency ?? null);
  const keepAwakeStore = fakeStore(overrides.keepAwake ?? null);
  const nativeTheme = fakeNativeTheme(overrides.themeSource ?? 'system');
  const blocker = fakeBlocker();
  const windows = overrides.windows ?? [];
  harness.allWindows = windows;

  setWindowChromePortsForTesting({
    themeStore,
    modelSettingsStore,
    translucencyStore,
    keepAwakeStore,
    nativeTheme,
    getAllWindows: () => harness.allWindows,
    blocker,
  });
  registerWindowChromeIpc();

  const emit = (channel: string, ...args: unknown[]) => {
    const listener = harness.listeners.get(channel);
    if (!listener) throw new Error(`no listener for ${channel}`);
    listener({ sender: {} }, ...args);
  };

  const invoke = (channel: string, ...args: unknown[]) => {
    const handler = harness.handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler({ sender: {} }, ...args);
  };

  return {
    themeStore,
    modelSettingsStore,
    translucencyStore,
    keepAwakeStore,
    nativeTheme,
    blocker,
    windows,
    emit,
    invoke,
  };
}

beforeEach(() => {
  harness.listeners.clear();
  harness.handlers.clear();
  harness.allWindows = [];
});

afterEach(async () => {
  const { resetWindowChromeIpcForTesting } = await import('@electron/modules/window-chrome/ipc');
  resetWindowChromeIpcForTesting();
  vi.restoreAllMocks();
});

// ─── 1. Theme-source validation (pure) ────────────────────────────────────

describe('theme-source validation', () => {
  it('accepts exactly the official THEME_SOURCES set', async () => {
    const { isThemeSource, THEME_SOURCES } = await import('@electron/modules/window-chrome');
    expect([...THEME_SOURCES].sort()).toEqual(['dark', 'light', 'system']);
    expect(isThemeSource('dark')).toBe(true);
    expect(isThemeSource('light')).toBe(true);
    expect(isThemeSource('system')).toBe(true);
  });

  it('rejects everything else', async () => {
    const { isThemeSource } = await import('@electron/modules/window-chrome');
    for (const value of ['sepia', 'DARK', '', 42, null, undefined, {}, ['dark']]) {
      expect(isThemeSource(value)).toBe(false);
    }
  });
});

// ─── 2. Theme persistence (pure) ─────────────────────────────────────────

describe('theme persistence', () => {
  it('round trips the official { themeSource } shape', async () => {
    const { serializeThemeSource, parsePersistedThemeSource } =
      await import('@electron/modules/window-chrome');
    expect(serializeThemeSource('dark')).toBe(JSON.stringify({ themeSource: 'dark' }, null, 2));
    expect(parsePersistedThemeSource(serializeThemeSource('light'))).toBe('light');
  });

  it('falls back to system for missing/corrupt/unrecognized data', async () => {
    const { parsePersistedThemeSource } = await import('@electron/modules/window-chrome');
    expect(parsePersistedThemeSource(null)).toBe('system');
    expect(parsePersistedThemeSource('{oops')).toBe('system');
    expect(parsePersistedThemeSource('"dark"')).toBe('system');
    expect(parsePersistedThemeSource(JSON.stringify({ themeSource: 'sepia' }))).toBe('system');
    expect(parsePersistedThemeSource(JSON.stringify({ mode: 'dark' }))).toBe('system');
  });
});

// ─── 2b. AppSettings theme field (model-settings, pure) ───────────────────

describe('model-settings theme field', () => {
  it('maps AppSettings intents to the official sources (auto → system, never auto)', async () => {
    const { themeSourceFromAppTheme, appThemeFromThemeSource } =
      await import('@electron/modules/window-chrome');
    expect(themeSourceFromAppTheme('light')).toBe('light');
    expect(themeSourceFromAppTheme('dark')).toBe('dark');
    expect(themeSourceFromAppTheme('auto')).toBe('system');
    expect(themeSourceFromAppTheme('sepia')).toBeNull();
    expect(themeSourceFromAppTheme(undefined)).toBeNull();
    expect(appThemeFromThemeSource('system')).toBe('auto');
    expect(appThemeFromThemeSource('light')).toBe('light');
    expect(appThemeFromThemeSource('dark')).toBe('dark');
  });

  it('reads ONLY the theme field and never trusts anything else in the file', async () => {
    const { parseStoredAppThemeSource } = await import('@electron/modules/window-chrome');
    expect(parseStoredAppThemeSource(JSON.stringify({ theme: 'dark', apiKey: 'secret' }))).toBe(
      'dark'
    );
    // themeSource in the mirror format is not the AppSettings field.
    expect(parseStoredAppThemeSource(JSON.stringify({ themeSource: 'dark' }))).toBeNull();
    expect(parseStoredAppThemeSource(JSON.stringify({ mode: 'dark' }))).toBeNull();
  });

  it('returns null (keep the system default) for missing/malformed/unrecognized', async () => {
    const { parseStoredAppThemeSource } = await import('@electron/modules/window-chrome');
    expect(parseStoredAppThemeSource(null)).toBeNull();
    expect(parseStoredAppThemeSource('{oops')).toBeNull();
    expect(parseStoredAppThemeSource('"dark"')).toBeNull();
    expect(parseStoredAppThemeSource(JSON.stringify({ theme: 'sepia' }))).toBeNull();
  });
});

// ─── 3. Translucency clamp + opacity mapping (pure) ──────────────────────

describe('translucency clamp', () => {
  it('matches the official math table', async () => {
    const { clampIntensity } = await import('@electron/modules/window-chrome');
    const table: Array<[unknown, number]> = [
      [0, 0],
      [100, 100],
      [55, 55],
      [55.4, 55],
      [55.5, 56],
      [-1, 0],
      [-0.4, 0],
      [101, 100],
      [1000, 100],
      ['42', 42],
      ['  88 ', 88],
      [NaN, 0],
      [Infinity, 0],
      [-Infinity, 0],
      [undefined, 0],
      [null, 0],
      ['abc', 0],
      [{}, 0],
    ];
    for (const [input, expected] of table) {
      expect(clampIntensity(input), `clampIntensity(${String(input)})`).toBe(expected);
    }
  });

  it('maps intensity to opacity with the official 0.3 floor', async () => {
    const { windowOpacity } = await import('@electron/modules/window-chrome');
    expect(windowOpacity(0)).toBe(1);
    expect(windowOpacity(100)).toBeCloseTo(0.3, 10);
    expect(windowOpacity(50)).toBeCloseTo(0.65, 10);
    // The mapping is the exact official formula 1 - (intensity / 100) * 0.7.
    expect(windowOpacity(100)).toBe(1 - (100 / 100) * 0.7);
  });
});

// ─── 4. Translucency persistence (pure) ──────────────────────────────────

describe('translucency persistence', () => {
  it('round trips the official { intensity } shape through the clamp', async () => {
    const { serializeTranslucency, parsePersistedTranslucency } =
      await import('@electron/modules/window-chrome');
    expect(serializeTranslucency(40)).toBe(JSON.stringify({ intensity: 40 }, null, 2));
    expect(parsePersistedTranslucency(serializeTranslucency(40))).toBe(40);
    // Stored out-of-range values are clamped on read, same as the official.
    expect(parsePersistedTranslucency(JSON.stringify({ intensity: 250 }))).toBe(100);
    expect(parsePersistedTranslucency(JSON.stringify({ intensity: 'oops' }))).toBe(0);
  });

  it('falls back to 0 for missing/corrupt data', async () => {
    const { parsePersistedTranslucency } = await import('@electron/modules/window-chrome');
    expect(parsePersistedTranslucency(null)).toBe(0);
    expect(parsePersistedTranslucency('{oops')).toBe(0);
    expect(parsePersistedTranslucency('40')).toBe(0);
  });
});

// ─── 5. Window apply guard (pure) ────────────────────────────────────────

describe('applyWindowOpacity guard', () => {
  it('applies to a live window with setOpacity', async () => {
    const { applyWindowOpacity } = await import('@electron/modules/window-chrome');
    const window = fakeWindow();
    expect(applyWindowOpacity(window, 0.65)).toBe(true);
    expect(window.opacities).toEqual([0.65]);
  });

  it('skips destroyed windows and missing setOpacity silently', async () => {
    const { applyWindowOpacity } = await import('@electron/modules/window-chrome');
    const destroyed = fakeWindow({ destroyed: true });
    const noApi = fakeWindow({ noSetOpacity: true });
    expect(applyWindowOpacity(destroyed, 0.5)).toBe(false);
    expect(applyWindowOpacity(noApi, 0.5)).toBe(false);
    expect(applyWindowOpacity(null, 0.5)).toBe(false);
    expect(destroyed.opacities).toEqual([]);
  });

  it('reports a throwing setOpacity through onError and never propagates', async () => {
    const { applyWindowOpacity } = await import('@electron/modules/window-chrome');
    const errors: unknown[] = [];
    const window = {
      isDestroyed: () => false,
      setOpacity: () => {
        throw new Error('compositor says no');
      },
    };
    expect(applyWindowOpacity(window, 0.5, (error) => errors.push(error))).toBe(false);
    expect(errors).toHaveLength(1);
  });
});

// ─── 6. Keep-awake state machine (pure) ──────────────────────────────────

describe('keep-awake state machine', () => {
  it('starts exactly one blocker and is idempotent', async () => {
    const { createKeepAwake } = await import('@electron/modules/window-chrome');
    const blocker = fakeBlocker();
    const keepAwake = createKeepAwake(blocker);

    expect(keepAwake.isActive()).toBe(false);
    expect(keepAwake.set(true)).toBe(true);
    expect(keepAwake.set(true)).toBe(true);
    expect(blocker.started).toEqual(['prevent-app-suspension']);
    expect(keepAwake.isActive()).toBe(true);
  });

  it('stops a started blocker and clears the id', async () => {
    const { createKeepAwake } = await import('@electron/modules/window-chrome');
    const blocker = fakeBlocker();
    const keepAwake = createKeepAwake(blocker);

    keepAwake.set(true);
    expect(keepAwake.set(false)).toBe(false);
    expect(blocker.stopped).toHaveLength(1);
    expect(keepAwake.isActive()).toBe(false);
  });

  it('set-same-state is a no-op (no blocker traffic)', async () => {
    const { createKeepAwake } = await import('@electron/modules/window-chrome');
    const blocker = fakeBlocker();
    const keepAwake = createKeepAwake(blocker);

    expect(keepAwake.set(false)).toBe(false);
    keepAwake.set(true);
    keepAwake.set(false);
    const callsAfterOff = blocker.started.length + blocker.stopped.length;
    keepAwake.set(false);
    expect(blocker.started.length + blocker.stopped.length).toBe(callsAfterOff);
  });

  it('restarts when the blocker was released externally', async () => {
    const { createKeepAwake } = await import('@electron/modules/window-chrome');
    // Track started ids so the test can simulate Electron releasing the
    // blocker out from under us (an OS transition), then verify a restart.
    const active = new Set<number>();
    let nextId = 1;
    const started: string[] = [];
    const blocker = {
      start: vi.fn((type: 'prevent-app-suspension' | 'prevent-display-sleep') => {
        const id = nextId++;
        active.add(id);
        started.push(type);
        return id;
      }),
      stop: vi.fn((id: number) => {
        active.delete(id);
      }),
      isStarted: vi.fn((id: number) => active.has(id)),
    };
    const keepAwake = createKeepAwake(blocker);

    keepAwake.set(true);
    expect(started).toHaveLength(1);
    // Simulate Electron releasing the blocker externally.
    active.clear();
    expect(keepAwake.isActive()).toBe(false);
    // Setting true again starts a fresh blocker.
    expect(keepAwake.set(true)).toBe(true);
    expect(started).toHaveLength(2);
  });

  it('does not call stop for a blocker that is no longer started', async () => {
    const { createKeepAwake } = await import('@electron/modules/window-chrome');
    const blocker = fakeBlocker();
    const keepAwake = createKeepAwake(blocker);

    keepAwake.set(true);
    blocker.isStarted.mockReturnValue(false);
    keepAwake.set(false);
    expect(blocker.stopped).toHaveLength(0);
  });
});

// ─── 7. Keep-awake persistence (pure) ────────────────────────────────────

describe('keep-awake persistence', () => {
  it('round trips the official { on } shape', async () => {
    const { serializeKeepAwake, parsePersistedKeepAwake } =
      await import('@electron/modules/window-chrome');
    expect(serializeKeepAwake(true)).toBe(JSON.stringify({ on: true }, null, 2));
    expect(parsePersistedKeepAwake(serializeKeepAwake(true))).toBe(true);
    expect(parsePersistedKeepAwake(serializeKeepAwake(false))).toBe(false);
  });

  it('only a literal on === true restores; everything else is off', async () => {
    const { parsePersistedKeepAwake } = await import('@electron/modules/window-chrome');
    expect(parsePersistedKeepAwake(null)).toBe(false);
    expect(parsePersistedKeepAwake('{oops')).toBe(false);
    expect(parsePersistedKeepAwake(JSON.stringify({ on: 1 }))).toBe(false);
    expect(parsePersistedKeepAwake(JSON.stringify({ on: 'true' }))).toBe(false);
    expect(parsePersistedKeepAwake('true')).toBe(false);
  });
});

// ─── 8. chrome:set-native-theme handler ──────────────────────────────────

describe('chrome:set-native-theme handler', () => {
  it('applies and persists each valid source', async () => {
    const fakes = await registerWithFakes();
    for (const mode of ['dark', 'light', 'system'] as const) {
      fakes.emit('chrome:set-native-theme', mode);
      expect(fakes.nativeTheme.source).toBe(mode);
    }
    expect(fakes.themeStore.writes.map((json) => JSON.parse(json))).toEqual([
      { themeSource: 'dark' },
      { themeSource: 'light' },
      { themeSource: 'system' },
    ]);
  });

  it('silently no-ops on invalid input', async () => {
    const fakes = await registerWithFakes({ themeSource: 'dark' });
    for (const value of ['sepia', 'DARK', 42, null, undefined, { themeSource: 'dark' }]) {
      fakes.emit('chrome:set-native-theme', value);
    }
    expect(fakes.nativeTheme.sets).toEqual([]);
    expect(fakes.themeStore.writes).toEqual([]);
  });

  it('skips apply + persist when the source is unchanged', async () => {
    const fakes = await registerWithFakes({ themeSource: 'dark' });
    fakes.emit('chrome:set-native-theme', 'dark');
    expect(fakes.nativeTheme.sets).toEqual([]);
    expect(fakes.themeStore.writes).toEqual([]);
  });

  it('keeps the applied theme when persistence fails (log-only)', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakes = await registerWithFakes({ failThemeWrites: true });
    fakes.emit('chrome:set-native-theme', 'dark');
    expect(fakes.nativeTheme.source).toBe('dark');
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('broadcasts the AppSettings mode to every window only on change', async () => {
    const send = vi.fn();
    const window = { ...fakeWindow(), webContents: { send } };
    const fakes = await registerWithFakes({ windows: [window] });

    // Registration pins the default 'system' source — re-sending it is a no-op.
    fakes.emit('chrome:set-native-theme', 'system');
    expect(send).not.toHaveBeenCalled();

    fakes.emit('chrome:set-native-theme', 'dark');
    expect(send).toHaveBeenCalledWith('chrome:theme-changed', { mode: 'dark' });
    send.mockClear();

    fakes.emit('chrome:set-native-theme', 'dark');
    expect(send).not.toHaveBeenCalled();

    fakes.emit('chrome:set-native-theme', 'system');
    expect(send).toHaveBeenCalledWith('chrome:theme-changed', { mode: 'auto' });
  });
});

// ─── 8b. chrome:get-theme snapshot ───────────────────────────────────────

describe('chrome:get-theme snapshot', () => {
  it('serves the AppSettings mode pinned at cold start (auto ↔ system)', async () => {
    const fakes = await registerWithFakes({ modelSettings: JSON.stringify({ theme: 'auto' }) });
    const { pinNativeThemeSource } = await import('@electron/modules/window-chrome/ipc');
    pinNativeThemeSource();
    expect(await fakes.invoke('chrome:get-theme')).toEqual({ mode: 'auto' });
    fakes.emit('chrome:set-native-theme', 'light');
    expect(await fakes.invoke('chrome:get-theme')).toEqual({ mode: 'light' });
  });
});

// ─── 9. chrome:set-translucency handler ──────────────────────────────────

describe('chrome:set-translucency handler', () => {
  it('clamps, persists, and applies to EVERY open window', async () => {
    const live = fakeWindow();
    const other = fakeWindow();
    const fakes = await registerWithFakes({ windows: [live, other] });

    fakes.emit('chrome:set-translucency', { intensity: 55.4 });

    expect(JSON.parse(fakes.translucencyStore.writes[0])).toEqual({ intensity: 55 });
    const expected = 1 - (55 / 100) * 0.7;
    expect(live.opacities).toEqual([expected]);
    expect(other.opacities).toEqual([expected]);
    const { getCurrentTranslucencyIntensity } = await import('@electron/modules/window-chrome/ipc');
    expect(getCurrentTranslucencyIntensity()).toBe(55);
  });

  it('persists BEFORE applying to windows (official order)', async () => {
    const sequence: string[] = [];
    const window = fakeWindow();
    const fakes = await registerWithFakes({ windows: [window] });
    fakes.translucencyStore.writeAtomic.mockImplementation((json: string) => {
      sequence.push('persist');
      fakes.translucencyStore.writes.push(json);
    });
    (window.setOpacity as ReturnType<typeof vi.fn>).mockImplementation(() => {
      sequence.push('apply');
    });

    fakes.emit('chrome:set-translucency', { intensity: 30 });
    expect(sequence).toEqual(['persist', 'apply']);
  });

  it('no-ops when the clamped value is unchanged', async () => {
    const window = fakeWindow();
    const fakes = await registerWithFakes({
      windows: [window],
      translucency: JSON.stringify({ intensity: 40 }),
    });

    fakes.emit('chrome:set-translucency', { intensity: 40 });
    fakes.emit('chrome:set-translucency', { intensity: 40.4 }); // rounds to 40
    expect(fakes.translucencyStore.writes).toEqual([]);
    expect(window.opacities).toEqual([]);
  });

  it('clamps out-of-range payloads at the bounds', async () => {
    const fakes = await registerWithFakes();
    fakes.emit('chrome:set-translucency', { intensity: 250 });
    expect(JSON.parse(fakes.translucencyStore.writes[0])).toEqual({ intensity: 100 });
    fakes.emit('chrome:set-translucency', { intensity: -20 });
    expect(JSON.parse(fakes.translucencyStore.writes[1])).toEqual({ intensity: 0 });
  });

  it('treats malformed payloads as intensity 0 (official payload && payload.intensity)', async () => {
    const window = fakeWindow();
    const fakes = await registerWithFakes({
      windows: [window],
      translucency: JSON.stringify({ intensity: 60 }),
    });
    fakes.emit('chrome:set-translucency', undefined);
    fakes.emit('chrome:set-translucency', { nope: true });
    expect(JSON.parse(fakes.translucencyStore.writes.at(-1) ?? '')).toEqual({ intensity: 0 });
    expect(window.opacities.at(-1)).toBe(1);
  });

  it('skips destroyed windows but applies to the rest', async () => {
    const live = fakeWindow();
    const destroyed = fakeWindow({ destroyed: true });
    const fakes = await registerWithFakes({ windows: [destroyed, live] });

    fakes.emit('chrome:set-translucency', { intensity: 100 });

    expect(destroyed.opacities).toEqual([]);
    expect(live.opacities[0]).toBeCloseTo(0.3, 10);
  });
});

// ─── 10. chrome:set-keep-awake handler ───────────────────────────────────

describe('chrome:set-keep-awake handler', () => {
  it('coerces with Boolean, drives the one blocker, and persists { on }', async () => {
    const fakes = await registerWithFakes();

    fakes.emit('chrome:set-keep-awake', 'yes'); // truthy → true
    expect(fakes.blocker.started).toEqual(['prevent-app-suspension']);
    expect(JSON.parse(fakes.keepAwakeStore.writes[0])).toEqual({ on: true });

    fakes.emit('chrome:set-keep-awake', 0); // falsy → false
    expect(fakes.blocker.stopped).toHaveLength(1);
    expect(JSON.parse(fakes.keepAwakeStore.writes[1])).toEqual({ on: false });
  });

  it('persists even when the state is unchanged (official semantics)', async () => {
    const fakes = await registerWithFakes();
    fakes.emit('chrome:set-keep-awake', false);
    fakes.emit('chrome:set-keep-awake', false);
    expect(fakes.keepAwakeStore.writes).toHaveLength(2);
    expect(fakes.blocker.started).toEqual([]);
  });

  it('keeps working when persistence fails (log-only, never throw)', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { registerWindowChromeIpc, setWindowChromePortsForTesting } =
      await import('@electron/modules/window-chrome/ipc');
    const keepAwakeStore = fakeStore(null, { failWrites: true });
    const blocker = fakeBlocker();
    setWindowChromePortsForTesting({
      themeStore: fakeStore(),
      translucencyStore: fakeStore(),
      keepAwakeStore,
      nativeTheme: fakeNativeTheme(),
      getAllWindows: () => [],
      blocker,
    });
    registerWindowChromeIpc();
    const listener = harness.listeners.get('chrome:set-keep-awake');
    expect(() => listener?.({}, true)).not.toThrow();
    expect(blocker.started).toHaveLength(1);
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});

// ─── 10b. Active work (pure + IPC) ───────────────────────────────────────

describe('active-work normalization and merge', () => {
  it('coerces untrusted payloads into the official ActiveWork shape', async () => {
    const { normalizeActiveWork, NO_ACTIVE_WORK } = await import('@electron/modules/window-chrome');

    expect(normalizeActiveWork(null)).toEqual(NO_ACTIVE_WORK);
    expect(normalizeActiveWork('nope')).toEqual(NO_ACTIVE_WORK);
    expect(normalizeActiveWork({ count: -3, titles: ['  A  ', '', 7] })).toEqual({
      count: 1,
      titles: ['A'],
    });
    expect(normalizeActiveWork({ count: 2.9, titles: ['A'] })).toEqual({ count: 2, titles: ['A'] });
    expect(normalizeActiveWork({ count: 1, titles: ['A', 'A'] })).toEqual({
      count: 2,
      titles: ['A', 'A'],
    });
  });

  it('merges every window report with max count and deduped titles', async () => {
    const { mergeActiveWork } = await import('@electron/modules/window-chrome');

    expect(
      mergeActiveWork([
        { count: 1, titles: ['Fix login'] },
        { count: 3, titles: ['Fix login', 'Docs'] },
        { count: 2, titles: ['Docs', 'Other'] },
      ])
    ).toEqual({ count: 3, titles: ['Fix login', 'Docs', 'Other'] });
  });
});

describe('chrome:set-active-work handler', () => {
  it('stores a normalized report per sender and forgets destroyed senders', async () => {
    const { registerWindowChromeIpc, getMergedActiveWork } =
      await import('@electron/modules/window-chrome/ipc');
    const destroyed = vi.fn();
    registerWindowChromeIpc();

    const emit = (payload: unknown) =>
      harness.listeners.get('chrome:set-active-work')!(
        { sender: { id: 41, once: destroyed } },
        payload
      );

    emit({ count: 2, titles: ['Fix login', 'Docs'] });
    expect(getMergedActiveWork()).toEqual({ count: 2, titles: ['Fix login', 'Docs'] });

    emit('forged');
    expect(getMergedActiveWork()).toEqual({ count: 0, titles: [] });

    const [, destroyHandler] = destroyed.mock.calls[0] as [string, () => void];
    destroyHandler();
    expect(getMergedActiveWork()).toEqual({ count: 0, titles: [] });
  });
});

// ─── 10c. Titlebar theme (pure + IPC) ────────────────────────────────────

describe('titlebar theme validation', () => {
  it('accepts exactly six-digit hex pairs and rejects everything else', async () => {
    const { isHexColor, normalizeTitleBarTheme } = await import('@electron/modules/window-chrome');

    expect(isHexColor('#1a1c1f')).toBe(true);
    expect(isHexColor('1a1c1f')).toBe(false);
    expect(isHexColor('#fff')).toBe(false);
    expect(isHexColor('#1a1c1g')).toBe(false);
    expect(normalizeTitleBarTheme({ background: '#111111', foreground: '#f7f7f7' })).toEqual({
      background: '#111111',
      foreground: '#f7f7f7',
    });
    expect(normalizeTitleBarTheme({ background: '#111111' })).toBeNull();
    expect(normalizeTitleBarTheme(null)).toBeNull();
  });

  it('derives official overlay options per platform', async () => {
    const { titleBarOverlayOptions, TITLEBAR_HEIGHT } =
      await import('@electron/modules/window-chrome');
    const theme = { background: '#111111', foreground: '#f7f7f7' };

    expect(titleBarOverlayOptions(theme, { platform: 'darwin' })).toEqual({ height: 0 });
    expect(titleBarOverlayOptions(theme, { platform: 'linux', isWsl: true })).toBe(false);
    expect(titleBarOverlayOptions(theme, { platform: 'win32' })).toEqual({
      color: 'rgba(1, 0, 0, 0)',
      height: TITLEBAR_HEIGHT,
      symbolColor: '#f7f7f7',
    });
    expect(
      titleBarOverlayOptions(null, { platform: 'linux', isWsl: false, isDark: true })
    ).toMatchObject({
      symbolColor: '#f7f7f7',
    });
  });

  it('applies overlay options to live windows only', async () => {
    const { applyTitleBarOverlay } = await import('@electron/modules/window-chrome');
    const live = fakeWindow();
    const destroyed = fakeWindow({ destroyed: true });
    const noOverlay = fakeWindow({ noSetTitleBarOverlay: true });
    const options = { color: 'rgba(1, 0, 0, 0)', height: 34, symbolColor: '#f7f7f7' };

    expect(applyTitleBarOverlay(live, options)).toBe(true);
    expect(live.overlays).toEqual([options]);
    expect(applyTitleBarOverlay(destroyed, options)).toBe(false);
    expect(applyTitleBarOverlay(noOverlay, options)).toBe(false);
  });
});

describe('chrome:set-titlebar-theme handler', () => {
  it('repaints only windows created with titlebar overlays on valid payloads', async () => {
    const chrome = await import('@electron/modules/window-chrome');
    const wsl = vi.spyOn(chrome, 'isWslEnvironment').mockReturnValue(false);
    const { registerWindowChromeIpc, registerTitleBarOverlayWindow } =
      await import('@electron/modules/window-chrome/ipc');
    const first = fakeWindow();
    const second = fakeWindow({ noSetTitleBarOverlay: true });
    const companion = fakeWindow();
    registerTitleBarOverlayWindow(first);
    registerTitleBarOverlayWindow(second);
    harness.allWindows = [first, second, companion];
    registerWindowChromeIpc();

    const emit = (payload: unknown) =>
      harness.listeners.get('chrome:set-titlebar-theme')!({ sender: {} }, payload);

    emit({ background: '#111111' });
    expect(first.overlays).toEqual([]);

    emit({ background: '#111111', foreground: '#f7f7f7' });
    expect(first.overlays).toHaveLength(1);
    expect(second.overlays).toEqual([]);
    expect(companion.setTitleBarOverlay).not.toHaveBeenCalled();

    // WSLg delegates the controls to the host, even for a registered window.
    if (process.platform === 'linux') {
      wsl.mockReturnValue(true);
      emit({ background: '#222222', foreground: '#ffffff' });
      expect(first.overlays).toHaveLength(1);
    }
  });
});

// ─── 11. Startup restore ──────────────────────────────────────────────────

describe('startup restore', () => {
  it('pins the AppSettings theme on cold launch and leaves an agreeing mirror untouched', async () => {
    const { setWindowChromePortsForTesting, pinNativeThemeSource } =
      await import('@electron/modules/window-chrome/ipc');
    const nativeTheme = fakeNativeTheme('system');
    const themeStore = fakeStore(JSON.stringify({ themeSource: 'dark' }));
    setWindowChromePortsForTesting({
      themeStore,
      modelSettingsStore: fakeStore(JSON.stringify({ theme: 'dark' })),
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(),
      nativeTheme,
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    pinNativeThemeSource();
    expect(nativeTheme.sets).toEqual(['dark']);
    expect(themeStore.writes).toEqual([]);
  });

  it('pins the system default when the theme file is missing or corrupt', async () => {
    const { setWindowChromePortsForTesting, pinNativeThemeSource } =
      await import('@electron/modules/window-chrome/ipc');
    const nativeTheme = fakeNativeTheme('dark');
    setWindowChromePortsForTesting({
      themeStore: fakeStore('{corrupt'),
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(),
      nativeTheme,
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    pinNativeThemeSource();
    expect(nativeTheme.sets).toEqual(['system']);
  });

  it('pins the authoritative model-settings theme and refreshes the native-theme mirror', async () => {
    const { setWindowChromePortsForTesting, pinNativeThemeSource } =
      await import('@electron/modules/window-chrome/ipc');
    const nativeTheme = fakeNativeTheme('system');
    const themeStore = fakeStore(JSON.stringify({ themeSource: 'light' }));
    // The model-settings file can hold secrets — only the theme field is read.
    const modelSettingsStore = fakeStore(
      JSON.stringify({ theme: 'dark', encryptedApiKey: 'c2VjcmV0' })
    );
    setWindowChromePortsForTesting({
      themeStore,
      modelSettingsStore,
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(),
      nativeTheme,
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    pinNativeThemeSource();
    expect(nativeTheme.sets).toEqual(['dark']);
    expect(themeStore.writes.map((json) => JSON.parse(json))).toEqual([{ themeSource: 'dark' }]);
  });

  it('maps AppSettings auto to system and never pins a resolved scheme', async () => {
    const { setWindowChromePortsForTesting, pinNativeThemeSource } =
      await import('@electron/modules/window-chrome/ipc');
    const nativeTheme = fakeNativeTheme('light');
    const themeStore = fakeStore(JSON.stringify({ themeSource: 'dark' }));
    const modelSettingsStore = fakeStore(JSON.stringify({ theme: 'auto' }));
    setWindowChromePortsForTesting({
      themeStore,
      modelSettingsStore,
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(),
      nativeTheme,
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    pinNativeThemeSource();
    expect(nativeTheme.sets).toEqual(['system']);
    expect(themeStore.writes.map((json) => JSON.parse(json))).toEqual([{ themeSource: 'system' }]);
  });

  it('never falls back to the mirror: missing/unreadable model-settings theme keeps the system default', async () => {
    const { setWindowChromePortsForTesting, pinNativeThemeSource } =
      await import('@electron/modules/window-chrome/ipc');
    // model-settings missing → the mirror is NOT a competing source; the pin
    // keeps the current default (system/auto) and re-syncs the mirror.
    const missing = fakeNativeTheme('light');
    const missingMirror = fakeStore(JSON.stringify({ themeSource: 'dark' }));
    setWindowChromePortsForTesting({
      themeStore: missingMirror,
      modelSettingsStore: fakeStore(null),
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(),
      nativeTheme: missing,
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    pinNativeThemeSource();
    expect(missing.sets).toEqual(['system']);
    expect(missingMirror.writes.map((json) => JSON.parse(json))).toEqual([
      { themeSource: 'system' },
    ]);

    // model-settings present but theme unrecognized → same system/auto default.
    const defaulted = fakeNativeTheme('light');
    setWindowChromePortsForTesting({
      themeStore: fakeStore(JSON.stringify({ themeSource: 'dark' })),
      modelSettingsStore: fakeStore(JSON.stringify({ theme: 'sepia' })),
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(),
      nativeTheme: defaulted,
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    pinNativeThemeSource();
    expect(defaulted.sets).toEqual(['system']);
  });

  it('restores a persisted keep-awake=true after ready', async () => {
    const { setWindowChromePortsForTesting, restoreKeepAwake } =
      await import('@electron/modules/window-chrome/ipc');
    const blocker = fakeBlocker();
    setWindowChromePortsForTesting({
      themeStore: fakeStore(),
      translucencyStore: fakeStore(),
      keepAwakeStore: fakeStore(JSON.stringify({ on: true })),
      nativeTheme: fakeNativeTheme(),
      getAllWindows: () => [],
      blocker,
    });
    restoreKeepAwake();
    expect(blocker.started).toEqual(['prevent-app-suspension']);
  });

  it('leaves the blocker off for keep-awake=false / missing / corrupt', async () => {
    const { setWindowChromePortsForTesting, restoreKeepAwake } =
      await import('@electron/modules/window-chrome/ipc');
    for (const persisted of [JSON.stringify({ on: false }), null, '{corrupt']) {
      const blocker = fakeBlocker();
      setWindowChromePortsForTesting({
        themeStore: fakeStore(),
        translucencyStore: fakeStore(),
        keepAwakeStore: fakeStore(persisted),
        nativeTheme: fakeNativeTheme(),
        getAllWindows: () => [],
        blocker,
      });
      restoreKeepAwake();
      expect(blocker.started).toEqual([]);
    }
  });

  it('serves the persisted intensity at window creation (opacity mapping)', async () => {
    const { setWindowChromePortsForTesting, currentWindowOpacity } =
      await import('@electron/modules/window-chrome/ipc');
    setWindowChromePortsForTesting({
      themeStore: fakeStore(),
      translucencyStore: fakeStore(JSON.stringify({ intensity: 100 })),
      keepAwakeStore: fakeStore(),
      nativeTheme: fakeNativeTheme(),
      getAllWindows: () => [],
      blocker: fakeBlocker(),
    });
    expect(currentWindowOpacity()).toBeCloseTo(0.3, 10);
  });
});

// ─── 12. Real userData persistence round trip ────────────────────────────

describe('userData persistence (real fs, atomic writes)', () => {
  it('registers lazily against userData and round trips all three files', async () => {
    harness.userDataDir = makeTempDir('window-chrome-userdata-');
    const {
      registerWindowChromeIpc,
      resetWindowChromeIpcForTesting,
      getCurrentTranslucencyIntensity,
    } = await import('@electron/modules/window-chrome/ipc');
    resetWindowChromeIpcForTesting();
    registerWindowChromeIpc();

    const emit = (channel: string, ...args: unknown[]) => {
      const listener = harness.listeners.get(channel);
      if (!listener) throw new Error(`no listener for ${channel}`);
      listener({ sender: {} }, ...args);
    };

    emit('chrome:set-native-theme', 'dark');
    emit('chrome:set-translucency', { intensity: 25 });
    emit('chrome:set-keep-awake', true);

    const read = (file: string) =>
      JSON.parse(fs.readFileSync(path.join(harness.userDataDir, file), 'utf8'));
    expect(read('native-theme.json')).toEqual({ themeSource: 'dark' });
    expect(read('translucency.json')).toEqual({ intensity: 25 });
    expect(read('keep-awake.json')).toEqual({ on: true });
    expect(getCurrentTranslucencyIntensity()).toBe(25);
  });

  it('corrupt files on disk fall back to the official defaults', async () => {
    harness.userDataDir = makeTempDir('window-chrome-userdata-');
    fs.writeFileSync(path.join(harness.userDataDir, 'native-theme.json'), '{oops', 'utf8');
    fs.writeFileSync(path.join(harness.userDataDir, 'translucency.json'), '[1,2', 'utf8');
    fs.writeFileSync(path.join(harness.userDataDir, 'keep-awake.json'), 'null', 'utf8');

    const {
      registerWindowChromeIpc,
      resetWindowChromeIpcForTesting,
      pinNativeThemeSource,
      restoreKeepAwake,
      getCurrentTranslucencyIntensity,
      setWindowChromePortsForTesting,
    } = await import('@electron/modules/window-chrome/ipc');
    resetWindowChromeIpcForTesting();
    const nativeTheme = fakeNativeTheme('light');
    const blocker = fakeBlocker();
    // Reset then re-register against the real (corrupt) userData files,
    // swapping only the nativeTheme/blocker observation ports.
    registerWindowChromeIpc();
    setWindowChromePortsForTesting({ nativeTheme, blocker });
    pinNativeThemeSource();
    restoreKeepAwake();

    expect(nativeTheme.sets).toEqual(['system']);
    expect(getCurrentTranslucencyIntensity()).toBe(0);
    expect(blocker.started).toEqual([]);
  });
});

// ─── 13. Preload surface ─────────────────────────────────────────────────

describe('window-chrome preload surface', () => {
  it('uses the exact official flat shape, channels, and args', async () => {
    const { createWindowChromeApi } = await import('@electron/preload-api/window-chrome');

    const send = vi.fn();
    const invoke = vi.fn(async () => ({ ok: true }));
    const on = vi.fn();
    const removeListener = vi.fn();
    const api = createWindowChromeApi({
      send,
      invoke,
      on,
      removeListener,
    } as never);

    expect(Object.keys(api)).toEqual([
      'openWindow',
      'onWindowStateChanged',
      'setNativeTheme',
      'getNativeThemeMode',
      'onThemeChanged',
      'setTranslucency',
      'setKeepAwake',
      'setActiveWork',
      'setTitleBarTheme',
    ]);

    await api.openWindow();
    expect(invoke).toHaveBeenCalledWith('chrome:open-window');
    const listener = vi.fn();
    const unsubscribe = api.onWindowStateChanged(listener);
    expect(on).toHaveBeenCalledWith('chrome:window-state-changed', expect.any(Function));
    const registered = on.mock.calls[0]![1] as (state: unknown) => void;
    registered(undefined, { isFullscreen: true });
    expect(listener).toHaveBeenCalledWith({ isFullscreen: true });
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(
      'chrome:window-state-changed',
      expect.any(Function)
    );

    await api.getNativeThemeMode();
    expect(invoke).toHaveBeenCalledWith('chrome:get-theme');
    const themeListener = vi.fn();
    const unsubscribeTheme = api.onThemeChanged(themeListener);
    expect(on).toHaveBeenCalledWith('chrome:theme-changed', expect.any(Function));
    const registeredTheme = on.mock.calls[1]![1] as (payload: unknown) => void;
    registeredTheme(undefined, { mode: 'dark' });
    expect(themeListener).toHaveBeenCalledWith({ mode: 'dark' });
    unsubscribeTheme();
    expect(removeListener).toHaveBeenCalledWith('chrome:theme-changed', expect.any(Function));

    api.setNativeTheme('dark');
    api.setTranslucency({ intensity: 42 });
    api.setKeepAwake(true);
    api.setActiveWork({ count: 1, titles: ['Fix login'] });
    api.setTitleBarTheme({ background: '#111111', foreground: '#f7f7f7' });

    expect(send.mock.calls).toEqual([
      ['chrome:set-native-theme', 'dark'],
      ['chrome:set-translucency', { intensity: 42 }],
      ['chrome:set-keep-awake', true],
      ['chrome:set-active-work', { count: 1, titles: ['Fix login'] }],
      ['chrome:set-titlebar-theme', { background: '#111111', foreground: '#f7f7f7' }],
    ]);
  });
});

// ─── R11-D04: native background color tracks the effective theme ──────────

describe('window background color mapping (R11-D04)', () => {
  it('maps the effective theme to the two native background colors', async () => {
    const { windowBackgroundColor } = await import('@electron/modules/window-chrome');
    expect(windowBackgroundColor(true)).toBe('#181818');
    expect(windowBackgroundColor(false)).toBe('#ffffff');
  });
});

describe('applyWindowBackgroundColor guard', () => {
  it('applies to a live window with setBackgroundColor', async () => {
    const { applyWindowBackgroundColor } = await import('@electron/modules/window-chrome');
    const window = fakeWindow();
    expect(applyWindowBackgroundColor(window, '#ffffff')).toBe(true);
    expect(window.backgrounds).toEqual(['#ffffff']);
  });

  it('skips destroyed windows and missing setBackgroundColor silently', async () => {
    const { applyWindowBackgroundColor } = await import('@electron/modules/window-chrome');
    const destroyed = fakeWindow({ destroyed: true });
    const noApi = fakeWindow({ noSetBackgroundColor: true });
    expect(applyWindowBackgroundColor(destroyed, '#ffffff')).toBe(false);
    expect(applyWindowBackgroundColor(noApi, '#ffffff')).toBe(false);
    expect(applyWindowBackgroundColor(null, '#ffffff')).toBe(false);
    expect(destroyed.backgrounds).toEqual([]);
    expect(noApi.backgrounds).toEqual([]);
  });

  it('reports a throwing setBackgroundColor through onError and never propagates', async () => {
    const { applyWindowBackgroundColor } = await import('@electron/modules/window-chrome');
    const errors: unknown[] = [];
    const window = {
      isDestroyed: () => false,
      setBackgroundColor: () => {
        throw new Error('compositor says no');
      },
    };
    expect(applyWindowBackgroundColor(window, '#ffffff', (error) => errors.push(error))).toBe(
      false
    );
    expect(errors).toHaveLength(1);
  });
});

describe('native window background tracks the effective theme (R11-D04)', () => {
  it('re-paints every open window on an explicit light/dark switch', async () => {
    const first = fakeWindow();
    const second = fakeWindow();
    const fakes = await registerWithFakes({
      themeSource: 'dark',
      windows: [first, second],
    });

    fakes.emit('chrome:set-native-theme', 'light');
    expect(first.backgrounds).toEqual(['#ffffff']);
    expect(second.backgrounds).toEqual(['#ffffff']);

    fakes.emit('chrome:set-native-theme', 'dark');
    expect(first.backgrounds).toEqual(['#ffffff', '#181818']);
    expect(second.backgrounds).toEqual(['#ffffff', '#181818']);
  });

  it('auto follows the OS through nativeTheme updated', async () => {
    const window = fakeWindow();
    const fakes = await registerWithFakes({ themeSource: 'system', windows: [window] });

    fakes.nativeTheme.emitUpdated(true); // OS switched to dark while in auto
    expect(window.backgrounds).toEqual(['#181818']);

    fakes.nativeTheme.emitUpdated(false); // OS back to light
    expect(window.backgrounds).toEqual(['#181818', '#ffffff']);
  });

  it('re-syncs on a same-source re-set after an OS appearance change', async () => {
    const window = fakeWindow();
    const fakes = await registerWithFakes({ themeSource: 'system', windows: [window] });

    // OS went dark without the subscription observing it; the renderer
    // re-asserts 'system' (unchanged source) and the background must still
    // be corrected to the new effective theme.
    fakes.nativeTheme.setEffectiveDark(true);
    fakes.emit('chrome:set-native-theme', 'system');
    expect(fakes.nativeTheme.sets).toEqual([]);
    expect(window.backgrounds).toEqual(['#181818']);
  });

  it('skips destroyed windows and windows without setBackgroundColor', async () => {
    const destroyed = fakeWindow({ destroyed: true });
    const bare = fakeWindow({ noSetBackgroundColor: true });
    const live = fakeWindow();
    const fakes = await registerWithFakes({
      themeSource: 'light',
      windows: [destroyed, bare, live],
    });

    fakes.emit('chrome:set-native-theme', 'dark');
    expect(destroyed.backgrounds).toEqual([]);
    expect(bare.backgrounds).toEqual([]);
    expect(live.backgrounds).toEqual(['#181818']);
  });

  it('invalid mode input never touches the window background', async () => {
    const window = fakeWindow();
    const fakes = await registerWithFakes({ themeSource: 'light', windows: [window] });

    fakes.emit('chrome:set-native-theme', 'neon');
    expect(window.backgrounds).toEqual([]);
  });

  it('re-registration replaces the updated subscription instead of stacking', async () => {
    const window = fakeWindow();
    const fakes = await registerWithFakes({ themeSource: 'system', windows: [window] });
    const { registerWindowChromeIpc } = await import('@electron/modules/window-chrome/ipc');
    registerWindowChromeIpc();

    fakes.nativeTheme.emitUpdated(true);
    expect(window.backgrounds).toEqual(['#181818']);
  });
});
