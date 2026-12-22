import {
  beginConnectorStartup,
  stopConnectorMutations,
} from '../../electron/modules/plugins/connector-startup';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const ipcHarness = vi.hoisted(() => {
  const managedCleanupMessage =
    "CUA Driver integration was removed, but NewCC could not delete its quarantined managed runtime. Remove any folder named cua-driver.remove-* from NewCC's managed runtimes directory before reinstalling.";
  class CuaDriverManagedInstallError extends Error {
    constructor(
      readonly phase: string,
      readonly code: string
    ) {
      super('managed install fixture');
      this.name = 'CuaDriverManagedInstallError';
    }
  }
  class CuaDriverManagedCleanupError extends Error {
    readonly code = 'cua_driver_managed_cleanup_failed';

    constructor() {
      super(managedCleanupMessage);
      this.name = 'CuaDriverManagedCleanupError';
    }
  }
  const service = {
    list: vi.fn(),
    setEnabled: vi.fn(),
    addLocal: vi.fn(),
    installLocalPackage: vi.fn(),
    remove: vi.fn(),
    getPluginDetails: vi.fn(),
    listMarketplace: vi.fn(),
    listMarketplaceSources: vi.fn(),
    addMarketplaceSource: vi.fn(),
    removeMarketplaceSource: vi.fn(),
    refreshMarketplaceSource: vi.fn(),
    installFromMarketplace: vi.fn(),
    updateFromMarketplace: vi.fn(),
    listBuiltin: vi.fn(),
    setBuiltinEnabled: vi.fn(),
    installOrUpdateBuiltin: vi.fn(),
    repairBuiltin: vi.fn(),
    repairBuiltinIntegration: vi.fn(),
    uninstallBuiltin: vi.fn(),
    requestBuiltinPermissions: vi.fn(),
  };

  return {
    CuaDriverManagedCleanupError,
    CuaDriverManagedInstallError,
    handlers: new Map<string, IpcHandler>(),
    managedCleanupMessage,
    service,
  };
});

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      ipcHarness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('../../electron/modules/plugins/service', () => ({
  pluginRegistryService: ipcHarness.service,
}));

vi.mock('../../electron/modules/plugins/builtin-plugins', () => ({
  CuaDriverManagedCleanupError: ipcHarness.CuaDriverManagedCleanupError,
  CuaDriverManagedInstallError: ipcHarness.CuaDriverManagedInstallError,
  CUA_DRIVER_MANAGED_CLEANUP_ERROR_MESSAGE: ipcHarness.managedCleanupMessage,
  isCuaDriverManagedInstallTelemetry: (phase: unknown, code: unknown) =>
    phase === 'downloading' && code === 'checksum-mismatch',
  formatCuaDriverManagedInstallError: (phase: string, code: string) =>
    `CUA Driver managed install failed (phase: ${phase}; code: ${code}).`,
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  },
}));

import { registerPluginRegistryIpc } from '../../electron/modules/plugins/ipc';

const mainWindowEvent = { sender: { id: 1, isDestroyed: () => false } };

const OPERATIONS = [
  { channel: 'plugins:list', method: 'list', args: [] },
  {
    channel: 'plugins:set-enabled',
    method: 'setEnabled',
    args: [{ pluginId: 'plugin-a', enabled: true }],
  },
  {
    channel: 'plugins:add-local',
    method: 'addLocal',
    args: [{ id: 'plugin-a', name: 'Plugin A' }],
  },
  {
    channel: 'plugins:install-local-package',
    method: 'installLocalPackage',
    args: [{ path: '/tmp/plugin-a' }],
  },
  { channel: 'plugins:remove', method: 'remove', args: ['plugin-a'] },
  { channel: 'plugins:get-details', method: 'getPluginDetails', args: ['plugin-a'] },
  { channel: 'plugins:list-marketplace', method: 'listMarketplace', args: [] },
  {
    channel: 'plugins:list-marketplace-sources',
    method: 'listMarketplaceSources',
    args: [],
  },
  {
    channel: 'plugins:add-marketplace-source',
    method: 'addMarketplaceSource',
    args: [{ source: 'https://example.com/plugins.git' }],
  },
  {
    channel: 'plugins:remove-marketplace-source',
    method: 'removeMarketplaceSource',
    args: ['source-a'],
  },
  {
    channel: 'plugins:refresh-marketplace-source',
    method: 'refreshMarketplaceSource',
    args: ['source-a'],
  },
  {
    channel: 'plugins:install-marketplace',
    method: 'installFromMarketplace',
    args: ['plugin-a'],
  },
  {
    channel: 'plugins:update-marketplace',
    method: 'updateFromMarketplace',
    args: ['plugin-a'],
  },
  { channel: 'plugins:list-builtin', method: 'listBuiltin', args: [] },
  {
    channel: 'plugins:set-builtin-enabled',
    method: 'setBuiltinEnabled',
    args: [{ id: 'cua-driver', enabled: true }],
  },
  {
    channel: 'plugins:install-or-update-builtin',
    method: 'installOrUpdateBuiltin',
    args: ['cua-driver'],
  },
  {
    channel: 'plugins:repair-builtin',
    method: 'repairBuiltin',
    args: ['cua-driver'],
  },
  {
    channel: 'plugins:repair-builtin-integration',
    method: 'repairBuiltinIntegration',
    args: ['cua-driver'],
  },
  {
    channel: 'plugins:uninstall-builtin',
    method: 'uninstallBuiltin',
    args: ['cua-driver'],
  },
  {
    channel: 'plugins:request-builtin-permissions',
    method: 'requestBuiltinPermissions',
    args: ['cua-driver'],
  },
] as const;

describe('plugin IPC error contract', () => {
  beforeAll(() => {
    registerPluginRegistryIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(OPERATIONS)(
    '$channel converts an asynchronous service rejection into a fixed safe error envelope',
    async ({ channel, method, args }) => {
      const malicious = 'Bearer fixture-secret at /private/plugin-command';
      ipcHarness.service[method].mockRejectedValueOnce(new Error(malicious));
      const handler = ipcHarness.handlers.get(channel);

      const result = await handler?.(mainWindowEvent, ...args);
      expect(result).toEqual({
        ok: false,
        code: 'plugin_operation_failed',
        error: 'Plugin operation failed.',
      });
      expect(JSON.stringify(result)).not.toContain(malicious);
    }
  );

  it('preserves the fixed safe message for an authentic managed cleanup failure', async () => {
    const cleanupError = new ipcHarness.CuaDriverManagedCleanupError();
    cleanupError.message = 'Bearer authentic-instance-secret at /private/authentic-cleanup';
    Object.assign(cleanupError, { cause: new Error('nested fixture-secret') });
    ipcHarness.service.uninstallBuiltin.mockRejectedValueOnce(cleanupError);

    const result = await ipcHarness.handlers.get('plugins:uninstall-builtin')?.(
      mainWindowEvent,
      'cua-driver'
    );

    expect(result).toEqual({
      ok: false,
      code: 'plugin_operation_failed',
      error: ipcHarness.managedCleanupMessage,
    });
    expect(JSON.stringify(result)).not.toContain('authentic-instance-secret');
    expect(JSON.stringify(result)).not.toContain('/private/');
    expect(JSON.stringify(result)).not.toContain('nested fixture-secret');
  });

  it('keeps a forged managed cleanup code and unsafe details generic', async () => {
    const forged = Object.assign(new Error('Bearer forged-secret at /private/forged-cleanup'), {
      name: 'CuaDriverManagedCleanupError',
      code: 'cua_driver_managed_cleanup_failed',
      cause: new Error('nested forged-secret'),
    });
    ipcHarness.service.uninstallBuiltin.mockRejectedValueOnce(forged);

    const result = await ipcHarness.handlers.get('plugins:uninstall-builtin')?.(
      mainWindowEvent,
      'cua-driver'
    );

    expect(result).toEqual({
      ok: false,
      code: 'plugin_operation_failed',
      error: 'Plugin operation failed.',
    });
    expect(JSON.stringify(result)).not.toContain('forged-secret');
    expect(JSON.stringify(result)).not.toContain('/private/');
  });

  it.each([
    ['plugins:install-or-update-builtin', 'installOrUpdateBuiltin'],
    ['plugins:repair-builtin', 'repairBuiltin'],
  ] as const)(
    '%s preserves authentic paired managed-install telemetry only',
    async (channel, method) => {
      const diagnostic = new ipcHarness.CuaDriverManagedInstallError(
        'downloading',
        'checksum-mismatch'
      );
      diagnostic.message = 'Bearer authentic-instance-secret at /private/authentic-install';
      Object.assign(diagnostic, { cause: new Error('nested fixture-secret') });
      ipcHarness.service[method].mockRejectedValueOnce(diagnostic);

      const result = await ipcHarness.handlers.get(channel)?.(mainWindowEvent, 'cua-driver');

      expect(result).toEqual({
        ok: false,
        code: 'plugin_operation_failed',
        error: 'CUA Driver managed install failed (phase: downloading; code: checksum-mismatch).',
      });
      expect(JSON.stringify(result)).not.toContain('authentic-instance-secret');
      expect(JSON.stringify(result)).not.toContain('/private/');
      expect(JSON.stringify(result)).not.toContain('nested fixture-secret');
    }
  );

  it.each([
    new Error('Bearer unrelated-secret at /private/unrelated-install'),
    Object.assign(new Error('Bearer forged-secret at /private/forged-install'), {
      name: 'CuaDriverManagedInstallError',
      phase: 'downloading',
      code: 'checksum-mismatch',
    }),
    Object.assign(new ipcHarness.CuaDriverManagedInstallError('downloading', 'checksum-mismatch'), {
      code: undefined,
      message: 'Bearer unpaired-secret at /private/unpaired-install',
    }),
    Object.assign(new ipcHarness.CuaDriverManagedInstallError('downloading', 'checksum-mismatch'), {
      phase: 'ready',
      code: 'unsafe-code',
      message: 'Bearer mutated-secret at /private/mutated-install',
    }),
  ])('keeps non-authentic or invalid managed-install diagnostics generic', async (failure) => {
    ipcHarness.service.installOrUpdateBuiltin.mockRejectedValueOnce(failure);

    const result = await ipcHarness.handlers.get('plugins:install-or-update-builtin')?.(
      mainWindowEvent,
      'cua-driver'
    );

    expect(result).toEqual({
      ok: false,
      code: 'plugin_operation_failed',
      error: 'Plugin operation failed.',
    });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('/private/');
  });

  it('serializes marketplace entries through an explicit renderer allowlist', async () => {
    ipcHarness.service.listMarketplace.mockResolvedValueOnce([
      {
        id: 'fixture-plugin',
        name: 'Fixture Plugin',
        description: 'Safe description.',
        category: 'automation',
        version: '1.0.0',
        author: 'Fixture Author',
        installation: 'NOT_AVAILABLE',
        authentication: 'ON_INSTALL',
        installed: false,
        downloads: 1,
        rating: 0,
        tags: ['fixture'],
        sourceId: 'fixture-source',
        sourceName: 'Fixture Source',
        tools: ['fixture.tool'],
        skills: ['fixture-skill'],
        commands: ['Bearer fixture-secret at /private/plugin-command'],
        compatibility: 'needs-adapter',
        unsupportedCapabilities: ['unknown:Bearer fixture-secret'],
        path: '/private/marketplace/package',
        executable: '/private/marketplace/bin/server',
        raw: { command: 'Bearer fixture-secret' },
      },
    ]);

    const result = await ipcHarness.handlers.get('plugins:list-marketplace')?.(mainWindowEvent);

    expect(result).toEqual([
      {
        id: 'fixture-plugin',
        name: 'Fixture Plugin',
        description: 'Safe description.',
        category: 'automation',
        version: '1.0.0',
        author: 'Fixture Author',
        installation: 'NOT_AVAILABLE',
        authentication: 'ON_INSTALL',
        installed: false,
        downloads: 1,
        rating: 0,
        tags: ['fixture'],
        sourceId: 'fixture-source',
        sourceName: 'Fixture Source',
        tools: ['fixture.tool'],
        skills: ['fixture-skill'],
        compatibility: 'needs-adapter',
        unsupportedCapabilities: ['unknown'],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('fixture-secret');
    expect(JSON.stringify(result)).not.toContain('/private/');
  });

  it('waits for broker recovery and reauthorizes pending package writes', async () => {
    const install = ipcHarness.handlers.get('plugins:install-local-package')!;
    const start = beginConnectorStartup();
    const sender = { id: 1, isDestroyed: vi.fn(() => false) };
    const first = install({ sender }, { path: 'fixture' });
    const second = install(mainWindowEvent, { path: 'other' });
    await Promise.resolve();
    expect(ipcHarness.service.installLocalPackage).not.toHaveBeenCalled();
    sender.isDestroyed.mockReturnValue(true);
    start(true);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'plugin_access_denied' });
    await second;
    expect(ipcHarness.service.installLocalPackage).toHaveBeenCalledTimes(1);
    expect(ipcHarness.service.installLocalPackage).toHaveBeenCalledWith({ path: 'other' });
  });

  it('rejects mutations after failed recovery, replacement or shutdown', async () => {
    const remove = ipcHarness.handlers.get('plugins:remove')!;
    const finish = beginConnectorStartup();
    try {
      const pending = remove(mainWindowEvent, 'fixture');
      finish(false);
      await expect(pending).resolves.toMatchObject({ ok: false });
      beginConnectorStartup();
      const stale = remove(mainWindowEvent, 'fixture');
      beginConnectorStartup();
      await expect(stale).resolves.toMatchObject({ ok: false });
      const closing = remove(mainWindowEvent, 'fixture');
      stopConnectorMutations();
      await expect(closing).resolves.toMatchObject({ ok: false });
      expect(ipcHarness.service.remove).not.toHaveBeenCalled();
    } finally {
      beginConnectorStartup()(true);
    }
  });

  it('preserves successful service values', async () => {
    const registry = { plugins: [] };
    ipcHarness.service.list.mockResolvedValueOnce(registry);

    await expect(ipcHarness.handlers.get('plugins:list')?.(mainWindowEvent)).resolves.toBe(
      registry
    );
  });

  it.each([
    ['plugins:set-enabled', 'setEnabled', { pluginId: 'plugin-a', enabled: 'false' }],
    ['plugins:set-enabled', 'setEnabled', { pluginId: '../plugin-a', enabled: false }],
    ['plugins:set-builtin-enabled', 'setBuiltinEnabled', { id: 'cua driver', enabled: false }],
    ['plugins:set-builtin-enabled', 'setBuiltinEnabled', { id: 'cua-driver', enabled: 'false' }],
  ] as const)(
    '%s rejects malformed toggle input before calling the service',
    async (channel, method, payload) => {
      await expect(ipcHarness.handlers.get(channel)?.(mainWindowEvent, payload)).resolves.toEqual({
        ok: false,
        code: 'plugin_operation_failed',
        error: 'Plugin operation failed.',
      });
      expect(ipcHarness.service[method]).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['plugins:remove', 'remove', '../plugin-a'],
    ['plugins:get-details', 'getPluginDetails', '../plugin-a'],
    ['plugins:remove-marketplace-source', 'removeMarketplaceSource', '../source-a'],
    ['plugins:refresh-marketplace-source', 'refreshMarketplaceSource', '../source-a'],
    ['plugins:install-marketplace', 'installFromMarketplace', '../plugin-a'],
    ['plugins:update-marketplace', 'updateFromMarketplace', '../plugin-a'],
    ['plugins:install-or-update-builtin', 'installOrUpdateBuiltin', '../cua-driver'],
    ['plugins:repair-builtin', 'repairBuiltin', '../cua-driver'],
    ['plugins:repair-builtin-integration', 'repairBuiltinIntegration', '../cua-driver'],
    ['plugins:uninstall-builtin', 'uninstallBuiltin', '../cua-driver'],
    ['plugins:request-builtin-permissions', 'requestBuiltinPermissions', '../cua-driver'],
  ] as const)(
    '%s rejects a non-canonical id before calling the service',
    async (channel, method, id) => {
      await expect(ipcHarness.handlers.get(channel)?.(mainWindowEvent, id)).resolves.toEqual({
        ok: false,
        code: 'plugin_operation_failed',
        error: 'Plugin operation failed.',
      });
      expect(ipcHarness.service[method]).not.toHaveBeenCalled();
    }
  );
});
