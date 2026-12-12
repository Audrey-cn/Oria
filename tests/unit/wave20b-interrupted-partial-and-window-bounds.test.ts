import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  BrowserWindow: class {},
  screen: { getAllDisplays: () => [] },
}));

import {
  resolveRestoredBounds,
  writeWindowStateAtomic,
} from '../../electron/modules/window-state/service';

describe('Wave 20B: Safe Multi-Display Window Bounds & Atomic Persistence', () => {
  const primary = { x: 0, y: 25, width: 1440, height: 875 };
  const external = { x: 1440, y: 0, width: 2560, height: 1440 };

  it('clamps partially off-screen bounds inside the display with largest overlap', () => {
    const resolved = resolveRestoredBounds({ x: 1300, y: 50, width: 1200, height: 800 }, [
      primary,
      external,
    ]);
    // 1060px overlaps external vs 140px overlaps primary -> picks external display
    expect(resolved.x).toBe(1440);
    expect(resolved.y).toBe(50);
    expect(resolved.width).toBe(1200);
    expect(resolved.height).toBe(800);
  });

  it('centers safely on primary display when saved monitor is disconnected', () => {
    const resolved = resolveRestoredBounds({ x: 3200, y: 100, width: 1000, height: 700 }, [
      primary,
    ]);
    expect(resolved.x).toBe(220);
    expect(resolved.y).toBe(113);
    expect(resolved.width).toBe(1000);
    expect(resolved.height).toBe(700);
  });

  it('writes window-state.json atomically without leaving leftover tmp files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oria-winstate-'));
    const target = path.join(dir, 'window-state.json');
    writeWindowStateAtomic(target, { x: 100, y: 80, width: 1200, height: 760, isMaximized: false });

    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    expect(parsed).toEqual({ x: 100, y: 80, width: 1200, height: 760, isMaximized: false });
    expect(fs.readdirSync(dir)).toEqual(['window-state.json']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
