/**
 * Pure helpers for the window-chrome trio bridge (F14).
 *
 * Three official Hermes Desktop top-level chrome sends have portable
 * semantics and clear future consumers in New CC (settings theme sync, a
 * translucency slider, a keep-awake toggle):
 *
 * 1. Native theme — main pins `nativeTheme.themeSource` to the app theme
 *    ('dark' | 'light' | 'system') so the NATIVE window appearance follows
 *    the app instead of the OS. Validated against the official THEME_SOURCES
 *    set; invalid input is a silent no-op; a changed value persists to
 *    `native-theme.json` so a cold launch paints correctly before the
 *    renderer loads.
 * 2. Translucency — one 0–100 see-through lever mapped to the native window
 *    opacity (`1 - (intensity / 100) * 0.7`; 0 = fully opaque, 100 = the
 *    0.3 floor). Unchanged values no-op; a change persists to
 *    `translucency.json` and re-applies opacity to EVERY open window at
 *    runtime (no window recreation).
 * 3. Keep-awake — one machine-global power-save blocker
 *    ('prevent-app-suspension') for long/overnight runs, owned by a small
 *    state machine with start/stop idempotence. The toggle persists to
 *    `keep-awake.json`; a cold launch restores it once the app is ready
 *    (powerSaveBlocker needs app ready).
 *
 * Ported from the official Hermes Desktop implementation
 * (`runtime/oria-engine/apps/desktop/electron/main.ts` ~L706-796 and
 * ~L11278-11331, plus `electron/power-save.ts`): same validation set, same
 * clamp math, same opacity mapping, same apply guards, same blocker
 * semantics, same persistence shapes. Everything decision-critical lives
 * here as pure logic over injected ports so the validation, the clamp, the
 * state machine, and the persistence round trips are unit-testable without
 * booting Electron; the real nativeTheme/window/powerSaveBlocker bindings
 * and IPC registration live in `./ipc.ts`.
 */

import fs from 'node:fs';

// ─── Native theme ─────────────────────────────────────────────────────────

/** The three theme sources the official THEME_SOURCES set accepts. */
export type ThemeSource = 'dark' | 'light' | 'system';

/** Official validation set (main.ts ~L719). Anything else is a no-op. */
export const THEME_SOURCES: ReadonlySet<string> = new Set(['dark', 'light', 'system']);

/** Official default when the persisted theme is missing or malformed. */
export const DEFAULT_THEME_SOURCE: ThemeSource = 'system';

/** Official file name under `app.getPath('userData')`. */
export const NATIVE_THEME_CONFIG_FILE = 'native-theme.json';

/** Official membership check — the only gate the IPC handler applies. */
export function isThemeSource(value: unknown): value is ThemeSource {
  return typeof value === 'string' && THEME_SOURCES.has(value);
}

/** Persisted shape of `native-theme.json`. */
export interface PersistedThemeSource {
  themeSource: ThemeSource;
}

/** Official write shape (main.ts `writePersistedThemeSource`). */
export function serializeThemeSource(mode: ThemeSource): string {
  return JSON.stringify({ themeSource: mode } satisfies PersistedThemeSource, null, 2);
}

/**
 * Official read semantics (main.ts `readPersistedThemeSource`): a missing
 * file, malformed JSON, or an unrecognized `themeSource` all fall back to
 * the 'system' default like a fresh install.
 */
export function parsePersistedThemeSource(json: string | null): ThemeSource {
  if (json === null) return DEFAULT_THEME_SOURCE;
  try {
    const parsed: unknown = JSON.parse(json);
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      isThemeSource((parsed as PersistedThemeSource).themeSource)
    ) {
      return (parsed as PersistedThemeSource).themeSource;
    }
  } catch {
    // Missing / malformed → follow the OS like a fresh install.
  }
  return DEFAULT_THEME_SOURCE;
}

// ─── AppSettings theme (authoritative source) ─────────────────────────────

/**
 * Official file name of the desktop model settings under
 * `app.getPath('userData')`. The `theme` field of this file is the
 * authoritative AppSettings theme; `native-theme.json` is only a mirror.
 * The file can contain provider secrets — callers must read ONLY the theme
 * field and must never log the rest of the contents.
 */
export const MODEL_SETTINGS_CONFIG_FILE = 'model-settings.json';

/**
 * Map the AppSettings theme intent to the three official theme sources:
 * 'light' → 'light', 'dark' → 'dark', 'auto' → 'system'. 'auto' must never
 * travel as a native source (the THEME_SOURCES set rejects it).
 */
export function themeSourceFromAppTheme(theme: unknown): ThemeSource | null {
  if (theme === 'light' || theme === 'dark') return theme;
  if (theme === 'auto') return 'system';
  return null;
}

/**
 * Parse the stored AppSettings theme out of `model-settings.json`, touching
 * ONLY the `theme` field. Returns null when the file is missing, malformed,
 * or the theme is unrecognized — callers then keep the current default
 * (system/auto) instead of guessing.
 */
export function parseStoredAppThemeSource(json: string | null): ThemeSource | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed === null || typeof parsed !== 'object') return null;
    return themeSourceFromAppTheme((parsed as { theme?: unknown }).theme);
  } catch {
    // Malformed (possibly a secrets file being written) — never log content.
    return null;
  }
}

/** Inverse mapping for renderer snapshots ('system' follows the OS = auto). */
export function appThemeFromThemeSource(source: ThemeSource): 'light' | 'dark' | 'auto' {
  return source === 'system' ? 'auto' : source;
}

// ─── Translucency ─────────────────────────────────────────────────────────

/** Official file name under `app.getPath('userData')`. */
export const TRANSLUCENCY_CONFIG_FILE = 'translucency.json';

/** Official default: 0 = off (fully opaque). */
export const DEFAULT_TRANSLUCENCY_INTENSITY = 0;

/**
 * Official clamp (main.ts `clampIntensity`): round, clamp [0, 100],
 * non-finite input (undefined / NaN / Infinity / non-numeric strings)
 * falls back to 0. This is the only path a persisted or renderer-supplied
 * intensity ever takes.
 */
export function clampIntensity(value: unknown): number {
  const rounded = Math.round(Number(value));
  return Number.isFinite(rounded) ? Math.min(100, Math.max(0, rounded)) : 0;
}

/**
 * Official intensity → window opacity mapping (main.ts `windowOpacity`):
 * 0 → 1 (fully opaque), 100 → 0.3 floor so the most see-through setting is
 * still usable rather than nearly invisible.
 */
export function windowOpacity(intensity: number): number {
  return 1 - (intensity / 100) * 0.7;
}

/** Persisted shape of `translucency.json`. */
export interface PersistedTranslucency {
  intensity: number;
}

/** Official write shape (main.ts `writePersistedTranslucency`). */
export function serializeTranslucency(intensity: number): string {
  return JSON.stringify({ intensity } satisfies PersistedTranslucency, null, 2);
}

/**
 * Official read semantics (main.ts `readPersistedTranslucency`): the stored
 * value runs through the same clamp, and a missing/malformed file falls
 * back to the 0 default.
 */
export function parsePersistedTranslucency(json: string | null): number {
  if (json === null) return DEFAULT_TRANSLUCENCY_INTENSITY;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed !== null && typeof parsed === 'object') {
      return clampIntensity((parsed as PersistedTranslucency).intensity);
    }
  } catch {
    // Missing / malformed → the off default.
  }
  return DEFAULT_TRANSLUCENCY_INTENSITY;
}

/**
 * The live-window surface the opacity apply needs. Real binding: an
 * Electron `BrowserWindow` (see `./ipc.ts`); tests inject recording fakes.
 */
export interface ChromeWindowPort {
  isDestroyed(): boolean;
  setOpacity?(opacity: number): void;
  getBackgroundColor?(): string;
  setBackgroundColor?(color: string): void;
  setTitleBarOverlay?(options: { color?: string; symbolColor?: string; height?: number }): void;
  /** Present on real BrowserWindows; used to broadcast theme snapshots. */
  webContents?: { send(channel: string, ...args: unknown[]): void };
}

/**
 * Official apply guard (main.ts `applyWindowTranslucency`): a missing or
 * destroyed window, or one without `setOpacity`, is skipped silently; a
 * throwing `setOpacity` is reported through `onError` and never propagates
 * (`setOpacity` is a no-op on Linux, which is fine — it just stays opaque).
 * Returns whether the opacity was applied.
 */
export function applyWindowOpacity(
  window: ChromeWindowPort | null | undefined,
  opacity: number,
  onError?: (error: unknown) => void
): boolean {
  if (!window || window.isDestroyed() || typeof window.setOpacity !== 'function') {
    return false;
  }
  try {
    window.setOpacity(opacity);
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}

/**
 * Native window background for the EFFECTIVE theme (R11-D04): the
 * BrowserWindow `backgroundColor` chosen at creation must track later theme
 * switches (explicit light/dark AND auto following the OS), or a stale dark
 * backdrop shows through in light mode.
 */
export function windowBackgroundColor(isDark: boolean): string {
  return isDark ? '#181818' : '#ffffff';
}

/**
 * Apply guard mirroring `applyWindowOpacity`: a missing or destroyed window,
 * or one without `setBackgroundColor`, is skipped silently. Preserve clear
 * backgrounds for macOS vibrancy and transparent overlays. Native errors go
 * through `onError`. Returns whether the background color was applied.
 */
export function applyWindowBackgroundColor(
  window: ChromeWindowPort | null | undefined,
  color: string,
  onError?: (error: unknown) => void
): boolean {
  if (!window || window.isDestroyed() || typeof window.setBackgroundColor !== 'function') {
    return false;
  }
  try {
    // Electron drops alpha from the getter, so clear black reads as #000000.
    if (window.getBackgroundColor?.() === '#000000') return false;
    window.setBackgroundColor(color);
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}

// ─── Keep awake ───────────────────────────────────────────────────────────

/** Official file name under `app.getPath('userData')`. */
export const KEEP_AWAKE_CONFIG_FILE = 'keep-awake.json';

/** The blocker types Electron's powerSaveBlocker accepts. */
export type KeepAwakeType = 'prevent-app-suspension' | 'prevent-display-sleep';

/**
 * The slice of Electron's `powerSaveBlocker` the state machine uses
 * (injected for testing; official `PowerSaveBlockerLike`).
 */
export interface PowerSaveBlockerPort {
  start(type: KeepAwakeType): number;
  stop(id: number): void;
  isStarted(id: number): boolean;
}

/** The keep-awake state machine surface (official `KeepAwake`). */
export interface KeepAwake {
  /** Turn the blocker on/off (idempotent). Returns the resulting state. */
  set(on: boolean): boolean;
  isActive(): boolean;
}

/**
 * Official factory (power-save.ts `createKeepAwake`): owns the ONE blocker
 * id. `prevent-app-suspension` stops the system from sleeping while still
 * letting the display dim. `set(true)` starts only when not already active;
 * `set(false)` stops only a started blocker and always clears the id;
 * setting the same state is a no-op. Electron auto-releases the blocker on
 * quit.
 */
export function createKeepAwake(
  blocker: PowerSaveBlockerPort,
  type: KeepAwakeType = 'prevent-app-suspension'
): KeepAwake {
  let id: number | null = null;

  const isActive = () => id !== null && blocker.isStarted(id);

  return {
    isActive,
    set(on) {
      if (on && !isActive()) {
        id = blocker.start(type);
      } else if (!on && id !== null) {
        if (blocker.isStarted(id)) {
          blocker.stop(id);
        }
        id = null;
      }
      return isActive();
    },
  };
}

/** Persisted shape of `keep-awake.json`. */
export interface PersistedKeepAwake {
  on: boolean;
}

/** Official write shape (main.ts keep-awake handler). */
export function serializeKeepAwake(on: boolean): string {
  return JSON.stringify({ on } satisfies PersistedKeepAwake, null, 2);
}

/**
 * Official read semantics (main.ts `readPersistedKeepAwake`): only a
 * literal `on === true` restores the blocker; anything else (missing file,
 * malformed JSON, truthy-but-not-true values) falls back to off.
 */
export function parsePersistedKeepAwake(json: string | null): boolean {
  if (json === null) return false;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed !== null && typeof parsed === 'object') {
      return (parsed as PersistedKeepAwake).on === true;
    }
  } catch {
    // Missing / malformed → the blocker stays off.
  }
  return false;
}

// ─── Persistence port ─────────────────────────────────────────────────────

/**
 * One JSON config file under userData (same shape as the binary-read and
 * zoom store ports): `readText` returns null when the file is absent or
 * unreadable; `writeAtomic` performs the durable temp→fsync→rename write.
 */
export interface ChromeConfigStorePort {
  readText(): string | null;
  writeAtomic(json: string): void;
}

/**
 * Official best-effort persistence: a write failure is reported through
 * `onError` (log-only upstream) and never throws — a disk problem must not
 * break the chrome UX. Returns whether the write succeeded.
 */
export function persistBestEffort(
  store: ChromeConfigStorePort | null,
  json: string,
  onError?: (error: unknown) => void
): boolean {
  if (!store) return false;
  try {
    store.writeAtomic(json);
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}

// ─── Active work ──────────────────────────────────────────────────────────

/** Turns in flight, so the main process can reflect OS-level surfaces. */
export interface ActiveWork {
  /** Titles of sessions running a turn. Untitled sessions contribute a count only. */
  titles: string[];
  /** Running turns, including untitled ones — always >= titles.length. */
  count: number;
}

export const NO_ACTIVE_WORK: ActiveWork = { count: 0, titles: [] };

/** Coerce an IPC payload from an untrusted renderer into an ActiveWork. */
export function normalizeActiveWork(payload: unknown): ActiveWork {
  if (!payload || typeof payload !== 'object') {
    return NO_ACTIVE_WORK;
  }

  const raw = payload as { count?: unknown; titles?: unknown };
  const titles = Array.isArray(raw.titles)
    ? raw.titles
        .filter((title): title is string => typeof title === 'string')
        .map((title) => title.trim())
        .filter(Boolean)
    : [];
  const count =
    typeof raw.count === 'number' && Number.isFinite(raw.count)
      ? Math.max(0, Math.floor(raw.count))
      : 0;

  return { count: Math.max(count, titles.length), titles };
}

/** Merge every window's report into one. Windows can show the same session. */
export function mergeActiveWork(reports: Iterable<ActiveWork>): ActiveWork {
  const titles: string[] = [];
  let count = 0;

  for (const report of reports) {
    count = Math.max(count, report.count);
    for (const title of report.titles) {
      if (!titles.includes(title)) {
        titles.push(title);
      }
    }
  }

  return { count: Math.max(count, titles.length), titles };
}

// ─── Titlebar theme ───────────────────────────────────────────────────────

/** Theme colors the renderer reports for the native titlebar overlay. */
export interface RendererTitleBarTheme {
  background: string;
  foreground: string;
}

/** Official hex gate (main.ts `isHexColor`): exactly six hex digits. */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/** Official `oria-core:titlebar-theme` payload gate; invalid → null. */
export function normalizeTitleBarTheme(payload: unknown): RendererTitleBarTheme | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const raw = payload as { background?: unknown; foreground?: unknown };
  if (!isHexColor(raw.background) || !isHexColor(raw.foreground)) {
    return null;
  }
  return { background: raw.background, foreground: raw.foreground };
}

/** Transparent WCO — renderer chrome shows through. */
export const TITLEBAR_OVERLAY_COLOR = 'rgba(1, 0, 0, 0)';

/** Official titlebar height used by the Windows/Linux overlay reservation. */
export const TITLEBAR_HEIGHT = 34;

/**
 * Official WSL gate (bootstrap-platform `isWslEnvironment`): WSLg paints the
 * window controls via the RDP host, so an Electron overlay leaves a dead gap.
 */
export function isWslEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== 'linux') {
    return false;
  }
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) {
    return true;
  }
  try {
    const release = fs.readFileSync('/proc/sys/kernel/osrelease', 'utf8');
    return /microsoft|wsl/i.test(release);
  } catch {
    return false;
  }
}

/**
 * Official `getTitleBarOverlayOptions` port (main.ts ~L817): macOS keeps the
 * inset traffic lights (Tahoe height 0); WSLg skips the overlay; Win/Linux
 * paint a transparent bar whose symbol color follows the renderer theme or
 * the native dark/light fallback.
 */
export function titleBarOverlayOptions(
  theme: RendererTitleBarTheme | null,
  options: { platform?: NodeJS.Platform; isWsl?: boolean; isDark?: boolean } = {}
): false | { color?: string; height?: number; symbolColor?: string } {
  const platform = options.platform ?? process.platform;
  const isDark = options.isDark ?? false;

  if (platform === 'darwin') {
    return { height: 0 };
  }

  if (!platform.startsWith('win') && (options.isWsl ?? isWslEnvironment())) {
    return false;
  }

  return {
    color: TITLEBAR_OVERLAY_COLOR,
    height: TITLEBAR_HEIGHT,
    symbolColor:
      theme && isHexColor(theme.foreground) ? theme.foreground : isDark ? '#f7f7f7' : '#242424',
  };
}

/**
 * Push refreshed overlay options to a live window. No-op for a missing /
 * destroyed window or a build without `setTitleBarOverlay`; a throwing
 * call is reported and never propagates (official `applyTitleBarOverlay`).
 */
export function applyTitleBarOverlay(
  window: ChromeWindowPort | null | undefined,
  options: false | { color?: string; symbolColor?: string; height?: number },
  onError?: (error: unknown) => void
): boolean {
  if (
    !options ||
    !window ||
    window.isDestroyed() ||
    typeof window.setTitleBarOverlay !== 'function'
  ) {
    return false;
  }
  try {
    window.setTitleBarOverlay(options);
    return true;
  } catch (error) {
    onError?.(error);
    return false;
  }
}
