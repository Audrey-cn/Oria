import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  connection: undefined as unknown,
  addServer: vi.fn(() => 'added'),
  updateServer: vi.fn(async () => 'updated'),
  clearServerAuth: vi.fn(async () => ({ localDeleted: true, remoteRevoked: false })),
  prepareMutation: vi.fn(),
  discardPreparedCredential: vi.fn(),
  runExclusive: vi.fn(),
  refs: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
}));

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) =>
      harness.handlers.set(channel, handler)
    ),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: vi.fn(() => ({ type: 'main' })) },
}));

vi.mock('@electron/modules/mcp/service', () => ({
  mcpHostService: {
    onConnectionsChanged: vi.fn(),
    getConnections: vi.fn(() => []),
    getConnection: vi.fn(() => harness.connection),
    getPersistedServerConfig: vi.fn(
      () => (harness.connection as { server?: { config?: unknown } } | undefined)?.server?.config
    ),
    addServer: harness.addServer,
    updateServer: harness.updateServer,
  },
}));

vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: {
    prepareMutation: harness.prepareMutation,
    discardPreparedCredential: harness.discardPreparedCredential,
    runExclusive: harness.runExclusive,
  },
}));

vi.mock('@electron/modules/mcp/oauth-manager', () => ({
  mcpOAuthManager: {
    createCredentialRef: vi.fn(() => harness.refs.shift()),
    clearServerAuth: harness.clearServerAuth,
    startOAuthFlow: vi.fn(),
    cancelOAuth: vi.fn(),
    snapshotEncrypted: vi.fn(),
    restoreEncrypted: vi.fn(),
  },
}));

const event = { sender: { id: 1, isDestroyed: () => false } };
const oldRef = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('MCP OAuth IPC lifecycle transactions', () => {
  beforeEach(async () => {
    harness.handlers.clear();
    harness.refs = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    harness.connection = undefined;
    vi.clearAllMocks();
    harness.prepareMutation.mockImplementation(async (config) => ({ config }));
    harness.discardPreparedCredential.mockResolvedValue(undefined);
    harness.runExclusive.mockImplementation(async (operation) => operation());
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    registerMcpHostIpc();
  });

  it('creates the random internal reference in main and rejects renderer-supplied references', async () => {
    const add = harness.handlers.get('mcp:add-server')!;
    await expect(
      add(event, 'linear', {
        type: 'streamableHttp',
        url: 'https://mcp.linear.app/mcp',
        auth: { kind: 'oauth' },
      })
    ).resolves.toEqual({ ok: true, id: 'added' });
    expect(harness.addServer).toHaveBeenCalledWith('linear', {
      type: 'streamableHttp',
      url: 'https://mcp.linear.app/mcp',
      auth: { kind: 'oauth', credentialRef: '11111111-1111-4111-8111-111111111111' },
    });

    const injected = await add(event, 'evil', {
      type: 'streamableHttp',
      url: 'https://mcp.linear.app/mcp',
      auth: { kind: 'oauth', credentialRef: oldRef },
    });
    expect(injected).toEqual({
      ok: false,
      error: 'MCP OAuth config accepts only the OAuth mode request.',
    });
  });

  it('preserves the reference on rename and rotates it only when the canonical resource changes', async () => {
    harness.connection = {
      server: {
        config: {
          type: 'streamableHttp',
          url: 'https://mcp.example.test/mcp?tenant=1',
          auth: { kind: 'oauth', credentialRef: oldRef },
        },
      },
    };
    const update = harness.handlers.get('mcp:update-server')!;
    await update(
      event,
      'old-name',
      { type: 'streamableHttp', url: 'https://mcp.example.test/mcp?tenant=1' },
      'new-name'
    );
    expect(harness.updateServer).toHaveBeenLastCalledWith(
      'old-name',
      expect.objectContaining({ auth: { kind: 'oauth', credentialRef: oldRef } }),
      'new-name'
    );
    expect(harness.clearServerAuth).not.toHaveBeenCalled();

    await update(event, 'old-name', {
      type: 'streamableHttp',
      url: 'https://mcp.example.test/mcp?tenant=2',
    });
    expect(harness.updateServer).toHaveBeenLastCalledWith(
      'old-name',
      expect.objectContaining({
        auth: { kind: 'oauth', credentialRef: '11111111-1111-4111-8111-111111111111' },
      }),
      undefined
    );
    expect(harness.clearServerAuth).toHaveBeenCalledWith(oldRef);
  });
});
