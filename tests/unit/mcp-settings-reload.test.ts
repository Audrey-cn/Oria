import { afterEach, describe, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({
  settings: JSON.stringify({ mcpServers: {} }),
  watcherListeners: new Map<string, () => void>(),
  clients: [] as Array<{ close: ReturnType<typeof vi.fn> }>,
  transports: [] as Array<{
    options: Record<string, unknown>;
    close: ReturnType<typeof vi.fn>;
  }>,
  failConnect: false,
  blockedCommand: undefined as string | undefined,
  resolveBlockedConnect: undefined as (() => void) | undefined,
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn(() => true),
    readFileSync: vi.fn(() => control.settings),
    writeFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    renameSync: vi.fn(),
    chmodSync: vi.fn(),
    unlinkSync: vi.fn(),
  },
}));

vi.mock('@electron/modules/mcp/settings-store', () => {
  class McpSettingsReadError extends Error {}
  const read = () =>
    structuredClone(JSON.parse(control.settings)) as { mcpServers: Record<string, unknown> };
  return {
    McpSettingsReadError,
    getMcpSettingsPath: () => '/tmp/newcc-test/mcp-settings.json',
    readMcpSettingsFile: read,
    mutateMcpSettingsFile: (
      _path: string,
      updater: (settings: {
        mcpServers: Record<string, unknown>;
      }) => { mcpServers: Record<string, unknown> } | void
    ) => {
      const current = read();
      const next = updater(current) ?? current;
      control.settings = JSON.stringify(next);
      return next;
    },
  };
});

vi.mock('chokidar', () => {
  const watcher = {
    on: vi.fn((event: string, listener: () => void) => {
      control.watcherListeners.set(event, listener);
      return watcher;
    }),
    close: vi.fn(async () => undefined),
  };
  return { watch: vi.fn(() => watcher) };
});

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    close = vi.fn(async () => undefined);

    constructor() {
      control.clients.push(this);
    }

    async connect(transport: { options?: { command?: string } }) {
      if (control.failConnect) throw new Error('fixture connection failure');
      if (control.blockedCommand && transport.options?.command === control.blockedCommand) {
        await new Promise<void>((resolve) => {
          control.resolveBlockedConnect = resolve;
        });
      }
    }

    async request(request: { method: string }) {
      return request.method === 'tools/list'
        ? { tools: [{ name: 'get_window_state', inputSchema: { type: 'object' } }] }
        : {};
    }
  },
  SdkError: Error,
  SdkErrorCode: { RequestTimeout: 'REQUEST_TIMEOUT' },
  SSEClientTransport: class {},
  StreamableHTTPClientTransport: class {},
}));

vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: class {
    close = vi.fn(async () => undefined);

    constructor(readonly options: Record<string, unknown>) {
      control.transports.push(this);
    }
  },
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

vi.mock('@electron/modules/mcp/oauth-manager', () => ({
  mcpOAuthManager: {
    onStatusChanged: vi.fn(),
    getSanitizedState: () => ({
      state: 'authorized',
      canAuthorize: false,
      canCancel: false,
      canClear: true,
    }),
    createBackgroundAuthProvider: vi.fn(() => ({})),
    markAuthorized: vi.fn(),
    isInteractionRequired: () => false,
    markError: vi.fn(),
  },
}));

vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: {
    migrateConfigMap: vi.fn(async (configs) => structuredClone(configs)),
    materializeConfig: vi.fn(async (config) => structuredClone(config)),
    seedMigrationBindings: vi.fn(async () => undefined),
  },
}));

function setServerConfig(config: Record<string, unknown>) {
  control.settings = JSON.stringify({ mcpServers: { 'cua-driver': config } });
}

async function triggerSettingsReload() {
  control.watcherListeners.get('change')?.();
  await vi.waitFor(() => {
    expect(control.watcherListeners.has('change')).toBe(true);
  });
}

describe('MCP settings hot reload', () => {
  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.shutdown();
    control.watcherListeners.clear();
    control.clients = [];
    control.transports = [];
    control.failConnect = false;
    vi.useRealTimers();
    control.blockedCommand = undefined;
    control.resolveBlockedConnect = undefined;
    vi.clearAllMocks();
  });

  it.each([
    { oauth: true, authState: 'auth-required', status: 'disconnected', reconnect: false },
    { oauth: true, authState: 'auth-required', status: 'error', reconnect: false },
    { oauth: true, authState: 'authorized', status: 'disconnected', reconnect: true },
    { oauth: true, authState: 'authorized', status: 'error', reconnect: true },
    { oauth: false, authState: 'none', status: 'disconnected', reconnect: true },
    { oauth: false, authState: 'none', status: 'error', reconnect: true },
  ] as const)(
    'settings echo: oauth=$oauth auth=$authState status=$status reconnect=$reconnect',
    async ({ oauth, authState, status, reconnect }) => {
      setServerConfig(
        oauth
          ? {
              type: 'streamableHttp',
              url: 'https://fixture.invalid/mcp',
              auth: { kind: 'oauth', credentialRef: 'fixture-ref' },
            }
          : { type: 'stdio', command: '/fixture/server' }
      );
      const { mcpHostService } = await import('@electron/modules/mcp/service');
      await mcpHostService.initialize();
      await mcpHostService.disconnectServer('cua-driver');
      // Freeze registry backoff so only the settings watcher can initiate recovery.
      vi.useFakeTimers();
      if (status === 'error') {
        control.failConnect = true;
        await mcpHostService.restartServer('cua-driver');
        control.failConnect = false;
      }
      const registry = mcpHostService.getRuntimeRegistry();
      if (oauth)
        registry.updateAuthState(
          { sourceKind: 'user-settings', sourceId: 'cua-driver' },
          'fixture-ref',
          {
            state: authState,
            canAuthorize: authState === 'auth-required',
            canCancel: false,
            canClear: true,
          }
        );
      expect(mcpHostService.getConnection('cua-driver')?.status).toBe(status);
      if (oauth) expect(mcpHostService.getConnection('cua-driver')?.auth?.state).toBe(authState);
      const clientsBeforeEcho = control.clients.length;
      control.watcherListeners.get('change')!();
      // Await the actual queued watcher work, including a forbidden late reconnect.
      await (mcpHostService as unknown as { reloadQueue: Promise<void> }).reloadQueue;
      expect(control.clients.length - clientsBeforeEcho).toBe(reconnect ? 1 : 0);
      expect(mcpHostService.getConnection('cua-driver')?.status).toBe(
        reconnect ? 'connected' : status
      );
      if (oauth && !reconnect) {
        expect(mcpHostService.getConnection('cua-driver')?.auth?.state).toBe('auth-required');
      }
    }
  );

  it('restarts a same-name server on runtime config changes and preserves disabled-only semantics', async () => {
    setServerConfig({
      type: 'stdio',
      command: '/old/cua-driver',
      args: ['mcp', '--profile', 'old'],
      env: { CUA_PROFILE: 'old' },
    });
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();

    expect(control.transports).toHaveLength(1);
    expect(control.transports[0]?.options).toMatchObject({
      command: '/old/cua-driver',
      args: ['mcp', '--profile', 'old'],
      env: { CUA_PROFILE: 'old' },
    });

    setServerConfig({
      type: 'stdio',
      command: '/new/cua-driver',
      args: ['mcp', '--profile', 'new'],
      env: { CUA_PROFILE: 'new' },
    });
    await triggerSettingsReload();
    await vi.waitFor(() => expect(control.transports).toHaveLength(2));

    expect(control.clients[0]?.close).toHaveBeenCalledTimes(1);
    expect(control.transports[0]?.close).toHaveBeenCalledTimes(1);
    expect(control.transports[1]?.options).toMatchObject({
      command: '/new/cua-driver',
      args: ['mcp', '--profile', 'new'],
      env: { CUA_PROFILE: 'new' },
    });
    expect(mcpHostService.getConnection('cua-driver')).toMatchObject({
      status: 'connected',
      server: {
        status: 'connected',
        config: {
          command: '/new/cua-driver',
          args: ['mcp', '--profile', 'new'],
          env: { CUA_PROFILE: 'new' },
        },
      },
    });
    expect(mcpHostService.getConnection('cua-driver')?.server.disabled).toBeFalsy();

    setServerConfig({
      type: 'stdio',
      command: '/new/cua-driver',
      args: ['mcp', '--profile', 'new'],
      env: { CUA_PROFILE: 'new' },
      disabled: true,
    });
    await triggerSettingsReload();
    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('cua-driver')?.status).toBe('disconnected');
    });

    expect(control.transports).toHaveLength(2);
    expect(control.clients[1]?.close).toHaveBeenCalledTimes(1);
    expect(mcpHostService.getConnection('cua-driver')?.server.disabled).toBe(true);

    setServerConfig({
      type: 'stdio',
      command: '/new/cua-driver',
      args: ['mcp', '--profile', 'new'],
      env: { CUA_PROFILE: 'new' },
      disabled: false,
    });
    await triggerSettingsReload();
    await vi.waitFor(() => expect(control.transports).toHaveLength(3));

    expect(control.transports).toHaveLength(3);
    expect(mcpHostService.getConnection('cua-driver')).toMatchObject({
      status: 'connected',
      server: { disabled: false },
    });

    control.blockedCommand = '/pending/old-driver';
    control.settings = JSON.stringify({
      mcpServers: {
        'cua-driver': {
          type: 'stdio',
          command: '/new/cua-driver',
          args: ['mcp', '--profile', 'new'],
          env: { CUA_PROFILE: 'new' },
          disabled: false,
        },
        pending: {
          type: 'stdio',
          command: '/pending/old-driver',
          args: ['mcp'],
        },
      },
    });
    await triggerSettingsReload();
    await vi.waitFor(() => expect(control.transports).toHaveLength(4));
    expect(mcpHostService.getConnection('pending')?.status).toBe('connecting');

    control.settings = JSON.stringify({
      mcpServers: {
        'cua-driver': {
          type: 'stdio',
          command: '/new/cua-driver',
          args: ['mcp', '--profile', 'new'],
          env: { CUA_PROFILE: 'new' },
          disabled: false,
        },
        pending: {
          type: 'stdio',
          command: '/pending/new-driver',
          args: ['mcp'],
        },
      },
    });
    await triggerSettingsReload();
    control.resolveBlockedConnect?.();
    await vi.waitFor(() => expect(control.transports).toHaveLength(5));

    expect(control.clients[3]?.close).toHaveBeenCalledTimes(1);
    expect(control.transports[3]?.close).toHaveBeenCalledTimes(1);
    expect(control.transports[4]?.options).toMatchObject({
      command: '/pending/new-driver',
      args: ['mcp'],
    });
    expect(mcpHostService.getConnection('pending')).toMatchObject({
      status: 'connected',
      server: {
        status: 'connected',
        config: { command: '/pending/new-driver', args: ['mcp'] },
      },
    });
  });
});
