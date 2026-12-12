/**
 * Pure helpers for the window-zoom trio bridge (F10).
 *
 * The main process owns `webContents.setZoomLevel`, so the View menu items,
 * the Ctrl/Cmd keyboard shortcuts, the Ctrl+wheel gesture, and the
 * Appearance "UI Scale" control all funnel through this one
 * clamped scale. Percent is the user-facing unit (100 = the Chromium
 * actual-size baseline); Chromium's internal unit is the zoom level, where
 * factor = ZOOM_FACTOR_BASE ^ level.
 *
 * Oria defaults to 100% UI scale.
 *
 * Ported from the official Hermes Desktop implementation
 * (`runtime/oria-engine/apps/desktop/electron/zoom.ts`): same factor base,
 * same level clamp bounds, half-step,
 * apply-funnel order (set BEFORE notify, so a settings UI Scale control can
 * never drift from the actually-applied level), and the same resize/move
 * re-assert events with a debounce for Linux's noisy `resize`/`move` pair.
 * Everything decision-critical lives here as pure logic over injected ports
 * so the math, the funnel order, and the re-assert wiring are unit-testable
 * without booting Electron; the real webContents/window/store bindings and
 * IPC registration live in `./ipc.ts`.
 */

/** Official zoom factor base (zoom.ts): factor = 1.2 ^ level. */
export const ZOOM_FACTOR_BASE = 1.2;

/** Official level clamp bounds (zoom.ts). */
export const MIN_ZOOM_LEVEL = -9;
export const MAX_ZOOM_LEVEL = 9;

/**
 * Half Chromium's default step (official zoom.ts): matches the keyboard
 * shortcuts, the Ctrl+wheel gesture, and the View menu items.
 */
export const ZOOM_STEP = 0.1;

/** Chromium actual size (100%) for fresh installs and Cmd/Ctrl+0. */
export const DEFAULT_ZOOM_LEVEL = 0;

/**
 * Official clamp (zoom.ts `clampZoomLevel`): non-finite input falls back to
 * the ship default; finite input clamps into [MIN, MAX]. This is the only
 * path a persisted or renderer-supplied level ever takes.
 */
export function clampZoomLevel(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_ZOOM_LEVEL;
  }

  return Math.min(Math.max(value, MIN_ZOOM_LEVEL), MAX_ZOOM_LEVEL);
}

/** Official level → percent (zoom.ts): rounds to a whole percent. */
export function zoomLevelToPercent(level: number): number {
  return Math.round(Math.pow(ZOOM_FACTOR_BASE, clampZoomLevel(level)) * 100);
}

/**
 * Official percent → level (zoom.ts): non-finite or ≤ 0 input falls back to
 * the ship default instead of producing -Infinity/NaN zoom levels.
 */
export function percentToZoomLevel(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) {
    return DEFAULT_ZOOM_LEVEL;
  }

  return clampZoomLevel(Math.log(percent / 100) / Math.log(ZOOM_FACTOR_BASE));
}

/** Payload of every `zoom:changed` notification. */
export interface ZoomChangedPayload {
  level: number;
  percent: number;
}

/**
 * The webContents surface the apply funnel needs. Real binding: an Electron
 * `WebContents` (see `./ipc.ts`); tests inject a recording fake.
 */
export interface ZoomWebContentsPort {
  getZoomLevel(): number;
  setZoomLevel(level: number): void;
  notifyZoomChanged(payload: ZoomChangedPayload): void;
}

/**
 * Apply a clamped zoom level to a webContents AND notify the renderer, in
 * that order (official `applyZoomLevel`). Every path that changes zoom —
 * user action, restore-on-load, lifecycle re-assert — funnels through here
 * so the settings UI Scale control can never drift from the actually-applied
 * level (the official bug where restore set the level but forgot to notify,
 * leaving the control stuck at 100%). Returns the clamped level so callers
 * can persist it.
 */
export function applyZoomLevel(webContents: ZoomWebContentsPort, level: number): number {
  const clamped = clampZoomLevel(level);
  webContents.setZoomLevel(clamped);
  webContents.notifyZoomChanged({ level: clamped, percent: zoomLevelToPercent(clamped) });

  return clamped;
}

/**
 * Official debounce for Linux's noisy `resize`/`move` events (zoom.ts):
 * many mid-drag events collapse into one re-assert.
 */
export const ZOOM_RESIZE_REASSERT_DELAY_MS = 100;

/**
 * Official per-platform re-assert event list (zoom.ts
 * `zoomReassertWindowEvents`): macOS and Windows provide trailing
 * `resized`/`moved` events; Linux only provides the noisy `resize`/`move`
 * pair, which the installer debounces.
 */
export function zoomReassertWindowEvents(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'linux'
    ? ['show', 'restore', 'resize', 'move']
    : ['show', 'restore', 'resized', 'moved'];
}

/** Minimal window surface the re-assert installer needs. */
export interface ZoomReassertWindowPort {
  on(event: string, listener: () => void): unknown;
  isDestroyed?(): boolean;
}

/**
 * Official re-assert installer (zoom.ts `installZoomReassertOnWindowEvents`):
 * Chromium can drop webContents zoom when a BrowserWindow is resized,
 * minimized and restored, or crosses onto a monitor with different display
 * scaling. `show` / `restore` / trailing `resized` / `moved` re-assert
 * immediately; Linux's noisy `resize` / `move` pair debounces to one
 * re-assert per drag. Destroyed windows are skipped.
 */
export function installZoomReassertOnWindowEvents(
  win: ZoomReassertWindowPort | null | undefined,
  reassert: () => void,
  platform: NodeJS.Platform = process.platform
): void {
  if (!win?.on) {
    return;
  }

  let resizeTimer: ReturnType<typeof setTimeout> | undefined;

  for (const event of zoomReassertWindowEvents(platform)) {
    win.on(event, () => {
      if (win.isDestroyed?.()) {
        return;
      }

      if (event !== 'resize' && event !== 'move') {
        reassert();

        return;
      }

      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!win.isDestroyed?.()) {
          reassert();
        }
      }, ZOOM_RESIZE_REASSERT_DELAY_MS);
    });
  }
}

/**
 * Zoom-wiring decision per window kind (official `ZOOM_WINDOW_CONFIG`,
 * adapted to New CC window kinds): chat windows (main + thread) keep global
 * UI zoom; the Quick Entry composer opts out because it sizes its own
 * frameless OS window and inheriting zoom would crop or overflow it.
 * Extracted so the "helper windows opt out, everything else opts in"
 * contract is unit-testable without booting a BrowserWindow.
 */
export const ZOOM_WINDOW_CONFIG = {
  chat: { zoom: true },
  quickEntry: { zoom: false },
} as const;

export type ZoomWindowKind = keyof typeof ZOOM_WINDOW_CONFIG;

/** Official wiring lookup (zoom.ts `zoomWiringForWindowKind`). */
export function zoomWiringForWindowKind(kind: string): { zoom: boolean } {
  return ZOOM_WINDOW_CONFIG[kind as ZoomWindowKind] ?? ZOOM_WINDOW_CONFIG.chat;
}

// ─── Persistence ─────────────────────────────────────────────────────────

/** Official persisted-state file name under userData (main.ts L2390). */
export const ZOOM_STATE_CONFIG_FILE = 'zoom-state.json';

/**
 * Device-local persistence port. Real binding: atomic JSON writes under
 * `app.getPath('userData')` (see `./ipc.ts`); tests inject an in-memory
 * store.
 */
export interface ZoomStateStorePort {
  /** Raw file text, or null when the file is missing/unreadable. */
  readText(): string | null;
  /** Atomic write (temp + rename — never a partial file). */
  writeAtomic(json: string): void;
}

/** Official JSON shape: `{ zoomLevel }`, pretty-printed. */
export function serializeZoomState(zoomLevel: number): string {
  return JSON.stringify({ zoomLevel }, null, 2);
}

/**
 * Official `readZoomState` semantics: parse the JSON and return the level
 * only when it is a finite number; any read/parse failure or non-finite
 * value returns null and callers fall back to the ship default.
 */
export function loadPersistedZoomLevel(store: ZoomStateStorePort): number | null {
  try {
    const text = store.readText();
    if (text == null) {
      return null;
    }
    const raw = JSON.parse(text) as { zoomLevel?: unknown } | null;
    const level = Number(raw?.zoomLevel);

    return Number.isFinite(level) ? level : null;
  } catch {
    return null;
  }
}
