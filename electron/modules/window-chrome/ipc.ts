import { sessionStore } from '../session-store/service';
import path from 'node:path';
import fsSync from 'node:fs';
import { app, BrowserWindow, ipcMain, nativeTheme, powerSaveBlocker } from 'electron';

import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import {
  applyWindowBackgroundColor,
  applyWindowOpacity,
  applyTitleBarOverlay,
  appThemeFromThemeSource,
  clampIntensity,
  createKeepAwake,
  DEFAULT_THEME_SOURCE,
  DEFAULT_TRANSLUCENCY_INTENSITY,
  isThemeSource,
  isWslEnvironment,
  KEEP_AWAKE_CONFIG_FILE,
  mergeActiveWork,
  MODEL_SETTINGS_CONFIG_FILE,
  NATIVE_THEME_CONFIG_FILE,
  normalizeActiveWork,
  normalizeTitleBarTheme,
  parsePersistedKeepAwake,
  parsePersistedThemeSource,
  parsePersistedTranslucency,
  parseStoredAppThemeSource,
  persistBestEffort,
  serializeKeepAwake,
  serializeThemeSource,
  serializeTranslucency,
  titleBarOverlayOptions,
  TRANSLUCENCY_CONFIG_FILE,
  windowBackgroundColor,
  windowOpacity,
  type ActiveWork,
  type ChromeConfigStorePort,
  type ChromeWindowPort,
  type KeepAwake,
  type PowerSaveBlockerPort,
  type ThemeSource,
} from './index';

/**
 * Real userData persistence for one chrome config file (official file names
 * under `app.getPath('userData')`). Writes are atomic: temp file in the same
 * directory → fsync → rename over the target → fsync the directory entry
 * (same durable pattern as the binary-read and zoom stores).
 */
function createUserDataStore(configPath: string): ChromeConfigStorePort {
  return {
    readText() {
      try {
        return fsSync.readFileSync(configPath, 'utf8');
      } catch {
        return null;
      }
    },
    writeAtomic(json) {
      const directory = path.dirname(configPath);
      fsSync.mkdirSync(directory, { recursive: true });
      const temporary = path.join(directory, `.${path.basename(configPath)}.${process.pid}.tmp`);
      try {
        fsSync.writeFileSync(temporary, json, 'utf8');
        fsyncFileSync(temporary);
        fsSync.renameSync(temporary, configPath);
        fsyncDirectorySync(directory);
      } finally {
        if (fsSync.existsSync(temporary)) fsSync.unlinkSync(temporary);
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The nativeTheme surface the handlers need (injected for testing). */
export interface NativeThemePort {
  getThemeSource(): ThemeSource;
  setThemeSource(mode: ThemeSource): void;
  /** Effective theme after light/dark/system resolution (R11-D04). */
  shouldUseDarkColors(): boolean;
  /** Subscribe to nativeTheme 'updated' (auto/system following the OS). */
  onUpdated(listener: () => void): () => void;
}

/**
 * Real binding of the nativeTheme port. Access to the Electron export is
 * deferred to call time so importing this module never requires a complete
 * `electron` surface (partial mocks in unrelated suites stay loadable).
 */
const realNativeTheme: NativeThemePort = {
  getThemeSource: () => nativeTheme.themeSource,
  setThemeSource: (mode) => {
    nativeTheme.themeSource = mode;
  },
  shouldUseDarkColors: () => nativeTheme.shouldUseDarkColors,
  onUpdated: (listener) => {
    nativeTheme.on('updated', listener);
    return () => {
      nativeTheme.removeListener('updated', listener);
    };
  },
};

/** Real binding of the window enumeration port. */
function realGetAllWindows(): ChromeWindowPort[] {
  return BrowserWindow.getAllWindows();
}

// Electron exposes setTitleBarOverlay even on frameless auxiliary windows
// where calling it throws. Only windows created with an overlay can repaint it.
const overlayWindows = new WeakSet<ChromeWindowPort>();
export function registerTitleBarOverlayWindow(window: ChromeWindowPort): void {
  overlayWindows.add(window);
}

/**
 * Deferred binding of Electron's powerSaveBlocker — the export is only
 * touched when the blocker is actually started/stopped/queried (which
 * needs app ready anyway), never at module load.
 */
const lazyPowerSaveBlocker: PowerSaveBlockerPort = {
  start: (type) => powerSaveBlocker.start(type),
  stop: (id) => powerSaveBlocker.stop(id),
  isStarted: (id) => powerSaveBlocker.isStarted(id),
};

let initialized = false;
let themeStore: ChromeConfigStorePort | null = null;
let modelSettingsStore: ChromeConfigStorePort | null = null;
let translucencyStore: ChromeConfigStorePort | null = null;
let keepAwakeStore: ChromeConfigStorePort | null = null;
let translucencyIntensity = DEFAULT_TRANSLUCENCY_INTENSITY;
let activeNativeTheme: NativeThemePort = realNativeTheme;
let activeGetAllWindows: () => ChromeWindowPort[] = realGetAllWindows;
let activeBlocker: PowerSaveBlockerPort = lazyPowerSaveBlocker;
let keepAwake: KeepAwake = createKeepAwake(activeBlocker);
/** Last applied theme source — the snapshot `chrome:get-theme` serves. */
let currentThemeSource: ThemeSource = DEFAULT_THEME_SOURCE;
const activeWorkByWebContents = new Map<number, ActiveWork>();
/** NativeTheme 'updated' subscription (R11-D04), replaced on re-registration. */
let unsubscribeNativeThemeUpdates: (() => void) | null = null;

/**
 * Lazy userData initialization + the cold-launch native-theme pin. The pin
 * mirrors the official module-level `nativeTheme.themeSource =
 * readPersistedThemeSource()` (main.ts ~L745): registration runs in
 * `startPrimaryInstance` BEFORE `app.whenReady()` and before any window is
 * created, so the persisted theme paints the first window natively correct
 * before the renderer has loaded.
 */
function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  try {
    const userData = app.getPath('userData');
    themeStore = createUserDataStore(path.join(userData, NATIVE_THEME_CONFIG_FILE));
    modelSettingsStore = createUserDataStore(path.join(userData, MODEL_SETTINGS_CONFIG_FILE));
    translucencyStore = createUserDataStore(path.join(userData, TRANSLUCENCY_CONFIG_FILE));
    keepAwakeStore = createUserDataStore(path.join(userData, KEEP_AWAKE_CONFIG_FILE));
  } catch {
    // userData unavailable — in-memory only at the official defaults.
    themeStore = null;
    modelSettingsStore = null;
    translucencyStore = null;
    keepAwakeStore = null;
  }
  translucencyIntensity = readTranslucencyIntensity();
  pinNativeThemeSource();
}

function readTranslucencyIntensity(): number {
  if (!translucencyStore) return DEFAULT_TRANSLUCENCY_INTENSITY;
  return parsePersistedTranslucency(translucencyStore.readText());
}

/**
 * Cold-launch pin: store.json holds explicit desktop choices. Older installs read from
 * `userData/model-settings.json` (the `theme` field ONLY — the file can hold
 * provider secrets and its contents must never be logged) and mapped to the
 * native source ('auto' → 'system'). `native-theme.json` is a mirror, not a
 * competing source: it is never consulted as a fallback. Missing/unreadable
 * model-settings theme keeps the current default (system/auto), and the
 * mirror is re-synced to the pinned source. Idempotent; the post-ready
 * restore re-runs it harmlessly.
 */
export function pinNativeThemeSource(): void {
  ensureInitialized();
  const authoritative = modelSettingsStore
    ? parseStoredAppThemeSource(modelSettingsStore.readText())
    : null;
  const selected = sessionStore.getDesktopTheme();
  const persisted =
    selected === 'auto' ? 'system' : (selected ?? authoritative ?? DEFAULT_THEME_SOURCE);
  try {
    activeNativeTheme.setThemeSource(persisted);
  } catch (error) {
    // The pin is cosmetic chrome — a failure logs and the app continues
    // with the OS appearance instead of breaking startup/window creation.
    console.error(`[window-chrome] native theme pin failed: ${errorMessage(error)}`);
  }
  currentThemeSource = persisted;
  // Keep native-theme.json a mirror of the pinned source (best-effort).
  const mirror = themeStore ? parsePersistedThemeSource(themeStore.readText()) : null;
  if (mirror !== persisted) writeThemeSource(persisted);
}

/**
 * Cold-launch keep-awake restore (official `keepAwake.set(
 * readPersistedKeepAwake())` in the whenReady block, main.ts ~L12503).
 * MUST run after app ready — powerSaveBlocker.start throws before ready.
 * Wired from `electron/app/lifecycle.ts`.
 */
export function restoreKeepAwake(): void {
  ensureInitialized();
  const persisted = keepAwakeStore ? parsePersistedKeepAwake(keepAwakeStore.readText()) : false;
  keepAwake.set(persisted);
}

/**
 * One-call startup restore for the lifecycle wiring: theme re-pin (already
 * applied at registration; kept so the restore is self-contained) + the
 * keep-awake restore. Translucency needs no restore call — the persisted
 * intensity is applied through the `opacity` constructor option at window
 * creation (official semantics).
 */
export function restoreWindowChromeState(): void {
  pinNativeThemeSource();
  restoreKeepAwake();
}

/** Merged active-work picture across live renderers (future quit-guard seam). */
export function getMergedActiveWork(): ActiveWork {
  return mergeActiveWork(activeWorkByWebContents.values());
}

/**
 * Window-creation opacity (official `opacity: windowOpacity()` in the
 * BrowserWindow options, main.ts ~L8877): the persisted intensity applied
 * at construction, before the renderer reports its value. Wired into
 * `createAppWindow` in `electron/app/main-window.ts`.
 */
export function currentWindowOpacity(): number {
  ensureInitialized();
  return windowOpacity(translucencyIntensity);
}

/** Current effective intensity (test/diagnostic accessor). */
export function getCurrentTranslucencyIntensity(): number {
  ensureInitialized();
  return translucencyIntensity;
}

/** Whether the machine-global blocker is currently held (diagnostic). */
export function isKeepAwakeActive(): boolean {
  return keepAwake.isActive();
}

function writeThemeSource(mode: ThemeSource): void {
  persistBestEffort(themeStore, serializeThemeSource(mode), (error) =>
    console.error(`[window-chrome] native theme persist failed: ${errorMessage(error)}`)
  );
}

function writeTranslucency(intensity: number): void {
  persistBestEffort(translucencyStore, serializeTranslucency(intensity), (error) =>
    console.error(`[window-chrome] translucency persist failed: ${errorMessage(error)}`)
  );
}

function writeKeepAwake(on: boolean): void {
  persistBestEffort(keepAwakeStore, serializeKeepAwake(on), (error) =>
    console.error(`[window-chrome] keep-awake persist failed: ${errorMessage(error)}`)
  );
}

/** The renderer's translucency payload carries the intensity. */
function extractIntensity(payload: unknown): unknown {
  if (payload !== null && typeof payload === 'object') {
    return (payload as Record<string, unknown>).intensity;
  }
  return undefined;
}

/** Push the current theme snapshot to every open window (quick entry sync). */
function broadcastThemeChanged(): void {
  const payload = { mode: appThemeFromThemeSource(currentThemeSource) };
  for (const window of activeGetAllWindows()) {
    try {
      window.webContents?.send('chrome:theme-changed', payload);
    } catch (error) {
      console.error(`[window-chrome] theme broadcast failed: ${errorMessage(error)}`);
    }
  }
}

/**
 * Keep every open window's native background color in step with the EFFECTIVE
 * theme (R11-D04). The creation-time `backgroundColor` is a snapshot; without
 * this, switching dark → light left the native window at #181818 (and auto
 * never followed the OS at all). Idempotent — safe to re-run on every theme
 * change and on nativeTheme 'updated'.
 */
export function syncWindowBackgroundColors(): void {
  const color = windowBackgroundColor(activeNativeTheme.shouldUseDarkColors());
  for (const window of activeGetAllWindows()) {
    applyWindowBackgroundColor(window, color, (error) =>
      console.error(`[window-chrome] background color apply failed: ${errorMessage(error)}`)
    );
  }
}

export function getDesktopTheme() {
  return appThemeFromThemeSource(currentThemeSource);
}

export function setDesktopThemeSource(mode: unknown): void {
  if (!isThemeSource(mode)) return;
  if (activeNativeTheme.getThemeSource() !== mode) {
    activeNativeTheme.setThemeSource(mode);
    writeThemeSource(mode);
  }
  if (currentThemeSource !== mode) {
    currentThemeSource = mode;
    broadcastThemeChanged();
  }
  // R11-D04: the native window background tracks the effective theme for
  // every valid request (idempotent) — including a same-source re-set that
  // can follow an OS appearance change while in auto.
  syncWindowBackgroundColors();
}

export function registerWindowChromeIpc(): void {
  ensureInitialized();

  // R11-D04: auto must follow the OS — nativeTheme 'updated' re-syncs every
  // window's native background to the new effective theme. Re-registration
  // replaces the previous subscription instead of stacking.
  unsubscribeNativeThemeUpdates?.();
  unsubscribeNativeThemeUpdates = activeNativeTheme.onUpdated(() => {
    syncWindowBackgroundColors();
  });

  // Authoritative theme snapshot for renderer bootstraps that do not run the
  // app settings store (the Quick Entry window).
  ipcMain.handle('chrome:get-theme', () => ({
    mode: appThemeFromThemeSource(currentThemeSource),
  }));

  // Official oriaCore:native-theme semantics (main.ts ~L11278): validate
  // against the THEME_SOURCES set (invalid → silent no-op); only a CHANGED
  // source is applied + persisted.
  ipcMain.on('chrome:set-native-theme', (_event, mode: unknown) => {
    setDesktopThemeSource(mode);
  });

  // Official oriaCore:translucency semantics (main.ts ~L11291): clamp the
  // payload intensity; an unchanged value no-ops; a change persists and
  // re-applies opacity to EVERY open window (no recreation).
  ipcMain.on('chrome:set-translucency', (_event, payload: unknown) => {
    const next = clampIntensity(extractIntensity(payload));
    if (next === translucencyIntensity) return;
    translucencyIntensity = next;
    writeTranslucency(next);
    const opacity = windowOpacity(next);
    for (const window of activeGetAllWindows()) {
      applyWindowOpacity(window, opacity, (error) =>
        console.error(`[window-chrome] translucency apply failed: ${errorMessage(error)}`)
      );
    }
  });

  // Official oriaCore:keep-awake semantics (main.ts ~L11306): Boolean
  // coercion, the one blocker through the state machine, persist `{ on }`
  // (write failure → log only, never throw).
  ipcMain.on('chrome:set-keep-awake', (_event, on: unknown) => {
    const enabled = Boolean(on);
    keepAwake.set(enabled);
    writeKeepAwake(enabled);
  });

  // Official oriaCore:active-work semantics (main.ts ~L11245): each renderer
  // reports the turns it has in flight, keyed by webContents id so a closed
  // window stops counting. New CC currently exposes the merged picture to
  // future quit-guard/stream-throttle consumers; no prompt is wired yet.
  ipcMain.on('chrome:set-active-work', (event, payload: unknown) => {
    const id = event.sender.id;
    if (!activeWorkByWebContents.has(id)) {
      event.sender.once?.('destroyed', () => {
        activeWorkByWebContents.delete(id);
      });
    }
    activeWorkByWebContents.set(id, normalizeActiveWork(payload));
  });

  // Official oriaCore:titlebar-theme semantics (main.ts ~L11259): validate the
  // two hex colors and repaint windows created with a native overlay.
  // macOS keeps the inset traffic lights; Win/Linux paint the
  // transparent bar with the renderer's symbol color.
  ipcMain.on('chrome:set-titlebar-theme', (_event, payload: unknown) => {
    const theme = normalizeTitleBarTheme(payload);
    if (!theme) return;
    const options = titleBarOverlayOptions(theme, {
      platform: process.platform,
      isWsl: isWslEnvironment(),
      isDark: nativeTheme.shouldUseDarkColors,
    });
    for (const window of activeGetAllWindows()) {
      if (!overlayWindows.has(window)) continue;
      applyTitleBarOverlay(window, options, (error) =>
        console.error(`[window-chrome] titlebar overlay apply failed: ${errorMessage(error)}`)
      );
    }
  });
}

export interface OriaCoreWindowStatePayload {
  isFullscreen: boolean;
  isMinimized: boolean;
  isVisible: boolean;
  isMaximized: boolean;
}

export function currentWindowStatePayload(window: BrowserWindow): OriaCoreWindowStatePayload {
  return {
    isFullscreen: window.isFullScreen(),
    isMinimized: window.isMinimized(),
    isVisible: window.isVisible(),
    isMaximized: window.isMaximized(),
  };
}

/**
 * Push maximize/fullscreen/minimize/restore transitions to the renderer
 * (official `oria-core:window-state-changed`). New CC's renderer uses this for
 * chrome adjustments that depend on the window's current geometry posture.
 */
export function installWindowStatePush(window: BrowserWindow): () => void {
  if (window.isDestroyed()) return () => undefined;
  const send = () => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send('chrome:window-state-changed', currentWindowStatePayload(window));
  };
  window.on('maximize', send);
  window.on('unmaximize', send);
  window.on('enter-full-screen', send);
  window.on('leave-full-screen', send);
  window.on('minimize', send);
  window.on('restore', send);
  return () => {
    window.removeListener('maximize', send);
    window.removeListener('unmaximize', send);
    window.removeListener('enter-full-screen', send);
    window.removeListener('leave-full-screen', send);
    window.removeListener('minimize', send);
    window.removeListener('restore', send);
  };
}

/** Test-only overrides; each provided key replaces, null restores the real binding. */
export interface WindowChromeTestPorts {
  themeStore?: ChromeConfigStorePort | null;
  modelSettingsStore?: ChromeConfigStorePort | null;
  translucencyStore?: ChromeConfigStorePort | null;
  keepAwakeStore?: ChromeConfigStorePort | null;
  nativeTheme?: NativeThemePort | null;
  getAllWindows?: (() => ChromeWindowPort[]) | null;
  blocker?: PowerSaveBlockerPort | null;
}

/**
 * Test-only seam: swap any of the ports; pass `null` for a key to restore
 * its real binding. Marks the module initialized so tests never probe the
 * real userData directory. Production callers never use this.
 */
export function setWindowChromePortsForTesting(ports: WindowChromeTestPorts): void {
  initialized = true;
  if ('themeStore' in ports) themeStore = ports.themeStore ?? null;
  if ('modelSettingsStore' in ports) modelSettingsStore = ports.modelSettingsStore ?? null;
  if ('translucencyStore' in ports) {
    translucencyStore = ports.translucencyStore ?? null;
    translucencyIntensity = readTranslucencyIntensity();
  }
  if ('keepAwakeStore' in ports) keepAwakeStore = ports.keepAwakeStore ?? null;
  if ('nativeTheme' in ports) activeNativeTheme = ports.nativeTheme ?? realNativeTheme;
  if ('getAllWindows' in ports) activeGetAllWindows = ports.getAllWindows ?? realGetAllWindows;
  if ('blocker' in ports) activeBlocker = ports.blocker ?? lazyPowerSaveBlocker;
  keepAwake = createKeepAwake(activeBlocker);
  currentThemeSource = DEFAULT_THEME_SOURCE;
}

/**
 * Test-only seam: forget the lazy userData initialization and every port
 * override so the next registration re-reads `app.getPath('userData')`
 * (mocked in tests).
 */
export function resetWindowChromeIpcForTesting(): void {
  initialized = false;
  unsubscribeNativeThemeUpdates?.();
  unsubscribeNativeThemeUpdates = null;
  themeStore = null;
  modelSettingsStore = null;
  translucencyStore = null;
  keepAwakeStore = null;
  activeWorkByWebContents.clear();
  translucencyIntensity = DEFAULT_TRANSLUCENCY_INTENSITY;
  activeNativeTheme = realNativeTheme;
  activeGetAllWindows = realGetAllWindows;
  activeBlocker = lazyPowerSaveBlocker;
  keepAwake = createKeepAwake(activeBlocker);
  currentThemeSource = DEFAULT_THEME_SOURCE;
}
