import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampPanelSize,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  readSidebarWidth,
  SIDEBAR_CLOSE_THRESHOLD,
  SIDEBAR_WIDTH_STORAGE_KEY,
  writeSidebarWidth,
} from '../../src/modules/chat-shell/components/ChatShell.utils';

afterEach(() => vi.unstubAllGlobals());

describe('sidebar width px scheme (Obsidian default 276 / clamp 240..520 / sidebar-width)', () => {
  it('adopts Codex geometry constants', () => {
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(276);
    expect(MIN_SIDEBAR_WIDTH).toBe(240);
    expect(MAX_SIDEBAR_WIDTH).toBe(520);
    expect(SIDEBAR_CLOSE_THRESHOLD).toBe(216);
    expect(SIDEBAR_WIDTH_STORAGE_KEY).toBe('sidebar-width');
  });

  it('reads a persisted px width', () => {
    vi.stubGlobal('window', {
      localStorage: { getItem: vi.fn().mockReturnValue('300') },
    });
    expect(readSidebarWidth()).toBe(300);
  });

  it('returns null when the key is missing or malformed', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: vi
          .fn()
          .mockImplementation((key: string) =>
            key === SIDEBAR_WIDTH_STORAGE_KEY ? null : 'unrelated'
          ),
      },
    });
    expect(readSidebarWidth()).toBeNull();

    vi.stubGlobal('window', {
      localStorage: { getItem: vi.fn().mockReturnValue('not-a-number') },
    });
    expect(readSidebarWidth()).toBeNull();
  });

  it('persists the rounded px width', () => {
    const setItem = vi.fn();
    vi.stubGlobal('window', { localStorage: { setItem } });
    writeSidebarWidth(275.6);
    expect(setItem).toHaveBeenCalledWith(SIDEBAR_WIDTH_STORAGE_KEY, '276');
  });

  it('ignores persistence failures', () => {
    vi.stubGlobal('window', {
      localStorage: {
        setItem: vi.fn().mockImplementation(() => {
          throw new Error('quota');
        }),
      },
    });
    expect(() => writeSidebarWidth(275)).not.toThrow();
  });

  it('clamps legacy ratio migration into the Codex band', () => {
    // v3 ratio 0.3 × shell 1280 → 384，落在 240..520
    expect(clampPanelSize(Math.round(0.3 * 1280), MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)).toBe(384);
    // 默认比 0.21 × 1280 ≈ 269 → 低于 275 默认 → 迁移时仍被夹到 240..520 内
    expect(clampPanelSize(Math.round(0.21 * 1280), MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)).toBe(269);
    // 超界两端
    expect(clampPanelSize(999, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)).toBe(520);
    expect(clampPanelSize(50, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)).toBe(240);
  });
});
