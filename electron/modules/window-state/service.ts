import { app, BrowserWindow, screen } from 'electron';
import fs from 'fs';
import path from 'path';

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized?: boolean;
}

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

const STATE_FILE = 'window-state.json';
const MIN_WIDTH = 800;
const MIN_HEIGHT = 600;
const SAVE_DEBOUNCE_MS = 250;

function getStateFilePath(): string {
  return path.join(app.getPath('userData'), STATE_FILE);
}

function loadState(): WindowBounds | null {
  try {
    const filePath = getStateFilePath();
    if (!fs.existsSync(filePath)) return null;
    const data = fs.readFileSync(filePath, 'utf-8');
    const state = JSON.parse(data) as WindowBounds;
    if (
      typeof state.width === 'number' &&
      Number.isFinite(state.width) &&
      state.width > 0 &&
      typeof state.height === 'number' &&
      Number.isFinite(state.height) &&
      state.height > 0
    ) {
      return state;
    }
  } catch {
    return null;
  }
  return null;
}

/** Atomically writes window state via temp file + rename to prevent corruption on hard crash. */
export function writeWindowStateAtomic(filePath: string, state: WindowBounds): void {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

function saveState(state: WindowBounds): void {
  writeWindowStateAtomic(getStateFilePath(), state);
}

function overlapArea(a: DisplayWorkArea, b: DisplayWorkArea): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

/**
 * Resolves saved window bounds against current multi-display work areas:
 * picks the display with the largest visible overlap (or primary fallback)
 * and clamps width/height/position so the window never restores off-screen.
 */
export function resolveRestoredBounds(
  saved: WindowBounds,
  displays: readonly DisplayWorkArea[],
  minSize: { width: number; height: number } = { width: MIN_WIDTH, height: MIN_HEIGHT }
): Partial<Electron.Rectangle> {
  const requestedWidth = Math.max(Math.round(saved.width), minSize.width);
  const requestedHeight = Math.max(Math.round(saved.height), minSize.height);

  if (!displays.length) {
    return { width: requestedWidth, height: requestedHeight };
  }

  let target = displays[0];
  if (typeof saved.x === 'number' && typeof saved.y === 'number') {
    const savedRect: DisplayWorkArea = {
      x: Math.round(saved.x),
      y: Math.round(saved.y),
      width: requestedWidth,
      height: requestedHeight,
    };
    let bestOverlap = 0;
    for (const area of displays) {
      const overlap = overlapArea(savedRect, area);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        target = area;
      }
    }
    if (bestOverlap === 0) {
      // Window was on a disconnected monitor — center safely on primary workArea.
      const clampedW = Math.min(requestedWidth, target.width);
      const clampedH = Math.min(requestedHeight, target.height);
      return {
        x: Math.round(target.x + (target.width - clampedW) / 2),
        y: Math.round(target.y + (target.height - clampedH) / 2),
        width: clampedW,
        height: clampedH,
      };
    }
    const clampedW = Math.min(requestedWidth, target.width);
    const clampedH = Math.min(requestedHeight, target.height);
    const clampedX = Math.max(target.x, Math.min(savedRect.x, target.x + target.width - clampedW));
    const clampedY = Math.max(target.y, Math.min(savedRect.y, target.y + target.height - clampedH));
    return { x: clampedX, y: clampedY, width: clampedW, height: clampedH };
  }

  return {
    width: Math.min(requestedWidth, target.width),
    height: Math.min(requestedHeight, target.height),
  };
}

export function applyWindowState(window: BrowserWindow): void {
  const state = loadState();
  if (!state) return;

  const displays = screen.getAllDisplays().map((display) => display.workArea);
  const bounds = resolveRestoredBounds(state, displays);
  window.setBounds(bounds);

  if (state.isMaximized) {
    window.maximize();
  }
}

export function trackWindowState(window: BrowserWindow): void {
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const flushSave = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (window.isDestroyed()) return;
    const isMaximized = window.isMaximized();
    // Preserve normal (unmaximized) bounds when maximized so unmaximize restores cleanly.
    const bounds =
      isMaximized && typeof window.getNormalBounds === 'function'
        ? window.getNormalBounds()
        : window.getBounds();
    saveState({
      ...bounds,
      isMaximized,
    });
  };

  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
  };

  window.on('resize', scheduleSave);
  window.on('move', scheduleSave);
  window.on('maximize', flushSave);
  window.on('unmaximize', flushSave);
  window.on('close', flushSave);
}

export function getWindowState(): WindowBounds | null {
  return loadState();
}
