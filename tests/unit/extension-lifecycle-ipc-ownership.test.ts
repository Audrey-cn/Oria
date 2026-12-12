import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  dialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
  mcp: {
    addServer: vi.fn(() => 'server-id'),
    updateServer: vi.fn(async () => 'server-id'),
    removeServer: vi.fn(async () => undefined),
    restartServer: vi.fn(async () => undefined),
    toggleServerDisabled: vi.fn(async () => undefined),
    toggleToolAutoApprove: vi.fn(),
    callTool: vi.fn(),
    getConnections: vi.fn(() => []),
    getTools: vi.fn(() => []),
    discoverTools: vi.fn(async () => []),
    getConnection: vi.fn(() => ({
      server: {
        name: 'remote',
        config: {
          type: 'streamableHttp',
          url: 'https://example.test/mcp',
          auth: { kind: 'oauth', credentialRef: '11111111-1111-4111-8111-111111111111' },
        },
      },
    })),
    importServers: vi.fn(() => ({ imported: 0, skipped: 0 })),
    onConnectionsChanged: vi.fn(),
  },
  oauth: {
    startOAuthFlow: vi.fn(async () => undefined),
    cancelOAuth: vi.fn(async () => undefined),
    clearServerAuth: vi.fn(async () => ({ localDeleted: true, remoteRevoked: false })),
    createCredentialRef: vi.fn(() => '11111111-1111-4111-8111-111111111111'),
    snapshotEncrypted: vi.fn(),
    restoreEncrypted: vi.fn(),
  },
  plugins: {
    list: vi.fn(async () => ({ plugins: [] })),
    setEnabled: vi.fn(async () => ({ ok: true })),
    addLocal: vi.fn(async () => ({ ok: true })),
    installLocalPackage: vi.fn(async () => ({ ok: true })),
    remove: vi.fn(async () => ({ ok: true })),
    getPluginDetails: vi.fn(async () => ({ id: 'plugin-a' })),
    listMarketplace: vi.fn(async () => []),
    listMarketplaceSources: vi.fn(async () => []),
    addMarketplaceSource: vi.fn(async () => ({ ok: true })),
    removeMarketplaceSource: vi.fn(async () => ({ ok: true })),
    refreshMarketplaceSource: vi.fn(async () => ({ ok: true })),
    installFromMarketplace: vi.fn(async () => ({ ok: true })),
    updateFromMarketplace: vi.fn(async () => ({ ok: true })),
    listBuiltin: vi.fn(async () => []),
    setBuiltinEnabled: vi.fn(async () => ({ ok: true })),
    installOrUpdateBuiltin: vi.fn(async () => ({ ok: true })),
    repairBuiltin: vi.fn(async () => ({ ok: true })),
    repairBuiltinIntegration: vi.fn(async () => ({ ok: true })),
    uninstallBuiltin: vi.fn(async () => ({ ok: true })),
    requestBuiltinPermissions: vi.fn(async () => ({ ok: true })),
  },
  skills: {
    listMarketplace: vi.fn(async () => []),
    getMarketplaceDetail: vi.fn(async () => null),
    listSources: vi.fn(() => []),
    listInstalled: vi.fn(() => []),
    installFromMarketplace: vi.fn(async () => ({ ok: true })),
    installFromLocalPath: vi.fn(async () => ({ ok: true })),
    uninstall: vi.fn(async () => ({ ok: true })),
    setEnabled: vi.fn(() => ({ ok: true })),
    update: vi.fn(async () => ({ ok: true })),
  },
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-extension-ipc-ownership') },
  BrowserWindow: {
    fromWebContents: vi.fn(() => null),
    getAllWindows: vi.fn(() => []),
  },
  dialog: { showOpenDialog: harness.dialog },
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/mcp/service', () => ({ mcpHostService: harness.mcp }));
vi.mock('@electron/modules/mcp/oauth-manager', () => ({ mcpOAuthManager: harness.oauth }));
vi.mock('@electron/modules/plugins/service', () => ({ pluginRegistryService: harness.plugins }));
vi.mock('@electron/modules/plugins', () => ({
  pluginRegistryService: { getEnabledSkillSources: vi.fn(async () => []) },
}));
vi.mock('@electron/modules/skill-marketplace', () => ({
  skillMarketplaceService: harness.skills,
}));
vi.mock('@electron/modules/skill-injector/index', () => ({
  collectRuntimeSkills: vi.fn(() => []),
  matchSkills: vi.fn(() => []),
  buildSkillInstruction: vi.fn(() => ''),
  clearSkillCache: vi.fn(),
}));

const mainWindowEvent = { sender: { id: 1, isDestroyed: () => false } };
const secondaryWindowEvent = { sender: { id: 2, isDestroyed: () => false } };
const quickWindowEvent = { sender: { id: 3, isDestroyed: () => false } };
const missingSenderEvent = {};
const destroyedSenderEvent = { sender: { id: 1, isDestroyed: () => true } };
const unprivilegedEvents = [
  secondaryWindowEvent,
  quickWindowEvent,
  missingSenderEvent,
  destroyedSenderEvent,
] as const;

const mcpMutationCases = [
  [
    'mcp:add-server',
    ['remote', { type: 'streamableHttp', url: 'https://example.test/mcp' }],
    harness.mcp.addServer,
  ],
  [
    'mcp:update-server',
    ['remote', { type: 'streamableHttp', url: 'https://example.test/mcp' }],
    harness.mcp.updateServer,
  ],
  ['mcp:remove-server', ['remote'], harness.mcp.removeServer],
  ['mcp:restart-server', ['remote'], harness.mcp.restartServer],
  ['mcp:toggle-server-disabled', ['remote', true], harness.mcp.toggleServerDisabled],
  ['mcp:toggle-tool-auto-approve', ['remote', ['read'], true], harness.mcp.toggleToolAutoApprove],
  ['mcp:discover-tools', ['remote'], harness.mcp.discoverTools],
  ['mcp:initiate-oauth', ['remote'], harness.oauth.startOAuthFlow],
  ['mcp:cancel-oauth', ['remote'], harness.oauth.cancelOAuth],
  ['mcp:clear-oauth', ['remote'], harness.oauth.clearServerAuth],
  ['mcp:import-from-claude-code', [], harness.mcp.importServers],
] as const;

const pluginMutationCases = [
  ['plugins:set-enabled', [{ pluginId: 'plugin-a', enabled: true }], harness.plugins.setEnabled],
  ['plugins:add-local', [{ id: 'plugin-a', name: 'Plugin A' }], harness.plugins.addLocal],
  ['plugins:select-local-package', [], harness.dialog],
  [
    'plugins:install-local-package',
    [{ path: '/tmp/plugin-a' }],
    harness.plugins.installLocalPackage,
  ],
  ['plugins:remove', ['plugin-a'], harness.plugins.remove],
  [
    'plugins:add-marketplace-source',
    [{ source: 'https://example.test/plugins.git' }],
    harness.plugins.addMarketplaceSource,
  ],
  ['plugins:remove-marketplace-source', ['source-a'], harness.plugins.removeMarketplaceSource],
  ['plugins:refresh-marketplace-source', ['source-a'], harness.plugins.refreshMarketplaceSource],
  ['plugins:install-marketplace', ['plugin-a'], harness.plugins.installFromMarketplace],
  ['plugins:update-marketplace', ['plugin-a'], harness.plugins.updateFromMarketplace],
  [
    'plugins:set-builtin-enabled',
    [{ id: 'cua-driver', enabled: true }],
    harness.plugins.setBuiltinEnabled,
  ],
  ['plugins:install-or-update-builtin', ['cua-driver'], harness.plugins.installOrUpdateBuiltin],
  ['plugins:repair-builtin', ['cua-driver'], harness.plugins.repairBuiltin],
  ['plugins:repair-builtin-integration', ['cua-driver'], harness.plugins.repairBuiltinIntegration],
  ['plugins:uninstall-builtin', ['cua-driver'], harness.plugins.uninstallBuiltin],
  [
    'plugins:request-builtin-permissions',
    ['cua-driver'],
    harness.plugins.requestBuiltinPermissions,
  ],
] as const;

const skillMutationCases = [
  ['skill:install-from-marketplace', [{ slug: 'weather' }], harness.skills.installFromMarketplace],
  ['skill:select-local-package', [], harness.dialog],
  [
    'skill:install-from-local-path',
    [{ path: '/tmp/weather' }],
    harness.skills.installFromLocalPath,
  ],
  ['skill:uninstall', ['weather'], harness.skills.uninstall],
  ['skill:set-enabled', ['weather', false], harness.skills.setEnabled],
  ['skill:update', ['weather'], harness.skills.update],
] as const;

describe('extension lifecycle IPC main-window ownership', () => {
  beforeAll(async () => {
    // Sequential dynamic imports only: Vitest 5 manual-mock's callstack does not
    // reliably support Promise.all(import(), import()) against one shared mock
    // tree, which intermittently left ipcMain undefined when these handlers
    // registered (closeout M3 flake).
    const electron = await import('electron');
    expect(vi.isMockFunction(electron.ipcMain.handle)).toBe(true);
    const mcp = await import('@electron/modules/mcp/ipc');
    const plugins = await import('@electron/modules/plugins/ipc');
    const skills = await import('@electron/ipc/handlers/skillHandlers');
    mcp.registerMcpHostIpc();
    plugins.registerPluginRegistryIpc();
    skills.registerSkillHandlers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    harness.getByWebContentsId.mockImplementation((id: number) => {
      if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
      if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread' };
      if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
      return undefined;
    });
  });

  it.each(mcpMutationCases)(
    'rejects %s from a non-main window',
    async (channel, args, privilegedEffect) => {
      for (const event of unprivilegedEvents) {
        await expect(harness.handlers.get(channel)?.(event, ...args)).resolves.toEqual({
          ok: false,
          error: 'Main window access required.',
        });
      }
      expect(privilegedEffect).not.toHaveBeenCalled();
    }
  );

  it.each(pluginMutationCases)(
    'rejects %s from a non-main window',
    async (channel, args, privilegedEffect) => {
      for (const event of unprivilegedEvents) {
        await expect(harness.handlers.get(channel)?.(event, ...args)).resolves.toEqual({
          ok: false,
          code: 'plugin_access_denied',
          error: 'Main window access required.',
        });
      }
      expect(privilegedEffect).not.toHaveBeenCalled();
    }
  );

  it.each(skillMutationCases)(
    'rejects %s from a non-main window',
    async (channel, args, privilegedEffect) => {
      for (const event of unprivilegedEvents) {
        await expect(harness.handlers.get(channel)?.(event, ...args)).resolves.toEqual({
          ok: false,
          error: 'Main window access required.',
        });
      }
      expect(privilegedEffect).not.toHaveBeenCalled();
    }
  );

  it('rejects privileged mutations from a destroyed main-window sender', async () => {
    const destroyedMainEvent = { sender: { id: 1, isDestroyed: () => true } };

    await expect(
      harness.handlers.get('plugins:install-or-update-builtin')?.(destroyedMainEvent, 'cua-driver')
    ).resolves.toEqual({
      ok: false,
      code: 'plugin_access_denied',
      error: 'Main window access required.',
    });
    expect(harness.getByWebContentsId).not.toHaveBeenCalled();
    expect(harness.plugins.installOrUpdateBuiltin).not.toHaveBeenCalled();
  });

  it('keeps credential-bearing MCP connection snapshots main-window only', async () => {
    await expect(
      harness.handlers.get('mcp:get-connections')?.(secondaryWindowEvent)
    ).resolves.toEqual({ ok: false, error: 'Main window access required.' });

    await expect(
      harness.handlers.get('mcp:get-connections')?.(mainWindowEvent)
    ).resolves.toMatchObject({ connections: [] });
  });

  it('keeps extension management reads and operational probes main-window only', async () => {
    const cases: Array<[string, unknown[], ReturnType<typeof vi.fn> | undefined]> = [
      ['mcp:get-tools', [], harness.mcp.getTools],
      ['plugins:list', [], harness.plugins.list],
      ['plugins:get-details', ['plugin-a'], harness.plugins.getPluginDetails],
      ['plugins:list-marketplace', [], harness.plugins.listMarketplace],
      ['plugins:list-marketplace-sources', [], harness.plugins.listMarketplaceSources],
      ['plugins:list-builtin', [], harness.plugins.listBuiltin],
      ['skill:list', [], undefined],
      ['skill:get-content', ['weather'], undefined],
      ['skill:match', ['weather'], undefined],
      ['skill:build-injection', ['weather'], undefined],
      ['skill:rescan', [], undefined],
      ['skill:list-marketplace', [{}], harness.skills.listMarketplace],
      ['skill:get-marketplace-detail', ['weather'], harness.skills.getMarketplaceDetail],
      ['skill:list-marketplace-sources', [], harness.skills.listSources],
      ['skill:list-installed-records', [], harness.skills.listInstalled],
    ];

    for (const [channel, args, effect] of cases) {
      const expected = channel.startsWith('plugins:')
        ? {
            ok: false,
            code: 'plugin_access_denied',
            error: 'Main window access required.',
          }
        : { ok: false, error: 'Main window access required.' };
      await expect(harness.handlers.get(channel)?.(secondaryWindowEvent, ...args)).resolves.toEqual(
        expected
      );
      if (effect) expect(effect).not.toHaveBeenCalled();
    }
  });

  it('preserves the hard-disabled renderer MCP tool path for every window', async () => {
    await expect(
      harness.handlers.get('mcp:call-tool')?.(secondaryWindowEvent, 'remote', 'write', {})
    ).resolves.toEqual({
      ok: false,
      error: 'Renderer MCP tool execution is disabled; use the Tool Registry approval path.',
    });
    expect(harness.mcp.callTool).not.toHaveBeenCalled();
  });

  it('allows the registered main window to install the managed CUA Driver', async () => {
    await expect(
      harness.handlers.get('plugins:install-or-update-builtin')?.(mainWindowEvent, 'cua-driver')
    ).resolves.toEqual({ ok: true });
    expect(harness.plugins.installOrUpdateBuiltin).toHaveBeenCalledWith('cua-driver');
  });
});
