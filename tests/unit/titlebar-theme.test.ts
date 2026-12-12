import { afterEach, describe, expect, it, vi } from 'vitest';

import { hslTripletToHex, syncTitleBarTheme } from '../../src/shared/lib/titlebarTheme';

const setTitleBarTheme = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
  setTitleBarTheme.mockReset();
});

describe('hslTripletToHex', () => {
  it('converts hsl triplets to six-digit hex', () => {
    expect(hslTripletToHex('0 0% 0%')).toBe('#000000');
    expect(hslTripletToHex('0 0% 100%')).toBe('#ffffff');
    expect(hslTripletToHex('0 100% 50%')).toBe('#ff0000');
    expect(hslTripletToHex('120 100% 50%')).toBe('#00ff00');
    expect(hslTripletToHex('240 100% 50%')).toBe('#0000ff');
  });

  it('accepts alpha and comma-separated forms and rejects garbage', () => {
    expect(hslTripletToHex('216 8.8% 11.2% / 1')).toMatch(/^#[0-9a-f]{6}$/);
    expect(hslTripletToHex('0, 0%, 100%')).toBe('#ffffff');
    expect(hslTripletToHex('nope')).toBeNull();
    expect(hslTripletToHex('0 0%')).toBeNull();
  });
});

describe('syncTitleBarTheme', () => {
  it('reports parsed app colors to the bridge and falls back on missing vars', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      electronAPI: { setTitleBarTheme },
    });
    vi.stubGlobal('document', { documentElement: {} });
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: (name: string) =>
        name === '--app-bg' ? '0 0% 100%' : '216 8.8% 11.2% / 1',
    }));

    syncTitleBarTheme('light');
    expect(setTitleBarTheme).toHaveBeenCalledWith({ background: '#ffffff', foreground: '#1a1c1f' });
  });

  it('fails closed to official fallback colors and does nothing without a bridge', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true }),
      electronAPI: { setTitleBarTheme },
    });
    vi.stubGlobal('document', { documentElement: {} });
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: () => '',
    }));

    syncTitleBarTheme('dark');
    expect(setTitleBarTheme).toHaveBeenCalledWith({ background: '#111111', foreground: '#f7f7f7' });

    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    syncTitleBarTheme('light');
    expect(setTitleBarTheme).toHaveBeenCalledTimes(1);
  });
});
