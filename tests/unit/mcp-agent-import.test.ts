import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const harness = vi.hoisted(() => ({
  codexJson: '[]',
  oriaCoreYaml: 'mcp_servers: {}',
  persisted: {} as Record<string, unknown>,
  importServers: vi.fn(() => ({ imported: 0, skipped: 0 })),
  prepareMutation: vi.fn(async (config: unknown) => ({ config })),
}));

vi.mock('node:child_process', () => ({
  default: {
    execFileSync: vi.fn(() => harness.codexJson),
  },
  execFileSync: vi.fn(() => harness.codexJson),
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn((path: string) => path.includes('.hermes/config.yaml')),
    readFileSync: vi.fn((path: string) =>
      path.includes('.hermes/config.yaml')
        ? harness.oriaCoreYaml
        : JSON.stringify({ mcpServers: {} })
    ),
  },
  existsSync: vi.fn((path: string) => path.includes('.hermes/config.yaml')),
  readFileSync: vi.fn((path: string) =>
    path.includes('.hermes/config.yaml') ? harness.oriaCoreYaml : JSON.stringify({ mcpServers: {} })
  ),
}));

vi.mock('os', () => ({
  default: { homedir: vi.fn(() => '/isolated-home') },
  homedir: vi.fn(() => '/isolated-home'),
}));

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/mcp/service', () => ({
  mcpHostService: {
    onConnectionsChanged: vi.fn(),
    getConnections: vi.fn(() => []),
    importServers: harness.importServers,
    getPersistedServerConfigs: vi.fn(() => harness.persisted),
    getPersistedServerConfig: vi.fn(),
    getConnection: vi.fn(),
    getPersistedStaticCredentialRefs: vi.fn(() => new Set()),
    removeServer: vi.fn(),
  },
}));

vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: {
    prepareMutation: harness.prepareMutation,
    discardPreparedCredential: vi.fn(),
    runExclusive: vi.fn(async (operation: () => unknown) => operation()),
  },
}));

vi.mock('@electron/modules/mcp/oauth-manager', () => ({
  mcpOAuthManager: {
    startOAuthFlow: vi.fn(),
    cancelOAuth: vi.fn(),
    clearServerAuth: vi.fn(),
    createCredentialRef: vi.fn(),
    snapshotEncrypted: vi.fn(),
    restoreEncrypted: vi.fn(),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: vi.fn(() => ({ type: 'main' })) },
}));

const event = { sender: { id: 1, isDestroyed: () => false } };

describe('cross-agent MCP discovery and import', () => {
  beforeEach(async () => {
    handlers.clear();
    vi.clearAllMocks();
    harness.persisted = {};
    harness.codexJson = '[]';
    harness.oriaCoreYaml = 'mcp_servers: {}';
    harness.importServers.mockReturnValue({ imported: 0, skipped: 0 });
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    registerMcpHostIpc();
  });

  it('discovers Codex and Hermes runtimes as a sanitized deduplicated inventory', async () => {
    harness.persisted = {
      existing: { type: 'stdio', command: 'npx', args: ['-y', 'shared'] },
    };
    harness.codexJson = JSON.stringify([
      {
        name: 'codex-shared',
        enabled: true,
        transport: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', 'shared'],
          env: { TOKEN: 'must-not-leak' },
        },
      },
    ]);
    harness.oriaCoreYaml = [
      'mcp_servers:',
      '  hermes-shared:',
      '    command: npx',
      '    args: ["-y", "shared"]',
      '    env:',
      '      TOKEN: another-secret',
    ].join('\n');

    const result = await handlers.get('mcp:discover-agent-capabilities')?.(event);
    const serialized = JSON.stringify(result);

    expect(result).toMatchObject({ ok: true });
    expect(serialized).not.toContain('must-not-leak');
    expect(serialized).not.toContain('another-secret');
    expect(serialized).not.toContain('TOKEN');
    expect(
      (result as { inventory: Array<{ duplicateSources: string[] }> }).inventory[0]
    ).toMatchObject({ duplicateSources: ['codex', 'hermes', 'newcc'] });
  });

  it('imports only non-duplicate compatible Codex runtimes', async () => {
    harness.persisted = {
      existing: { type: 'stdio', command: 'npx', args: ['-y', 'shared'] },
    };
    harness.codexJson = JSON.stringify([
      {
        name: 'duplicate-name-does-not-matter',
        enabled: true,
        transport: { type: 'stdio', command: 'npx', args: ['-y', 'shared'] },
      },
      {
        name: 'docs',
        enabled: true,
        transport: { type: 'streamable_http', url: 'https://example.test/mcp' },
      },
    ]);
    harness.importServers.mockReturnValue({ imported: 1, skipped: 0 });

    const result = await handlers.get('mcp:import-from-agent')?.(event, 'codex');

    expect(harness.importServers).toHaveBeenCalledWith({
      docs: { type: 'streamableHttp', url: 'https://example.test/mcp' },
    });
    expect(result).toEqual({ ok: true, imported: 1, skipped: 1, incompatible: 0 });
  });

  it('imports custom Hermes executables and defers availability checks to execution', async () => {
    harness.oriaCoreYaml = [
      'mcp_servers:',
      '  unsupported:',
      '    command: /tmp/custom-agent',
      '  supported:',
      '    command: npx',
      '    args: ["-y", "safe-server"]',
    ].join('\n');
    harness.importServers.mockReturnValue({ imported: 2, skipped: 0 });

    const result = await handlers.get('mcp:import-from-agent')?.(event, 'hermes');

    expect(harness.importServers).toHaveBeenCalledWith({
      unsupported: { type: 'stdio', command: '/tmp/custom-agent' },
      supported: { type: 'stdio', command: 'npx', args: ['-y', 'safe-server'] },
    });
    expect(result).toEqual({ ok: true, imported: 2, skipped: 0, incompatible: 0 });
  });
});
