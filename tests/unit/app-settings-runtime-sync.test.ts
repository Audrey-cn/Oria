import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
const POLICY_VERSION = 'newcc-permission-v1';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function acknowledgement(
  runMode: 'strict' | 'standard' | 'free' | 'full-auto',
  policyVersion = POLICY_VERSION
) {
  return { runMode, policyVersion };
}

describe('app settings runtime synchronization', () => {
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
        style: {
          setProperty: vi.fn(),
          removeProperty: vi.fn(),
        },
      },
    });
  });

  it('keeps Full Auto unavailable until the dedicated preference is persisted', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.allowFullAutoMode).toBe(false);
    useAppStore.getState().updateSettings({ allowFullAutoMode: true });
    expect(useAppStore.getState().settings.allowFullAutoMode).toBe(true);
    expect(JSON.parse(storage.get('new-cc-settings') ?? '{}').allowFullAutoMode).toBe(true);
  });

  it('restores the explicit Full Auto preference without enabling it for older settings', async () => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({ runMode: 'standard', allowFullAutoMode: true })
    );
    const { useAppStore } = await import('../../src/stores/useAppStore');
    expect(useAppStore.getState().settings.allowFullAutoMode).toBe(true);
  });

  it('defaults an older complete settings payload to Full Auto disabled at the schema boundary', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');
    const { AppSettingsSchema } = await import('../../src/shared/settings-schema');
    const legacy = { ...useAppStore.getState().settings } as Record<string, unknown>;
    delete legacy.allowFullAutoMode;
    const parsed = AppSettingsSchema.safeParse(legacy);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.allowFullAutoMode).toBe(false);
  });

  it('applies persisted notification preferences before Settings is opened', async () => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({ language: 'en', inAppNotifications: false, systemNotifications: false })
    );

    const { notificationService } = await import('../../src/entities/notification/service');
    expect(notificationService.getInAppNotificationsEnabled()).toBe(true);

    await import('../../src/stores/useAppStore');

    expect(notificationService.getInAppNotificationsEnabled()).toBe(false);
    expect(notificationService.getSystemNotificationsEnabled()).toBe(false);
  });

  it('keeps a valid canonical run mode even when legacy fields contradict it', async () => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({
        runMode: 'standard',
        permissionMode: 'dangerous',
        guardianMode: 'off',
        shellConfirmation: false,
        fileWriteConfirmation: false,
        autoApproveReadOnly: true,
      })
    );

    const { useAppStore } = await import('../../src/stores/useAppStore');

    expect(useAppStore.getState().settings.runMode).toBe('standard');
  });

  it.each([
    [
      'strict',
      {
        permissionMode: 'safe',
        guardianMode: 'strict',
        shellConfirmation: true,
        fileWriteConfirmation: true,
        autoApproveReadOnly: false,
        workspaceMode: 'strict',
      },
    ],
    [
      'standard',
      {
        permissionMode: 'cautious',
        guardianMode: 'standard',
        shellConfirmation: true,
        fileWriteConfirmation: true,
        autoApproveReadOnly: true,
        workspaceMode: 'guided',
      },
    ],
    [
      'free',
      {
        permissionMode: 'dangerous',
        guardianMode: 'off',
        shellConfirmation: false,
        fileWriteConfirmation: false,
        autoApproveReadOnly: true,
        workspaceMode: 'autonomous-sandbox',
      },
    ],
  ] as const)('migrates the complete exact %s legacy profile once', async (expected, legacy) => {
    storage.set('new-cc-settings', JSON.stringify(legacy));

    const { useAppStore } = await import('../../src/stores/useAppStore');

    expect(useAppStore.getState().settings.runMode).toBe(expected);
    expect(useAppStore.getState().settings).not.toHaveProperty('permissionMode');
    expect(useAppStore.getState().settings).not.toHaveProperty('guardianMode');
    expect(useAppStore.getState().settings).not.toHaveProperty('workspaceMode');
  });

  it.each([
    [
      'strict',
      {
        permissionMode: 'safe',
        guardianMode: 'strict',
        shellConfirmation: true,
        fileWriteConfirmation: true,
        autoApproveReadOnly: false,
        workspaceMode: 'strict',
      },
    ],
    [
      'standard',
      {
        permissionMode: 'cautious',
        guardianMode: 'standard',
        shellConfirmation: true,
        fileWriteConfirmation: true,
        autoApproveReadOnly: true,
        workspaceMode: 'guided',
      },
    ],
    [
      'free',
      {
        permissionMode: 'dangerous',
        guardianMode: 'off',
        shellConfirmation: false,
        fileWriteConfirmation: false,
        autoApproveReadOnly: true,
        workspaceMode: 'autonomous-sandbox',
      },
    ],
  ] as const)(
    'fails closed when an invalid canonical mode overlays the exact %s legacy profile',
    async (_legacyMode, legacy) => {
      storage.set('new-cc-settings', JSON.stringify({ ...legacy, runMode: 'dangerous' }));

      const { useAppStore } = await import('../../src/stores/useAppStore');

      expect(useAppStore.getState().settings.runMode).toBe('strict');
    }
  );

  it.each([
    { permissionMode: 'dangerous' },
    {
      permissionMode: 'dangerous',
      guardianMode: 'off',
      shellConfirmation: false,
      fileWriteConfirmation: true,
      autoApproveReadOnly: true,
    },
    {
      permissionMode: 'dangerous',
      guardianMode: 'off',
      shellConfirmation: false,
      fileWriteConfirmation: false,
      autoApproveReadOnly: true,
      workspaceMode: 'strict',
    },
  ])('fails closed to Strict for partial or contradictory legacy policy %#', async (legacy) => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({
        ...legacy,
        workerDangerousToolPolicy: 'allowlist',
        workerDangerousToolAllowlist: ['shell.run'],
      })
    );

    const { useAppStore } = await import('../../src/stores/useAppStore');

    expect(useAppStore.getState().settings.runMode).toBe('strict');
    expect(useAppStore.getState().settings).not.toHaveProperty('workerDangerousToolPolicy');
    expect(useAppStore.getState().settings).not.toHaveProperty('workerDangerousToolAllowlist');
  });

  it('writes only canonical settings after migrating a legacy profile', async () => {
    storage.set(
      'new-cc-settings',
      JSON.stringify({
        permissionMode: 'cautious',
        guardianMode: 'standard',
        shellConfirmation: true,
        fileWriteConfirmation: true,
        autoApproveReadOnly: true,
        workerDangerousToolPolicy: 'allowlist',
        workerDangerousToolAllowlist: ['shell.run'],
      })
    );

    const { useAppStore } = await import('../../src/stores/useAppStore');
    useAppStore.getState().updateSettings({ userName: 'Canonical User' });

    const persisted = JSON.parse(storage.get('new-cc-settings') ?? '{}') as Record<string, unknown>;
    expect(persisted).toMatchObject({ runMode: 'standard', userName: 'Canonical User' });
    for (const deprecated of [
      'permissionMode',
      'guardianMode',
      'workspaceMode',
      'shellConfirmation',
      'fileWriteConfirmation',
      'autoApproveReadOnly',
      'workerDangerousToolPolicy',
      'workerDangerousToolAllowlist',
    ]) {
      expect(persisted).not.toHaveProperty(deprecated);
    }
  });

  it('commits a mode only after one exact versioned main-process acknowledgement', async () => {
    const pending = deferred<ReturnType<typeof acknowledgement>>();
    const setRunMode = vi.fn(() => pending.promise);
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    const change = useAppStore.getState().setRunMode('free');

    expect(useAppStore.getState().settings.runMode).toBe('standard');
    await vi.waitFor(() => expect(setRunMode).toHaveBeenCalledWith('free'));
    pending.resolve(acknowledgement('free'));

    await expect(change).resolves.toEqual({ ok: true });
    expect(useAppStore.getState().settings.runMode).toBe('free');
    expect(useAppStore.getState().runModeError).toBeNull();
  });

  it('preserves Full Auto when projecting its native dont-ask session readback', async () => {
    const { projectRunModeToPermissionMode, projectPermissionModeToRunMode } =
      await import('../../src/modules/oria-shell/model/oriaCoreWorkspaceMode');
    expect(projectRunModeToPermissionMode('full-auto')).toBe('dont_ask');
    expect(projectPermissionModeToRunMode('dont_ask', 'full-auto')).toBe('full-auto');
    expect(projectPermissionModeToRunMode('dont_ask', 'free')).toBe('free');
    expect(projectPermissionModeToRunMode('default', 'full-auto')).toBe('strict');
  });

  it('persists Full Auto distinctly and keeps legacy free settings at Trusted', async () => {
    const setRunMode = vi.fn(async () => acknowledgement('full-auto'));
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });
    const { useAppStore, migrateStoredRunMode } = await import('../../src/stores/useAppStore');
    expect(migrateStoredRunMode({ runMode: 'free' })).toBe('free');
    expect(migrateStoredRunMode({ runMode: 'full-auto' })).toBe('full-auto');
    await expect(useAppStore.getState().setRunMode('full-auto')).resolves.toEqual({ ok: true });
    expect(useAppStore.getState().settings.runMode).toBe('full-auto');
    expect(storage.get('new-cc-settings')).toContain('full-auto');
  });

  it.each([
    ['mode mismatch', acknowledgement('strict')],
    ['policy version mismatch', acknowledgement('free', 'stale-policy')],
    ['structured rejection', { ok: false, error: 'Workspace mode rejected.' }],
  ])('retains the previous mode and surfaces %s', async (_case, response) => {
    const setRunMode = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    const result = await useAppStore.getState().setRunMode('free');

    expect(result).toMatchObject({ ok: false });
    expect(useAppStore.getState().settings.runMode).toBe('standard');
    expect(useAppStore.getState().runModeError).toMatch(/run mode|workspace/i);
    expect(setRunMode).toHaveBeenCalledTimes(1);
  });

  it('retains the previous mode when the main-process call throws', async () => {
    const setRunMode = vi.fn().mockRejectedValue(new Error('IPC unavailable'));
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');

    await expect(useAppStore.getState().setRunMode('free')).resolves.toMatchObject({ ok: false });
    expect(useAppStore.getState().settings.runMode).toBe('standard');
    expect(useAppStore.getState().runModeError).toBe('IPC unavailable');
  });

  it('fails a direct mode change when the canonical preload method is missing', async () => {
    const { useAppStore } = await import('../../src/stores/useAppStore');

    await expect(useAppStore.getState().setRunMode('free')).resolves.toMatchObject({ ok: false });
    expect(useAppStore.getState().settings.runMode).toBe('standard');
    expect(useAppStore.getState().runModeError).toMatch(/unavailable/i);
  });

  it('does not let generic settings updates bypass the canonical Run Mode setter', async () => {
    const setRunMode = vi.fn();
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    const updateSettings = useAppStore.getState().updateSettings as (
      updates: Record<string, unknown>
    ) => void;
    updateSettings({ runMode: 'free', userName: 'Still updated' });

    expect(useAppStore.getState().settings).toMatchObject({
      runMode: 'standard',
      userName: 'Still updated',
    });
    expect(setRunMode).not.toHaveBeenCalled();
  });

  it('serializes concurrent transitions and preserves unrelated current settings', async () => {
    const first = deferred<ReturnType<typeof acknowledgement>>();
    const setRunMode = vi.fn((mode: 'strict' | 'standard' | 'free') =>
      mode === 'free' ? first.promise : Promise.resolve(acknowledgement(mode))
    );
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    const freeChange = useAppStore.getState().setRunMode('free');
    useAppStore.getState().updateSettings({ userName: 'Updated during transition' });
    const strictChange = useAppStore.getState().setRunMode('strict');

    await vi.waitFor(() => expect(setRunMode).toHaveBeenCalledTimes(1));
    first.resolve(acknowledgement('free'));

    await expect(freeChange).resolves.toEqual({ ok: true });
    await expect(strictChange).resolves.toEqual({ ok: true });
    expect(setRunMode.mock.calls.map(([mode]) => mode)).toEqual(['free', 'strict']);
    expect(useAppStore.getState().settings).toMatchObject({
      runMode: 'strict',
      userName: 'Updated during transition',
    });
  });

  it('hydrates the canonical mode through the same setter without depending on model settings', async () => {
    storage.set('new-cc-settings', JSON.stringify({ runMode: 'free', language: 'en' }));
    const setRunMode = vi.fn().mockResolvedValue(acknowledgement('free'));
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    await useAppStore.getState().hydrateSettings();

    expect(setRunMode).toHaveBeenCalledWith('free');
    expect(useAppStore.getState().settings.runMode).toBe('free');
  });

  it('hydrates desktop model settings without touching the legacy run-mode controller', async () => {
    const setRunMode = vi.fn();
    const modelGet = vi.fn().mockResolvedValue({ modelName: 'mimo-v2.5' });
    vi.stubGlobal('window', {
      electronAPI: { tool: { setRunMode }, modelSettings: { get: modelGet } },
    });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    await useAppStore.getState().hydrateSettings({ syncRunMode: false });

    expect(modelGet).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().settings.modelName).toBe('mimo-v2.5');
    expect(setRunMode).not.toHaveBeenCalled();
  });

  it('surfaces hydration acknowledgement failure without changing the saved mode', async () => {
    storage.set('new-cc-settings', JSON.stringify({ runMode: 'free', language: 'en' }));
    const setRunMode = vi.fn().mockResolvedValue(acknowledgement('free', 'old-policy'));
    vi.stubGlobal('window', { electronAPI: { tool: { setRunMode } } });

    const { useAppStore } = await import('../../src/stores/useAppStore');
    await useAppStore.getState().hydrateSettings();

    expect(useAppStore.getState().settings.runMode).toBe('free');
    expect(useAppStore.getState().runModeError).toMatch(/acknowledgement/i);
  });

  it('surfaces a missing canonical preload method during hydration and retains the saved mode', async () => {
    storage.set('new-cc-settings', JSON.stringify({ runMode: 'free', language: 'en' }));

    const { useAppStore } = await import('../../src/stores/useAppStore');
    await useAppStore.getState().hydrateSettings();

    expect(useAppStore.getState().settings.runMode).toBe('free');
    expect(useAppStore.getState().runModeError).toMatch(/unavailable/i);
  });
});
