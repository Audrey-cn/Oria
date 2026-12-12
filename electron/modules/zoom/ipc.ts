import fsSync from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';

import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import {
  applyZoomLevel,
  DEFAULT_ZOOM_LEVEL,
  installZoomReassertOnWindowEvents,
  loadPersistedZoomLevel,
  percentToZoomLevel,
  serializeZoomState,
  ZOOM_STATE_CONFIG_FILE,
  ZOOM_STEP,
  zoomLevelToPercent,
  type ZoomStateStorePort,
  type ZoomWebContentsPort,
} from './index';

/**
 * Real userData persistence for the zoom level (official file name under
 * `app.getPath('userData')`). Writes are atomic: temp file in the same
 * directory → fsync → rename over the target → fsync the directory entry.
 * A null store (userData unavailable) keeps zoom in memory only.
 */
function createUserDataStore(configPath: string): ZoomStateStorePort {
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

let activeStore: ZoomStateStorePort | null = null;
let initialized = false;

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  try {
    const configPath = path.join(app.getPath('userData'), ZOOM_STATE_CONFIG_FILE);
    activeStore = createUserDataStore(configPath);
  } catch {
    // userData unavailable — zoom stays in memory only at the ship default.
    activeStore = null;
  }
}

/**
 * Test-only seam: replace the persistence store; pass `null` to restore
 * lazy userData initialization on the next registration. IPC tests drive
 * deterministic persistence through the store instead of relying on the
 * real userData directory. Production callers never use this.
 */
export function setZoomPortsForTesting(store: ZoomStateStorePort | null): void {
  activeStore = store;
  initialized = true;
}

/**
 * Test-only seam: forget the lazy userData initialization so the next
 * registration re-reads `app.getPath('userData')` (mocked in tests).
 */
export function resetZoomIpcForTesting(): void {
  initialized = false;
  activeStore = null;
}

function readZoomState(): number | null {
  ensureInitialized();
  if (!activeStore) return null;
  return loadPersistedZoomLevel(activeStore);
}

/**
 * Official best-effort persist (main.ts `writeZoomState`): log and continue
 * — a disk failure must never break the zoom UX.
 */
function writeZoomState(zoomLevel: number): void {
  ensureInitialized();
  if (!activeStore) return;
  try {
    activeStore.writeAtomic(serializeZoomState(zoomLevel));
  } catch (error) {
    console.error(
      `[zoom] json persist failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/** Real webContents binding of the apply-funnel port. */
function zoomWebContentsPort(webContents: Electron.WebContents): ZoomWebContentsPort {
  return {
    getZoomLevel: () => webContents.getZoomLevel(),
    setZoomLevel: (level) => webContents.setZoomLevel(level),
    notifyZoomChanged: (payload) => {
      webContents.send('zoom:changed', payload);
    },
  };
}

/**
 * Official `setAndPersistZoomLevel` (main.ts ~L5631), minus the legacy
 * renderer-localStorage mirror (New CC has no pre-JSON installs to migrate):
 * apply + notify in one funnel so the renderer can never drift, then persist
 * the clamped level to the main-process JSON — the primary store, which
 * survives crash recovery wiping Electron's cache/storage folders.
 */
export function setAndPersistZoomLevel(window: BrowserWindow | null, zoomLevel: number): void {
  if (!window || window.isDestroyed()) {
    return;
  }

  const next = applyZoomLevel(zoomWebContentsPort(window.webContents), zoomLevel);
  writeZoomState(next);
}

/**
 * Official `restorePersistedZoomLevel` (main.ts ~L5653), minus the legacy
 * localStorage fallback: the JSON store wins; a missing/corrupt store paints
 * the ship default. `applyZoomLevel` notifies the renderer so a future UI
 * Scale control stays in sync.
 */
export function restorePersistedZoomLevel(window: BrowserWindow | null): void {
  if (!window || window.isDestroyed()) {
    return;
  }

  const saved = readZoomState();
  applyZoomLevel(zoomWebContentsPort(window.webContents), saved ?? DEFAULT_ZOOM_LEVEL);
}

const IS_MAC = process.platform === 'darwin';

/**
 * Official `installZoomShortcuts` (main.ts ~L5690): override Ctrl/Cmd
 * +/-/0 with half Chromium's default zoom step (ZOOM_STEP is 0.1 vs
 * Chromium's 0.2) and route Ctrl/Cmd+wheel through the same funnel. The
 * menu items cover the platforms where the menu consumes the chord; this
 * belt-and-braces path catches every keystroke the menu does not.
 */
function installZoomShortcuts(window: BrowserWindow): void {
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const mod = IS_MAC ? input.meta : input.control;

    if (!mod || input.alt) {
      return;
    }

    const key = input.key;

    if (key === '0') {
      if (input.shift) {
        return; // Ctrl/Cmd+Shift+0 is not a zoom chord — leave it alone
      }

      event.preventDefault();
      setAndPersistZoomLevel(window, DEFAULT_ZOOM_LEVEL);
    } else if (key === '=' || key === '+') {
      // Zoom-in must accept the shift modifier: on US layouts Plus is
      // physically Shift+=, so Cmd+Plus arrives as Cmd+Shift+'+' (or '='
      // depending on platform). A blanket shift guard silently dropped
      // keyboard zoom-in on macOS in the official (#43517).
      event.preventDefault();
      setAndPersistZoomLevel(window, window.webContents.getZoomLevel() + ZOOM_STEP);
    } else if (key === '-') {
      if (input.shift) {
        return; // Shift+'-' is '_' territory on most layouts, not zoom-out
      }

      event.preventDefault();
      setAndPersistZoomLevel(window, window.webContents.getZoomLevel() - ZOOM_STEP);
    }
  });

  // Ctrl/Cmd + mouse wheel — the standard desktop/browser zoom gesture
  // (official #40295). Chromium surfaces it as the main-process
  // 'zoom-changed' event (wheel events are DOM-side, so before-input-event
  // never sees them). Route through the same persist+notify funnel so wheel
  // zoom survives restarts, using the same half step for consistency.
  window.webContents.on('zoom-changed', (event, zoomDirection) => {
    event.preventDefault();
    const delta = zoomDirection === 'in' ? ZOOM_STEP : -ZOOM_STEP;
    setAndPersistZoomLevel(window, window.webContents.getZoomLevel() + delta);
  });
}

/**
 * One-call zoom wiring for a chat window — the official
 * `wireCommonWindowHandlers` zoom block: keyboard half-steps and Ctrl+wheel
 * through the persist+notify funnel, re-assert on show/restore/resize/move
 * transitions, and restore on EVERY full load (not `once` — the crash
 * recovery path reloads and fires did-finish-load again after a once
 * listener is spent, official #46429). Helper windows (Quick Entry) are
 * intentionally never passed here; see `ZOOM_WINDOW_CONFIG`.
 */
export function installZoomOnAppWindow(window: BrowserWindow): void {
  installZoomShortcuts(window);
  installZoomReassertOnWindowEvents(window, () => restorePersistedZoomLevel(window));
  window.webContents.on('did-finish-load', () => restorePersistedZoomLevel(window));
}

export function registerZoomIpc(): void {
  ensureInitialized();

  // Official get semantics (main.ts ~L10084): reads target the asking
  // window; a gone window falls back to the ship default instead of
  // erroring. The `ok` flag is the New CC envelope addition.
  ipcMain.handle('zoom:get', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);

    const level =
      window && !window.isDestroyed() ? window.webContents.getZoomLevel() : DEFAULT_ZOOM_LEVEL;

    return { ok: true as const, level, percent: zoomLevelToPercent(level) };
  });

  // Official set semantics (main.ts ~L10091, fire-and-forget send): resolve
  // the sender window and run the percent through the persist+notify
  // funnel. Non-numeric input coerces via Number() exactly like the
  // official and lands on the ship default.
  ipcMain.on('zoom:set-percent', (event, percent: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);

    if (!window || window.isDestroyed()) {
      return;
    }

    setAndPersistZoomLevel(window, percentToZoomLevel(Number(percent)));
  });
}
