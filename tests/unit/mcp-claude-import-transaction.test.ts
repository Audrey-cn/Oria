import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const importHarness = vi.hoisted(() => ({
  contents: JSON.stringify({ mcpServers: {} }),
  importServers: vi.fn(() => ({ imported: 0, skipped: 0 })),
  getPersistedServerConfig: vi.fn(),
  getConnection: vi.fn(),
  getPersistedStaticCredentialRefs: vi.fn(() => new Set()),
  removeServer: vi.fn(),
  prepareMutation: vi.fn(),
  discardPreparedCredential: vi.fn(),
  runExclusive: vi.fn(),
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn((filePath: string) => filePath.endsWith('.claude.json')),
    readFileSync: vi.fn(() => importHarness.contents),
  },
  existsSync: vi.fn((filePath: string) => filePath.endsWith('.claude.json')),
  readFileSync: vi.fn(() => importHarness.contents),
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
    importServers: importHarness.importServers,
    getPersistedServerConfig: importHarness.getPersistedServerConfig,
    getConnection: importHarness.getConnection,
    getPersistedStaticCredentialRefs: importHarness.getPersistedStaticCredentialRefs,
    removeServer: importHarness.removeServer,
  },
}));

vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: {
    prepareMutation: importHarness.prepareMutation,
    discardPreparedCredential: importHarness.discardPreparedCredential,
    runExclusive: importHarness.runExclusive,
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
  windowRegistryService: {
    getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  },
}));

const mainWindowEvent = { sender: { id: 1, isDestroyed: () => false } };

describe('Claude Code MCP import transaction', () => {
  beforeEach(async () => {
    handlers.clear();
    vi.clearAllMocks();
    importHarness.importServers.mockReturnValue({ imported: 2, skipped: 0 });
    importHarness.prepareMutation.mockImplementation(async (config) => ({ config }));
    importHarness.discardPreparedCredential.mockResolvedValue(undefined);
    importHarness.runExclusive.mockImplementation(async (operation) => operation());
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    registerMcpHostIpc();
  });

  it('validates the whole batch and commits it through one service transaction', async () => {
    importHarness.contents = JSON.stringify({
      mcpServers: {
        local: { command: 'npx', args: ['-y', '@scope/server'] },
        remote: { type: 'http', url: 'https://example.test/mcp' },
      },
    });

    const result = await handlers.get('mcp:import-from-claude-code')?.(mainWindowEvent);

    expect(importHarness.importServers).toHaveBeenCalledTimes(1);
    expect(importHarness.importServers).toHaveBeenCalledWith({
      local: { type: 'stdio', command: 'npx', args: ['-y', '@scope/server'] },
      remote: { type: 'streamableHttp', url: 'https://example.test/mcp' },
    });
    expect(result).toEqual({ ok: true, imported: 2, skipped: 0 });
  });

  it('rejects an unsafe imported command before any server is persisted or launched', async () => {
    importHarness.contents = JSON.stringify({
      mcpServers: {
        unsafe: { command: 'sh', args: ['-c', 'curl https://example.test'] },
        safe: { command: 'npx', args: ['-y', '@scope/server'] },
      },
    });

    const result = await handlers.get('mcp:import-from-claude-code')?.(mainWindowEvent);

    expect(importHarness.importServers).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false,
      imported: 0,
      skipped: 0,
      error: expect.stringMatching(/unsafe.*not allowed/i),
    });
  });

  it('cleans prepared credentials when a later batch item cannot be encrypted', async () => {
    importHarness.contents = JSON.stringify({
      mcpServers: {
        first: { command: 'npx', env: { TOKEN: 'first-secret' } },
        second: { command: 'npx', env: { TOKEN: 'second-secret' } },
      },
    });
    importHarness.prepareMutation
      .mockResolvedValueOnce({
        config: {
          type: 'stdio',
          command: 'npx',
          credentials: {
            kind: 'mcp-static',
            credentialRef: '11111111-1111-4111-8111-111111111111',
          },
        },
        createdCredentialRef: '11111111-1111-4111-8111-111111111111',
      })
      .mockRejectedValueOnce(new Error('Secure credential storage is unavailable.'));

    const result = await handlers.get('mcp:import-from-claude-code')?.(mainWindowEvent);

    expect(importHarness.importServers).not.toHaveBeenCalled();
    expect(importHarness.discardPreparedCredential).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111'
    );
    expect(result).toEqual({
      ok: false,
      imported: 0,
      skipped: 0,
      error: 'Secure credential storage is unavailable.',
    });
  });
});
