import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const serviceHarness = vi.hoisted(() => ({
  getConnection: vi.fn(),
  getPersistedServerConfig: vi.fn(),
  getPersistedStaticCredentialRefs: vi.fn(() => new Set()),
  updateServer: vi.fn(async () => 'server-id'),
}));
const credentialHarness = vi.hoisted(() => ({
  prepareMutation: vi.fn(),
  discardPreparedCredential: vi.fn(),
  deleteIfUnreferenced: vi.fn(),
  snapshotEncrypted: vi.fn(),
  restoreEncrypted: vi.fn(),
  runExclusive: vi.fn(),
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
    getConnection: serviceHarness.getConnection,
    getPersistedServerConfig: serviceHarness.getPersistedServerConfig,
    getPersistedStaticCredentialRefs: serviceHarness.getPersistedStaticCredentialRefs,
    updateServer: serviceHarness.updateServer,
  },
}));

vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: credentialHarness,
}));

vi.mock('@electron/modules/mcp/oauth-manager', () => ({
  mcpOAuthManager: {
    startOAuthFlow: vi.fn(),
    cancelOAuth: vi.fn(),
    clearServerAuth: vi.fn(),
    createCredentialRef: vi.fn(() => '11111111-1111-4111-8111-111111111111'),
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

describe('renderer MCP update boundary', () => {
  beforeEach(async () => {
    handlers.clear();
    vi.clearAllMocks();
    serviceHarness.getPersistedServerConfig.mockReset();
    serviceHarness.getPersistedStaticCredentialRefs.mockReset().mockReturnValue(new Set());
    serviceHarness.updateServer.mockReset().mockResolvedValue('server-id');
    credentialHarness.prepareMutation.mockImplementation(async (config) => ({ config }));
    credentialHarness.discardPreparedCredential.mockResolvedValue(undefined);
    credentialHarness.deleteIfUnreferenced.mockResolvedValue(true);
    credentialHarness.snapshotEncrypted.mockResolvedValue({
      version: 1,
      encrypted: 'ciphertext-only',
    });
    credentialHarness.restoreEncrypted.mockResolvedValue(undefined);
    credentialHarness.runExclusive.mockImplementation(async (operation) => operation());
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    registerMcpHostIpc();
  });

  it('rotates away from a redacted stdio secret when the executable identity changes', async () => {
    const current = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['old.mjs'],
      cwd: '/private/workspace',
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
      disabled: true,
      autoApprove: ['read_file'],
      timeout: 12_000,
    };
    serviceHarness.getPersistedServerConfig.mockReturnValue(current);
    credentialHarness.prepareMutation.mockResolvedValueOnce({
      config: {
        type: 'stdio',
        command: 'npx',
        args: ['new.mjs'],
        cwd: '/private/workspace',
        disabled: true,
        autoApprove: ['read_file'],
        timeout: 12_000,
      },
      previousCredentialRef: current.credentials.credentialRef,
    });

    const result = await handlers.get('mcp:update-server')?.(
      mainWindowEvent,
      'server-a',
      {
        type: 'stdio',
        command: 'npx',
        args: ['new.mjs'],
      },
      'server-a'
    );

    expect(result).toEqual({ ok: true, id: 'server-id' });
    expect(serviceHarness.updateServer).toHaveBeenCalledWith(
      'server-a',
      {
        type: 'stdio',
        command: 'npx',
        args: ['new.mjs'],
        cwd: '/private/workspace',
        disabled: true,
        autoApprove: ['read_file'],
        timeout: 12_000,
      },
      'server-a'
    );
  });

  it('does not forward redacted HTTP credentials to a changed endpoint', async () => {
    const current = {
      type: 'streamableHttp' as const,
      url: 'https://old.example/mcp',
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
      disabled: false,
    };
    serviceHarness.getPersistedServerConfig.mockReturnValue(current);
    credentialHarness.prepareMutation.mockResolvedValueOnce({
      config: {
        type: 'streamableHttp',
        url: 'https://new.example/mcp',
        disabled: false,
      },
      previousCredentialRef: current.credentials.credentialRef,
    });

    await handlers.get('mcp:update-server')?.(
      mainWindowEvent,
      'remote',
      { type: 'streamableHttp', url: 'https://new.example/mcp' },
      'remote'
    );

    expect(serviceHarness.updateServer).toHaveBeenCalledWith(
      'remote',
      {
        type: 'streamableHttp',
        url: 'https://new.example/mcp',
        disabled: false,
      },
      'remote'
    );
    expect(credentialHarness.deleteIfUnreferenced).toHaveBeenCalledWith(
      current.credentials.credentialRef,
      expect.any(Set)
    );
  });

  it.each([
    [{ type: 'streamableHttp', url: 'not a URL' }, /valid URL/i],
    [{ type: 'websocket', url: 'https://example.test/mcp' }, /transport type/i],
  ])('rejects malformed renderer configs before persistence', async (config, errorPattern) => {
    const result = await handlers.get('mcp:update-server')?.(
      mainWindowEvent,
      'remote',
      config,
      'remote'
    );

    expect(serviceHarness.updateServer).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, error: expect.stringMatching(errorPattern) });
  });

  it('restores the persisted descriptor before deleting a new ref when runtime update fails', async () => {
    const current = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['old.mjs'],
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    };
    const prepared = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['new.mjs'],
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '22222222-2222-4222-8222-222222222222',
      },
    };
    serviceHarness.getPersistedServerConfig
      .mockReturnValueOnce(current)
      .mockReturnValueOnce(prepared);
    credentialHarness.prepareMutation.mockResolvedValueOnce({
      config: prepared,
      createdCredentialRef: prepared.credentials.credentialRef,
      previousCredentialRef: current.credentials.credentialRef,
    });
    serviceHarness.updateServer
      .mockRejectedValueOnce(new Error('runtime replacement failed'))
      .mockResolvedValueOnce('rolled-back');

    const result = await handlers.get('mcp:update-server')?.(
      mainWindowEvent,
      'server-a',
      { type: 'stdio', command: 'npx', args: ['new.mjs'], env: { TOKEN: 'replacement' } },
      'server-a'
    );

    expect(serviceHarness.updateServer).toHaveBeenNthCalledWith(2, 'server-a', current, 'server-a');
    expect(credentialHarness.discardPreparedCredential).toHaveBeenCalledWith(
      prepared.credentials.credentialRef
    );
    expect(result).toEqual({ ok: false, error: 'runtime replacement failed' });
  });

  it('keeps a referenced new static credential when old-record cleanup and rollback fail', async () => {
    const current = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['old.mjs'],
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    };
    const prepared = {
      type: 'stdio' as const,
      command: 'npx',
      args: ['old.mjs'],
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '22222222-2222-4222-8222-222222222222',
      },
    };
    serviceHarness.getPersistedServerConfig.mockReturnValue(current);
    serviceHarness.getPersistedStaticCredentialRefs.mockReturnValue(
      new Set([prepared.credentials.credentialRef])
    );
    credentialHarness.prepareMutation.mockResolvedValueOnce({
      config: prepared,
      createdCredentialRef: prepared.credentials.credentialRef,
      previousCredentialRef: current.credentials.credentialRef,
    });
    credentialHarness.deleteIfUnreferenced.mockRejectedValueOnce(
      new Error('old credential cleanup failed')
    );
    serviceHarness.updateServer
      .mockResolvedValueOnce('server-id')
      .mockRejectedValueOnce(new Error('settings rollback failed'));

    const result = await handlers.get('mcp:update-server')?.(
      mainWindowEvent,
      'server-a',
      {
        type: 'stdio',
        command: 'npx',
        args: ['old.mjs'],
        env: { TOKEN: 'replacement' },
      },
      'server-a'
    );

    expect(credentialHarness.discardPreparedCredential).not.toHaveBeenCalledWith(
      prepared.credentials.credentialRef
    );
    expect(result).toEqual({
      ok: false,
      error: 'MCP update failed and automatic recovery is incomplete.',
    });
  });

  it('switches from static headers to OAuth without retaining the static binding', async () => {
    serviceHarness.getPersistedServerConfig.mockReturnValue({
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    });

    await handlers.get('mcp:update-server')?.(mainWindowEvent, 'remote', {
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      auth: { kind: 'oauth' },
    });

    expect(serviceHarness.updateServer).toHaveBeenCalledWith(
      'remote',
      expect.objectContaining({
        auth: {
          kind: 'oauth',
          credentialRef: '11111111-1111-4111-8111-111111111111',
        },
      }),
      undefined
    );
    expect(serviceHarness.updateServer.mock.calls[0]?.[1]).not.toHaveProperty('credentials');
  });

  it('switches from OAuth to replacement manual headers', async () => {
    serviceHarness.getPersistedServerConfig.mockReturnValue({
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      auth: {
        kind: 'oauth',
        credentialRef: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
    });

    await handlers.get('mcp:update-server')?.(mainWindowEvent, 'remote', {
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer replacement' },
    });

    expect(credentialHarness.prepareMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { Authorization: 'Bearer replacement' },
      }),
      expect.any(Object),
      expect.any(Object)
    );
    expect(credentialHarness.prepareMutation.mock.calls[0]?.[0]).not.toHaveProperty('auth');
  });

  it('discards replacement static credentials when OAuth cleanup blocks the switch', async () => {
    const { mcpOAuthManager } = await import('@electron/modules/mcp/oauth-manager');
    const current = {
      type: 'streamableHttp' as const,
      url: 'https://example.test/mcp',
      auth: {
        kind: 'oauth' as const,
        credentialRef: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      },
    };
    const replacementRef = '22222222-2222-4222-8222-222222222222';
    const prepared = {
      type: 'streamableHttp' as const,
      url: 'https://example.test/mcp',
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: replacementRef,
      },
    };
    serviceHarness.getPersistedServerConfig.mockReturnValue(current);
    credentialHarness.prepareMutation.mockResolvedValueOnce({
      config: prepared,
      createdCredentialRef: replacementRef,
    });
    vi.mocked(mcpOAuthManager.clearServerAuth).mockRejectedValueOnce(
      new Error('OAuth vault unavailable')
    );

    const result = await handlers.get('mcp:update-server')?.(mainWindowEvent, 'remote', {
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer replacement' },
    });

    expect(serviceHarness.updateServer).toHaveBeenNthCalledWith(2, 'remote', current, 'remote');
    expect(credentialHarness.discardPreparedCredential).toHaveBeenCalledWith(replacementRef);
    expect(result).toEqual({
      ok: false,
      error: 'OAuth credential rotation could not be committed.',
    });
  });

  it('passes an explicit clear operation without exposing a credential reference', async () => {
    const current = {
      type: 'stdio' as const,
      command: 'npx',
      credentials: {
        kind: 'mcp-static' as const,
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    };
    serviceHarness.getPersistedServerConfig.mockReturnValue(current);

    await handlers.get('mcp:update-server')?.(mainWindowEvent, 'local', {
      type: 'stdio',
      command: 'npx',
      secretPatch: { operation: 'clear' },
    });

    expect(credentialHarness.prepareMutation).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'stdio', command: 'npx' }),
      current,
      { operation: 'clear' }
    );
    expect(credentialHarness.prepareMutation.mock.calls[0]?.[0]).not.toHaveProperty('secretPatch');
  });
});
