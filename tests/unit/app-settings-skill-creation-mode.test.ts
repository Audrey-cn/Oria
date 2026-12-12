import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();

describe('skill creation mode persistence', () => {
  beforeEach(() => {
    vi.resetModules();
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubGlobal('window', { electronAPI: undefined });
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])(
    'keeps native automatic skill creation as the default with existing settings: %s',
    async (existing) => {
      if (existing)
        storage.set(
          'new-cc-settings',
          JSON.stringify({ runMode: 'standard', userName: 'Existing' })
        );
      const { useAppStore } = await import('../../src/stores/useAppStore');
      expect(useAppStore.getState().settings.skillCreationMode).toBe('auto');
      if (existing) expect(useAppStore.getState().settings.userName).toBe('Existing');
    }
  );

  it('persists curated mode and restores it after reloading the store', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    useAppStore.getState().updateSettings({ skillCreationMode: 'curated' });
    expect(JSON.parse(storage.get('new-cc-settings')!).skillCreationMode).toBe('curated');
    vi.resetModules();
    const reloaded = await import('../../src/stores/useAppStore');
    expect(reloaded.useAppStore.getState().settings.skillCreationMode).toBe('curated');
    reloaded.useAppStore.getState().updateSettings({ skillCreationMode: 'auto' });
    expect(JSON.parse(storage.get('new-cc-settings')!).skillCreationMode).toBe('auto');
  });

  it('normalizes unsupported stored modes without discarding unrelated preferences', async () => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({ skillCreationMode: 'unknown', userName: 'Keep' })
    );
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.skillCreationMode).toBe('auto');
    expect(useAppStore.getState().settings.userName).toBe('Keep');
  });

  it.each([false, true])(
    'defaults context hygiene reminders and empty review timestamps with existing settings: %s',
    async (existing) => {
      if (existing)
        storage.set(
          'new-cc-settings',
          JSON.stringify({ runMode: 'standard', userName: 'Existing' })
        );
      const { useAppStore } = await import('../../src/stores/useAppStore');
      expect(useAppStore.getState().settings).toMatchObject({
        contextHygieneReminderEnabled: true,
        contextHygieneSnoozedUntil: null,
        contextHygieneLastReviewedAt: null,
      });
      if (existing) expect(useAppStore.getState().settings.userName).toBe('Existing');
    }
  );

  it('persists context hygiene choices and timestamps across reloads', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    useAppStore.getState().updateSettings({
      contextHygieneReminderEnabled: false,
      contextHygieneSnoozedUntil: 1795900000000,
      contextHygieneLastReviewedAt: 0,
    });
    expect(JSON.parse(storage.get('new-cc-settings')!)).toMatchObject({
      contextHygieneReminderEnabled: false,
      contextHygieneSnoozedUntil: 1795900000000,
      contextHygieneLastReviewedAt: 0,
    });
    vi.resetModules();
    const reloaded = await import('../../src/stores/useAppStore');
    expect(reloaded.useAppStore.getState().settings).toMatchObject({
      contextHygieneReminderEnabled: false,
      contextHygieneSnoozedUntil: 1795900000000,
      contextHygieneLastReviewedAt: 0,
    });
    reloaded.useAppStore.getState().updateSettings({
      contextHygieneReminderEnabled: true,
      contextHygieneSnoozedUntil: null,
      contextHygieneLastReviewedAt: null,
    });
    expect(JSON.parse(storage.get('new-cc-settings')!)).toMatchObject({
      contextHygieneReminderEnabled: true,
      contextHygieneSnoozedUntil: null,
      contextHygieneLastReviewedAt: null,
    });
  });

  it.each([null, 0, 1, 'false', {}, []].map((invalid) => [invalid]))(
    'defaults malformed persisted reminder preference %j without losing other settings',
    async (invalid) => {
      storage.set(
        'new-cc-settings',
        JSON.stringify({
          runMode: 'standard',
          userName: 'Keep',
          contextHygieneReminderEnabled: invalid,
          contextHygieneSnoozedUntil: 1795900000000,
        })
      );
      const { useAppStore } = await import('../../src/stores/useAppStore');
      expect(useAppStore.getState().settings).toMatchObject({
        runMode: 'standard',
        userName: 'Keep',
        contextHygieneReminderEnabled: true,
        contextHygieneSnoozedUntil: 1795900000000,
      });
    }
  );

  it.each(['-1', '1e999', '"1700000000000"', 'false', '{}', '[]'])(
    'clears malformed persisted timestamps %s without losing other settings',
    async (invalidJson) => {
      storage.set(
        'new-cc-settings',
        `{"runMode":"standard","userName":"Keep","contextHygieneReminderEnabled":false,"contextHygieneSnoozedUntil":${invalidJson},"contextHygieneLastReviewedAt":${invalidJson}}`
      );
      const { useAppStore } = await import('../../src/stores/useAppStore');
      expect(useAppStore.getState().settings).toMatchObject({
        runMode: 'standard',
        userName: 'Keep',
        contextHygieneReminderEnabled: false,
        contextHygieneSnoozedUntil: null,
        contextHygieneLastReviewedAt: null,
      });
    }
  );

  it.each([-1, Infinity, -Infinity, NaN])(
    'rejects invalid epoch timestamps %s and safely normalizes updates before persistence',
    async (invalid) => {
      const { useAppStore } = await import('../../src/stores/useAppStore');
      const { AppSettingsSchema } = await import('../../src/shared/settings-schema');
      const invalidSettings = {
        ...useAppStore.getState().settings,
        contextHygieneSnoozedUntil: invalid,
        contextHygieneLastReviewedAt: invalid,
      };
      expect(AppSettingsSchema.safeParse(invalidSettings).success).toBe(false);
      useAppStore.getState().updateSettings({
        contextHygieneSnoozedUntil: invalid,
        contextHygieneLastReviewedAt: invalid,
      });
      expect(useAppStore.getState().settings).toMatchObject({
        contextHygieneSnoozedUntil: null,
        contextHygieneLastReviewedAt: null,
      });
      expect(JSON.parse(storage.get('new-cc-settings')!)).toMatchObject({
        contextHygieneSnoozedUntil: null,
        contextHygieneLastReviewedAt: null,
      });
    }
  );
});
