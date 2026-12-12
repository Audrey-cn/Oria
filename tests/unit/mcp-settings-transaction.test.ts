import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const persistenceHarness = vi.hoisted(() => ({
  settings: { mcpServers: {} } as {
    mcpServers: Record<string, Record<string, unknown>>;
  },
  failWrites: false,
  mutate: vi.fn(),
}));

const credentialHarness = vi.hoisted(() => ({
  migrateConfigMap: vi.fn(),
  materializeConfig: vi.fn(),
  seedMigrationBindings: vi.fn(),
}));

vi.mock('@electron/modules/mcp/settings-store', () => ({
  getMcpSettingsPath: vi.fn(() => '/tmp/newcc-test/mcp-settings.json'),
  readMcpSettingsFile: vi.fn(() => structuredClone(persistenceHarness.settings)),
  mutateMcpSettingsFile: persistenceHarness.mutate,
}));

vi.mock('chokidar', () => ({
  watch: vi.fn(() => ({
    on: vi.fn().mockReturnThis(),
    close: vi.fn(async () => undefined),
  })),
}));

vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: credentialHarness,
}));

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    async connect() {}
    async request() {
      return { tools: [] };
    }
    async close() {}
  },
  SdkError: Error,
  SdkErrorCode: { RequestTimeout: 'REQUEST_TIMEOUT' },
  SSEClientTransport: class {},
  StreamableHTTPClientTransport: class {},
}));

vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: class {
    async close() {}
  },
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

import { mcpHostService } from '../../electron/modules/mcp/service';

const disabledConfig = {
  type: 'stdio' as const,
  command: 'node',
  args: ['server.mjs'],
  disabled: true,
};

describe('MCP settings transactions', () => {
  beforeEach(() => {
    persistenceHarness.settings = { mcpServers: {} };
    persistenceHarness.failWrites = false;
    persistenceHarness.mutate.mockReset();
    persistenceHarness.mutate.mockImplementation((_settingsPath, updater) => {
      if (persistenceHarness.failWrites) throw new Error('Settings write failed.');
      const current = structuredClone(persistenceHarness.settings);
      const nextSettings = updater(current) ?? current;
      persistenceHarness.settings = structuredClone(nextSettings);
      return structuredClone(nextSettings);
    });
    credentialHarness.migrateConfigMap.mockReset();
    credentialHarness.migrateConfigMap.mockImplementation(async (configs) =>
      structuredClone(configs)
    );
    credentialHarness.materializeConfig.mockReset();
    credentialHarness.materializeConfig.mockImplementation(async (config) =>
      structuredClone(config)
    );
    credentialHarness.seedMigrationBindings.mockReset();
    credentialHarness.seedMigrationBindings.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    persistenceHarness.failWrites = false;
    await mcpHostService.shutdown();
  });

  it('keeps a failed add out of the runtime registry', () => {
    persistenceHarness.failWrites = true;

    expect(() => mcpHostService.addServer('server-a', disabledConfig)).toThrow(
      'Settings write failed.'
    );
    expect(mcpHostService.getConnection('server-a')).toBeUndefined();
  });

  it('runs recoverable credential migration before publishing persisted runtimes', async () => {
    persistenceHarness.settings = {
      mcpServers: {
        migrated: {
          type: 'stdio',
          command: 'node',
          disabled: true,
          env: { TOKEN: 'legacy-secret' },
        },
      },
    };

    await mcpHostService.initialize();

    expect(credentialHarness.migrateConfigMap).toHaveBeenCalledOnce();
    expect(credentialHarness.migrateConfigMap).toHaveBeenCalledWith(
      persistenceHarness.settings.mcpServers,
      expect.any(Function)
    );
  });

  it('keeps an existing server when its persisted removal fails', async () => {
    mcpHostService.addServer('server-a', disabledConfig);
    persistenceHarness.failWrites = true;

    await expect(mcpHostService.removeServer('server-a')).rejects.toThrow('Settings write failed.');
    expect(mcpHostService.getConnection('server-a')?.server.config).toEqual(disabledConfig);
  });

  it('renames a server with one write and preserves the old runtime entry on failure', async () => {
    mcpHostService.addServer('server-a', disabledConfig);
    persistenceHarness.mutate.mockClear();
    persistenceHarness.failWrites = true;

    await expect(
      mcpHostService.updateServer('server-a', { ...disabledConfig, args: ['next.mjs'] }, 'server-b')
    ).rejects.toThrow('Settings write failed.');
    expect(persistenceHarness.mutate).toHaveBeenCalledTimes(1);
    expect(mcpHostService.getConnection('server-a')?.server.config).toEqual(disabledConfig);
    expect(mcpHostService.getConnection('server-b')).toBeUndefined();
  });

  it('commits a successful rename to persistence and runtime with one write', async () => {
    mcpHostService.addServer('server-a', disabledConfig);
    persistenceHarness.mutate.mockClear();
    const nextConfig = { ...disabledConfig, args: ['next.mjs'] };

    await expect(mcpHostService.updateServer('server-a', nextConfig, 'server-b')).resolves.toEqual(
      expect.any(String)
    );
    expect(persistenceHarness.mutate).toHaveBeenCalledTimes(1);
    expect(persistenceHarness.settings.mcpServers).toEqual({ 'server-b': nextConfig });
    expect(mcpHostService.getConnection('server-a')).toBeUndefined();
    expect(mcpHostService.getConnection('server-b')?.server.config).toEqual(nextConfig);
  });

  it('does not publish an unpersisted disabled-state change', () => {
    mcpHostService.addServer('server-a', disabledConfig);
    persistenceHarness.failWrites = true;

    expect(() => mcpHostService.toggleServerDisabled('server-a', false)).toThrow(
      'Settings write failed.'
    );
    expect(mcpHostService.getConnection('server-a')?.server.disabled).toBe(true);
    expect(mcpHostService.getConnection('server-a')?.server.config).toEqual(disabledConfig);
  });

  it('rejects toggling a server that does not exist', () => {
    expect(() => mcpHostService.toggleServerDisabled('missing', true)).toThrow(
      'MCP server "missing" not found.'
    );
  });

  it('does not publish unpersisted auto-approval changes', () => {
    mcpHostService.addServer('server-a', disabledConfig);
    persistenceHarness.failWrites = true;

    expect(() => mcpHostService.toggleToolAutoApprove('server-a', ['tool-a'], true)).toThrow(
      'Settings write failed.'
    );
    expect(mcpHostService.getConnection('server-a')?.server.config.autoApprove).toBeUndefined();
  });

  it('rejects a duplicate add without changing persistence or runtime', () => {
    mcpHostService.addServer('server-a', disabledConfig);
    const replacement = { ...disabledConfig, args: ['replacement.mjs'] };

    expect(() => mcpHostService.addServer('server-a', replacement)).toThrow(
      'MCP server "server-a" already exists.'
    );
    expect(persistenceHarness.settings.mcpServers).toEqual({ 'server-a': disabledConfig });
    expect(mcpHostService.getConnection('server-a')?.server.config).toEqual(disabledConfig);
  });

  it('rejects a rename to an existing name without changing either server', async () => {
    mcpHostService.addServer('server-a', disabledConfig);
    const serverB = { ...disabledConfig, args: ['server-b.mjs'] };
    mcpHostService.addServer('server-b', serverB);
    persistenceHarness.mutate.mockClear();

    await expect(
      mcpHostService.updateServer(
        'server-a',
        { ...disabledConfig, args: ['renamed.mjs'] },
        'server-b'
      )
    ).rejects.toThrow('MCP server "server-b" already exists.');

    expect(persistenceHarness.mutate).toHaveBeenCalledTimes(1);
    expect(persistenceHarness.settings.mcpServers).toEqual({
      'server-a': disabledConfig,
      'server-b': serverB,
    });
    expect(mcpHostService.getConnection('server-a')?.server.config).toEqual(disabledConfig);
    expect(mcpHostService.getConnection('server-b')?.server.config).toEqual(serverB);
  });

  it('imports all non-conflicting servers with one persistence transaction', () => {
    mcpHostService.addServer('existing', disabledConfig);
    persistenceHarness.mutate.mockClear();
    const importedA = { ...disabledConfig, args: ['a.mjs'] };
    const importedB = { ...disabledConfig, args: ['b.mjs'] };

    expect(
      mcpHostService.importServers({
        existing: importedA,
        'server-a': importedA,
        'server-b': importedB,
      })
    ).toEqual({ imported: 2, skipped: 1 });

    expect(persistenceHarness.mutate).toHaveBeenCalledTimes(1);
    expect(persistenceHarness.settings.mcpServers).toEqual({
      existing: disabledConfig,
      'server-a': importedA,
      'server-b': importedB,
    });
    expect(mcpHostService.getConnection('server-a')?.server.config).toEqual(importedA);
    expect(mcpHostService.getConnection('server-b')?.server.config).toEqual(importedB);
  });

  it('keeps runtime unchanged when a batch import cannot be persisted', () => {
    persistenceHarness.failWrites = true;

    expect(() => mcpHostService.importServers({ 'server-a': disabledConfig })).toThrow(
      'Settings write failed.'
    );
    expect(mcpHostService.getConnection('server-a')).toBeUndefined();
    expect(persistenceHarness.settings.mcpServers).toEqual({});
  });
});
