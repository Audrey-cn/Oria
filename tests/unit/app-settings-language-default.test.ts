import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * R8B-GUI-02: an explicit language choice must never be overwritten by a
 * default/migration/init step. The retired one-shot
 * `new-cc-language-default-migrated-v1` en→zh migration used to clobber an
 * explicit English choice exactly once (the first restart); stored languages
 * now always win and only a truly first-run install follows the browser locale.
 */

const storage = new Map<string, string>();
const MIGRATION_FLAG = 'new-cc-language-default-migrated-v1';

function seedSettings(settings: Record<string, unknown>) {
  storage.set('new-cc-settings', JSON.stringify(settings));
}

function stubEnvironment(browserLanguages: string[]) {
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    removeItem: vi.fn((key: string) => storage.delete(key)),
    clear: vi.fn(() => storage.clear()),
  });
  vi.stubGlobal('navigator', {
    languages: browserLanguages,
    language: browserLanguages[0],
  });
  vi.stubGlobal('window', { electronAPI: undefined });
  vi.stubGlobal('document', {
    compatMode: 'CSS1Compat',
    documentElement: {
      setAttribute: vi.fn(),
      style: {
        setProperty: vi.fn(),
        removeProperty: vi.fn(),
      },
    },
  });
}

async function loadStore() {
  const { useAppStore } = await import('../../src/stores/useAppStore');
  return useAppStore;
}

describe('app settings language hydration (R8B-GUI-02)', () => {
  beforeEach(() => {
    vi.resetModules();
    storage.clear();
  });

  it('keeps an explicit English choice when the browser locale is zh and no migration flag exists', async () => {
    stubEnvironment(['zh-CN']);
    // The user just picked English and the app restarted: language:'en' is
    // stored, the one-shot migration flag has never been written.
    seedSettings({ language: 'en', runMode: 'standard' });
    expect(storage.has(MIGRATION_FLAG)).toBe(false);

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('en');
  });

  it('keeps an explicit Chinese choice', async () => {
    stubEnvironment(['en-US']);
    seedSettings({ language: 'zh', runMode: 'standard' });

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('zh');
  });

  it('first-run install with no saved settings follows the browser locale', async () => {
    stubEnvironment(['zh-CN']);

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('zh');
  });

  it('first-run install with no saved settings follows an English browser locale too', async () => {
    stubEnvironment(['en-US']);

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('en');
  });

  it('a second hydration after an explicit English save still stays English', async () => {
    stubEnvironment(['zh-CN']);
    seedSettings({ language: 'en', runMode: 'standard' });

    const first = await loadStore();
    expect(first.getState().settings.language).toBe('en');

    // Simulate the first restart after the user saved English again.
    first.getState().updateSettings({ language: 'en' });
    vi.resetModules();

    const second = await loadStore();
    expect(second.getState().settings.language).toBe('en');
  });

  it('legacy fixtures that pre-set the migration flag keep working', async () => {
    stubEnvironment(['zh-CN']);
    seedSettings({ language: 'en', runMode: 'standard' });
    storage.set(MIGRATION_FLAG, '1');

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.language).toBe('en');
  });

  it('an explicit save survives hydration and is persisted verbatim', async () => {
    stubEnvironment(['zh-CN']);
    seedSettings({ runMode: 'standard' });

    const first = await loadStore();
    expect(first.getState().settings.language).toBe('zh');
    first.getState().updateSettings({ language: 'en' });
    expect(JSON.parse(storage.get('new-cc-settings')!).language).toBe('en');

    vi.resetModules();
    const second = await loadStore();
    expect(second.getState().settings.language).toBe('en');
  });

  it('corrupt settings fall back to strict mode but keep a valid stored language', async () => {
    stubEnvironment(['zh-CN']);
    // Valid read schema, invalid canonical schema → strict fallback must not
    // clobber the explicit English choice with the zh browser locale.
    seedSettings({ language: 'en', runMode: 'strict', temperature: 'hot' });

    const useAppStore = await loadStore();

    expect(useAppStore.getState().settings.runMode).toBe('strict');
    expect(useAppStore.getState().settings.language).toBe('en');
  });
});
