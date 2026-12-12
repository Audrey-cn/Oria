import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
let setAttribute: ReturnType<typeof vi.fn>;

describe('accentColor persistence and accent preset sync', () => {
  beforeEach(() => {
    vi.resetModules();
    storage.clear();
    setAttribute = vi.fn();
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => storage.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
      removeItem: vi.fn((key: string) => storage.delete(key)),
      clear: vi.fn(() => storage.clear()),
    });
    vi.stubGlobal('window', { electronAPI: undefined });
    vi.stubGlobal('document', {
      compatMode: 'CSS1Compat',
      documentElement: {
        setAttribute,
        style: {
          setProperty: vi.fn(),
          removeProperty: vi.fn(),
        },
      },
    });
  });

  it('defaults to Graphite on rehydrate', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.accentColor).toBe('monochrome');
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'graphite');
    expect(setAttribute).toHaveBeenCalledWith('data-brand-theme', 'obsidian');
  });

  it('syncs and persists a legacy Violet write', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    useAppStore.getState().updateSettings({ accentColor: 'violet' });
    expect(useAppStore.getState().settings.accentColor).toBe('violet');
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'violet');
    expect(JSON.parse(storage.get('new-cc-settings') ?? '{}').accentColor).toBe('violet');
  });

  it('restores a persisted accent on startup', async () => {
    storage.set('new-cc-settings', JSON.stringify({ runMode: 'standard', accentColor: 'amber' }));
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.accentColor).toBe('amber');
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'amber');
  });

  it('keeps legacy settings without accentColor backward-compatible', async () => {
    storage.set('new-cc-settings', JSON.stringify({ runMode: 'standard', userName: 'Legacy' }));
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.accentColor).toBe('monochrome');
    expect(useAppStore.getState().settings.userName).toBe('Legacy');
    expect(useAppStore.getState().settings.brandTheme).toBe('obsidian');
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'graphite');
  });

  it.each([
    ['atelier', 'atelier'],
    ['invalid-palette', 'obsidian'],
  ])('hydrates brand theme %s without discarding other settings', async (brandTheme, expected) => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({ runMode: 'standard', userName: 'Keep me', theme: 'dark', brandTheme })
    );
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings).toMatchObject({
      userName: 'Keep me',
      brandTheme: expected,
    });
    expect(setAttribute).toHaveBeenCalledWith('data-brand-theme', expected);
    setAttribute.mockClear();
    useAppStore.getState().setTheme('light');
    expect(setAttribute).toHaveBeenCalledWith('data-brand-theme', expected);
    expect(useAppStore.getState().settings.brandTheme).toBe(expected);
  });

  it('normalizes an unknown stored accent to monochrome without failing the whole read', async () => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({ runMode: 'standard', userName: 'Keep me', accentColor: 'chartreuse' })
    );
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.accentColor).toBe('monochrome');
    expect(useAppStore.getState().settings.userName).toBe('Keep me');
  });

  it('persists and rehydrates both appearance selectors alongside legacy preferences', async () => {
    storage.set('new-cc-settings', JSON.stringify({ runMode: 'standard', accentColor: 'violet' }));
    const { useAppStore } = await import('../../src/stores/useAppStore');
    useAppStore.getState().updateSettings({ appearanceAccentPreset: 'teal', textContrast: 'soft' });
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'teal');
    expect(setAttribute).toHaveBeenCalledWith('data-text-contrast', 'soft');

    vi.resetModules();
    setAttribute.mockClear();
    const { useAppStore: rehydrated } = await import('../../src/stores/useAppStore');
    expect(rehydrated.getState().settings).toMatchObject({
      accentColor: 'violet',
      appearanceAccentPreset: 'teal',
      textContrast: 'soft',
    });
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'teal');
    expect(setAttribute).toHaveBeenCalledWith('data-text-contrast', 'soft');
    rehydrated.getState().updateSettings({ accentColor: 'blue' });
    expect(setAttribute).toHaveBeenCalledWith('data-accent-preset', 'ocean');
  });
});
