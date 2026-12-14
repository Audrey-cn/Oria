import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();

beforeEach(() => {
  vi.resetModules();
  storage.clear();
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
      setAttribute: vi.fn(),
      style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    },
  });
});

describe('localStorage key migration', () => {
  it('migrates legacy settings into oria-settings on load', async () => {
    storage.set('new-cc-settings', JSON.stringify({ language: 'en', accentColor: 'violet' }));
    const { useAppStore, SETTINGS_STORAGE_KEY, LEGACY_SETTINGS_STORAGE_KEY } =
      await import('../../src/stores/useAppStore');

    expect(useAppStore.getState().settings.language).toBe('en');
    expect(useAppStore.getState().settings.accentColor).toBe('violet');
    expect(storage.get(SETTINGS_STORAGE_KEY)).toContain('violet');
    expect(storage.has(LEGACY_SETTINGS_STORAGE_KEY)).toBe(false);
  });

  it('keeps oria-settings authoritative and drops legacy keys on save', async () => {
    storage.set('oria-settings', JSON.stringify({ userName: 'Canonical' }));
    storage.set('new-cc-settings', JSON.stringify({ userName: 'Legacy' }));
    const { useAppStore, SETTINGS_STORAGE_KEY, LEGACY_SETTINGS_STORAGE_KEY } =
      await import('../../src/stores/useAppStore');

    expect(useAppStore.getState().settings.userName).toBe('Canonical');
    useAppStore.getState().updateSettings({ userName: 'Saved' });
    expect(JSON.parse(storage.get(SETTINGS_STORAGE_KEY)!).userName).toBe('Saved');
    expect(storage.has(LEGACY_SETTINGS_STORAGE_KEY)).toBe(false);
  });

  it('migrates legacy keybindings into oria-keybindings on read', async () => {
    const overrides = { 'chat.focus': { key: 'k', meta: true } };
    storage.set('new-cc-keybindings', JSON.stringify({ state: { overrides }, version: 1 }));
    const { useKeybindingStore, KEYBINDINGS_STORAGE_KEY, LEGACY_KEYBINDINGS_STORAGE_KEY } =
      await import('../../src/stores/useKeybindingStore');

    expect(useKeybindingStore.getState().overrides).toEqual(overrides);
    expect(storage.has(KEYBINDINGS_STORAGE_KEY)).toBe(true);
    expect(storage.has(LEGACY_KEYBINDINGS_STORAGE_KEY)).toBe(false);
  });

  it('migrates legacy provider ids/config/health keys into oria keys', async () => {
    storage.set('new-cc-provider-ids', JSON.stringify(['deepseek', 'openai']));
    storage.set('new-cc-provider-deepseek', JSON.stringify({ models: [{ id: 'deepseek-v4' }] }));
    storage.set(
      'new-cc-provider-health-deepseek',
      JSON.stringify({ status: 'healthy', checkedAt: 1 })
    );
    const helper = await import('../../src/shared/lib/providerStorageKeys');

    expect(helper.readStoredProviderIds()).toEqual(['deepseek', 'openai']);
    expect(storage.get('oria-provider-ids')).toBe(JSON.stringify(['deepseek', 'openai']));
    expect(storage.has('new-cc-provider-ids')).toBe(false);

    expect(helper.readStoredProviderConfig('deepseek')).toEqual({
      models: [{ id: 'deepseek-v4' }],
    });
    expect(storage.has('new-cc-provider-deepseek')).toBe(false);

    expect(
      helper.readMigratedValue(
        helper.providerHealthStorageKey('deepseek'),
        helper.legacyProviderHealthStorageKey('deepseek')
      )
    ).toBe(JSON.stringify({ status: 'healthy', checkedAt: 1 }));
    expect(storage.has('new-cc-provider-health-deepseek')).toBe(false);
  });

  it('writes canonical provider keys and clears legacy keys on write/delete', async () => {
    storage.set('new-cc-provider-ids', JSON.stringify(['legacy']));
    storage.set('new-cc-provider-openai', JSON.stringify({ models: [] }));
    const helper = await import('../../src/shared/lib/providerStorageKeys');

    helper.writeStoredProviderIds(['openai']);
    helper.writeStoredProviderConfig('openai', { models: [{ id: 'gpt' }] });
    expect(storage.get('oria-provider-ids')).toBe(JSON.stringify(['openai']));
    expect(storage.get('oria-provider-openai')).toBe(JSON.stringify({ models: [{ id: 'gpt' }] }));
    expect(storage.has('new-cc-provider-ids')).toBe(false);
    expect(storage.has('new-cc-provider-openai')).toBe(false);

    helper.removeStoredProviderConfig('openai');
    expect(storage.has('oria-provider-openai')).toBe(false);
    expect(helper.providerHealthStorageKey('x')).toBe('oria-provider-health-x');
  });
});
