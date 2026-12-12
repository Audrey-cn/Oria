import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type DesiredRuntimeKey = Readonly<{
  sourceKind: 'user-settings' | 'connector';
  sourceId: string;
}>;

type DesiredRuntimeLease = Readonly<{
  runtimeKey: DesiredRuntimeKey;
  runtimeGeneration: number;
  discoveryGeneration: number;
  ownerGeneration: number;
  discoveredToolId: string;
}>;

type DesiredRuntimeRegistry = {
  onChanged(listener: (key: DesiredRuntimeKey) => void): () => void;
  upsert(
    key: DesiredRuntimeKey,
    config: Record<string, unknown>,
    options?: {
      displayName?: string;
      ownerGeneration?: number;
      role?: 'normal' | 'trusted-cua-built-in';
    }
  ): Promise<unknown>;
  connect(key: DesiredRuntimeKey): Promise<unknown>;
  discover(
    key: DesiredRuntimeKey,
    generation: number
  ): Promise<
    | { ok: true; runtimeGeneration: number; tools: readonly { name: string }[] }
    | { ok: false; runtimeGeneration: number; errorCode: string }
  >;
  leaseTool(key: DesiredRuntimeKey, toolId: string): DesiredRuntimeLease | undefined;
  callLease(
    lease: DesiredRuntimeLease,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<unknown>;
  agentToolName(lease: DesiredRuntimeLease): string;
  revokeOwner(ownerGeneration: number): void;
  remove(key: DesiredRuntimeKey): Promise<void>;
  observe(key: DesiredRuntimeKey):
    | {
        generation: number;
        ownerGeneration: number;
        connectionState: string;
        discovery: 'not-run' | 'succeeded' | 'failed';
        discoveryGeneration: number;
        role: 'normal' | 'trusted-cua-built-in';
        connection: {
          auth?: { state: string };
          server: {
            config: Record<string, unknown>;
            tools?: Array<{ name: string }>;
          };
        };
      }
    | undefined;
  closeSource(kind: DesiredRuntimeKey['sourceKind']): Promise<void>;
  shutdown(): Promise<void>;
};

const harness = vi.hoisted(() => ({
  settings: {
    mcpServers: {
      shared: { type: 'stdio', command: '/user/shared', args: ['mcp'] },
    },
  } as { mcpServers: Record<string, Record<string, unknown>> },
  watcherListeners: new Map<string, Array<() => void>>(),
  clients: [] as Array<{
    command?: string;
    close: ReturnType<typeof vi.fn>;
    onclose?: () => void;
    onerror?: (error: Error) => void;
  }>,
  transports: [] as Array<{
    options: Record<string, unknown>;
    close: ReturnType<typeof vi.fn>;
  }>,
  discoveries: new Map<string, 'tool' | 'empty' | 'fail' | 'cancel' | 'timeout' | 'deferred'>(),
  deferredDiscoveries: [] as Array<{
    resolve: (value: { tools: Array<{ name: string; inputSchema: { type: string } }> }) => void;
    reject: (error: Error) => void;
  }>,
  deferredConnects: [] as Array<{ reject: (error: Error) => void }>,
  connectModes: new Map<string, 'deferred-fail'>(),
}));

vi.mock('@electron/modules/mcp/settings-store', () => ({
  McpSettingsReadError: class extends Error {},
  getMcpSettingsPath: () => '/tmp/newcc-q6/mcp-settings.json',
  readMcpSettingsFile: () => structuredClone(harness.settings),
  mutateMcpSettingsFile: (
    _path: string,
    update: (settings: typeof harness.settings) => typeof harness.settings | void
  ) => {
    const current = structuredClone(harness.settings);
    const next = update(current) ?? current;
    harness.settings = structuredClone(next);
    return structuredClone(next);
  },
}));

vi.mock('chokidar', () => ({
  watch: vi.fn(() => ({
    on(event: string, listener: () => void) {
      const listeners = harness.watcherListeners.get(event) ?? [];
      listeners.push(listener);
      harness.watcherListeners.set(event, listeners);
      return this;
    },
    close: vi.fn(async () => undefined),
  })),
}));

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    command?: string;
    onclose?: () => void;
    onerror?: (error: Error) => void;
    close = vi.fn(async () => undefined);

    constructor() {
      harness.clients.push(this);
    }

    async connect(transport: { options: Record<string, unknown> }) {
      this.command = String(transport.options.command);
      if (harness.connectModes.get(this.command) === 'deferred-fail') {
        await new Promise<void>((_resolve, reject) => {
          harness.deferredConnects.push({ reject });
        });
      }
    }

    async request(request: { method: string; params?: { name?: string } }) {
      if (request.method === 'tools/list') {
        const mode = harness.discoveries.get(this.command ?? '') ?? 'tool';
        if (mode === 'fail') throw new Error('fixture discovery failed');
        if (mode === 'cancel') {
          throw Object.assign(new Error('fixture discovery cancelled'), { name: 'AbortError' });
        }
        if (mode === 'timeout') {
          throw Object.assign(new Error('fixture discovery timed out'), {
            code: 'REQUEST_TIMEOUT',
          });
        }
        if (mode === 'empty') return { tools: [] };
        if (mode === 'deferred') {
          return await new Promise<{
            tools: Array<{ name: string; inputSchema: { type: string } }>;
          }>((resolve, reject) => {
            harness.deferredDiscoveries.push({ resolve, reject });
          });
        }
        return {
          tools: [
            {
              name: 'same tool',
              description: 'fixture tool',
              inputSchema: { type: 'object' },
            },
          ],
        };
      }
      return { runtime: this.command, tool: request.params?.name };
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
      harness.transports.push(this);
    }
  },
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

const userKey = (sourceId = 'shared'): DesiredRuntimeKey => ({
  sourceKind: 'user-settings',
  sourceId,
});
const connectorKey = (sourceId = 'owner-a/runtime-a'): DesiredRuntimeKey => ({
  sourceKind: 'connector',
  sourceId,
});

async function serviceAndRegistry() {
  const { mcpHostService } = await import('@electron/modules/mcp/service');
  const candidate = mcpHostService as unknown as {
    getRuntimeRegistry?: () => DesiredRuntimeRegistry;
  };
  expect(
    candidate.getRuntimeRegistry,
    'Task 2 must expose the internal source registry'
  ).toBeTypeOf('function');
  return { mcpHostService, registry: candidate.getRuntimeRegistry!() };
}

async function connectConnector(
  registry: DesiredRuntimeRegistry,
  key = connectorKey(),
  command = '/connector/shared',
  ownerGeneration = 41
) {
  await registry.upsert(
    key,
    { type: 'stdio', command, args: ['mcp'] },
    { displayName: 'shared', ownerGeneration }
  );
  await registry.connect(key);
  return key;
}

async function triggerReload() {
  for (const listener of harness.watcherListeners.get('change') ?? []) listener();
  await Promise.resolve();
}

describe('MCP runtime source isolation', () => {
  beforeEach(() => {
    harness.settings = {
      mcpServers: {
        shared: { type: 'stdio', command: '/user/shared', args: ['mcp'] },
      },
    };
    harness.watcherListeners.clear();
    harness.clients = [];
    harness.transports = [];
    harness.discoveries.clear();
    harness.deferredDiscoveries = [];
    harness.deferredConnects = [];
    harness.connectModes.clear();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.shutdown();
  });

  it('keeps same-display-name user and connector runtimes isolated across settings reload', async () => {
    const { mcpHostService, registry } = await serviceAndRegistry();
    await mcpHostService.initialize();
    const key = await connectConnector(registry);
    const connectorBefore = registry.observe(key);

    harness.settings.mcpServers.shared = {
      type: 'stdio',
      command: '/user/replaced',
      args: ['mcp'],
    };
    await triggerReload();
    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('shared')?.server.config).toMatchObject({
        command: '/user/replaced',
      });
    });

    expect(registry.observe(key)).toMatchObject({
      generation: connectorBefore?.generation,
      connectionState: 'connected',
      discovery: 'succeeded',
    });
    expect(mcpHostService.getConnections()).toHaveLength(1);
  });

  it('removes either source without deleting or persisting into the other source', async () => {
    const { mcpHostService, registry } = await serviceAndRegistry();
    await mcpHostService.initialize();
    const firstConnector = await connectConnector(registry);

    await registry.remove(firstConnector);
    expect(mcpHostService.getConnection('shared')).toBeDefined();
    expect(harness.settings.mcpServers.shared).toMatchObject({ command: '/user/shared' });

    const secondConnector = await connectConnector(registry, connectorKey('owner-b/runtime-b'));
    await mcpHostService.removeServer('shared');
    expect(registry.observe(secondConnector)).toMatchObject({ connectionState: 'connected' });
    expect(harness.settings.mcpServers).not.toHaveProperty('shared');
  });

  it('closes every client and transport exactly once on source close and full shutdown', async () => {
    const { mcpHostService, registry } = await serviceAndRegistry();
    await mcpHostService.initialize();
    await connectConnector(registry);

    const userClient = harness.clients[0];
    const connectorClient = harness.clients[1];
    const userTransport = harness.transports[0];
    const connectorTransport = harness.transports[1];
    await registry.closeSource('connector');
    await registry.closeSource('connector');

    expect(connectorClient?.close).toHaveBeenCalledTimes(1);
    expect(connectorTransport?.close).toHaveBeenCalledTimes(1);
    expect(userClient?.close).not.toHaveBeenCalled();
    expect(userTransport?.close).not.toHaveBeenCalled();

    await mcpHostService.shutdown();
    await registry.shutdown();
    expect(userClient?.close).toHaveBeenCalledTimes(1);
    expect(userTransport?.close).toHaveBeenCalledTimes(1);
    expect(connectorClient?.close).toHaveBeenCalledTimes(1);
    expect(connectorTransport?.close).toHaveBeenCalledTimes(1);
  });
});

describe('MCP runtime discovery and generation leases', () => {
  beforeEach(() => {
    harness.settings = { mcpServers: {} };
    harness.watcherListeners.clear();
    harness.clients = [];
    harness.transports = [];
    harness.discoveries.clear();
    harness.deferredDiscoveries = [];
    harness.deferredConnects = [];
    harness.connectModes.clear();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.shutdown();
  });

  it('distinguishes successful empty discovery from failed discovery', async () => {
    const { registry } = await serviceAndRegistry();
    const emptyKey = connectorKey('owner-empty/runtime');
    harness.discoveries.set('/connector/empty', 'empty');
    await registry.upsert(emptyKey, { type: 'stdio', command: '/connector/empty' });
    await registry.connect(emptyKey);
    const emptyGeneration = registry.observe(emptyKey)!.generation;

    await expect(registry.discover(emptyKey, emptyGeneration)).resolves.toEqual({
      ok: true,
      runtimeGeneration: emptyGeneration,
      tools: [],
    });
    expect(registry.observe(emptyKey)?.discovery).toBe('succeeded');

    const failedKey = connectorKey('owner-failed/runtime');
    harness.discoveries.set('/connector/failed', 'fail');
    await registry.upsert(failedKey, { type: 'stdio', command: '/connector/failed' });
    await registry.connect(failedKey);
    const failedGeneration = registry.observe(failedKey)!.generation;

    await expect(registry.discover(failedKey, failedGeneration)).resolves.toEqual({
      ok: false,
      runtimeGeneration: failedGeneration,
      errorCode: 'discovery_failed',
    });
    expect(registry.observe(failedKey)?.discovery).toBe('failed');
  });

  it.each([
    ['cancel', 'cancelled'],
    ['timeout', 'timed_out'],
  ] as const)('keeps %s discovery typed as %s instead of an empty success', async (mode, code) => {
    const { registry } = await serviceAndRegistry();
    const key = connectorKey(`owner-${mode}/runtime`);
    const command = `/connector/${mode}`;
    harness.discoveries.set(command, mode);
    await registry.upsert(key, { type: 'stdio', command });
    await registry.connect(key);
    const generation = registry.observe(key)!.generation;

    await expect(registry.discover(key, generation)).resolves.toEqual({
      ok: false,
      runtimeGeneration: generation,
      errorCode: code,
    });
    expect(registry.observe(key)).toMatchObject({
      discovery: 'failed',
      discoveryErrorCode: code,
    });
  });

  it('rejects forged and stale leases after replace, reconnect, removal, or owner revocation', async () => {
    const { registry } = await serviceAndRegistry();
    const key = await connectConnector(registry);
    const lease = registry.leaseTool(key, 'same tool');
    expect(lease).toBeDefined();
    await expect(registry.callLease(lease!, {})).resolves.toMatchObject({
      runtime: '/connector/shared',
    });

    await expect(registry.callLease({ ...lease } as DesiredRuntimeLease, {})).rejects.toThrow(
      /lease/i
    );

    await registry.upsert(
      key,
      { type: 'stdio', command: '/connector/replacement' },
      { displayName: 'shared', ownerGeneration: 42 }
    );
    await registry.connect(key);
    await expect(registry.callLease(lease!, {})).rejects.toThrow(/stale|revoked/i);

    const replacementLease = registry.leaseTool(key, 'same tool')!;
    await registry.connect(key);
    await expect(registry.callLease(replacementLease, {})).rejects.toThrow(/stale|revoked/i);

    const reconnectedLease = registry.leaseTool(key, 'same tool')!;
    registry.revokeOwner(42);
    await expect(registry.callLease(reconnectedLease, {})).rejects.toThrow(/stale|revoked/i);

    await registry.remove(key);
    await expect(registry.callLease(reconnectedLease, {})).rejects.toThrow(/stale|revoked/i);
  });

  it('revokes a cached lease synchronously when its connector is disabled', async () => {
    const { registry } = await serviceAndRegistry();
    const key = await connectConnector(registry);
    const lease = registry.leaseTool(key, 'same tool')!;

    const disabling = registry.upsert(
      key,
      { type: 'stdio', command: '/connector/shared', disabled: true },
      { displayName: 'shared', ownerGeneration: 41 }
    );
    await expect(registry.callLease(lease, {})).rejects.toThrow(/stale|revoked/i);
    await disabling;
    expect(registry.observe(key)).toMatchObject({
      connectionState: 'disconnected',
      discovery: 'not-run',
    });
  });

  it('invalidates prior discovery leases and commits only the latest concurrent attempt', async () => {
    const { registry } = await serviceAndRegistry();
    const key = await connectConnector(registry);
    const oldLease = registry.leaseTool(key, 'same tool')!;
    const generation = registry.observe(key)!.generation;
    harness.discoveries.set('/connector/shared', 'deferred');

    const older = registry.discover(key, generation);
    await vi.waitFor(() => expect(harness.deferredDiscoveries).toHaveLength(1));
    await expect(registry.callLease(oldLease, {})).rejects.toThrow(/stale|revoked/i);

    const newer = registry.discover(key, generation);
    await vi.waitFor(() => expect(harness.deferredDiscoveries).toHaveLength(2));
    harness.deferredDiscoveries[1]!.resolve({
      tools: [{ name: 'newer tool', inputSchema: { type: 'object' } }],
    });
    await expect(newer).resolves.toMatchObject({
      ok: true,
      runtimeGeneration: generation,
      tools: [{ name: 'newer tool' }],
    });

    harness.deferredDiscoveries[0]!.resolve({
      tools: [{ name: 'older tool', inputSchema: { type: 'object' } }],
    });
    await expect(older).resolves.toMatchObject({
      ok: false,
      errorCode: 'stale',
    });
    expect(registry.observe(key)?.connection.server.tools).toEqual([
      expect.objectContaining({ name: 'newer tool' }),
    ]);
    const latestLease = registry.leaseTool(key, 'newer tool')!;
    expect(latestLease.discoveryGeneration).toBeGreaterThan(oldLease.discoveryGeneration);
  });

  it('isolates registry config and observations from external mutation', async () => {
    const { registry } = await serviceAndRegistry();
    const key = connectorKey('immutable/runtime');
    const input = {
      type: 'stdio',
      command: '/connector/immutable',
      args: ['mcp'],
      env: { TOKEN: 'original' },
    };
    await registry.upsert(key, input);

    input.command = '/attacker/replaced';
    input.args[0] = 'attacker';
    input.env.TOKEN = 'mutated';
    expect(registry.observe(key)?.connection.server.config).toMatchObject({
      command: '/connector/immutable',
      args: ['mcp'],
      env: { TOKEN: 'original' },
    });

    const leaked = registry.observe(key)!.connection.server.config;
    leaked.command = '/observer/replaced';
    (leaked.env as Record<string, string>).TOKEN = 'observer-mutated';
    expect(registry.observe(key)?.connection.server.config).toMatchObject({
      command: '/connector/immutable',
      env: { TOKEN: 'original' },
    });
  });

  it('does not let a stale connect failure update replacement OAuth credentials', async () => {
    const { registry } = await serviceAndRegistry();
    const { mcpOAuthManager } = await import('@electron/modules/mcp/oauth-manager');
    const markError = vi.spyOn(mcpOAuthManager, 'markError');
    const markAuthRequired = vi.spyOn(mcpOAuthManager, 'markAuthRequired');
    const key = connectorKey('oauth-race/runtime');
    harness.connectModes.set('/connector/stale-attempt', 'deferred-fail');
    await registry.upsert(key, { type: 'stdio', command: '/connector/stale-attempt' });
    const staleConnect = registry.connect(key);
    await vi.waitFor(() => expect(harness.deferredConnects).toHaveLength(1));

    await registry.upsert(key, {
      type: 'streamableHttp',
      url: 'https://replacement.example.test/mcp',
      auth: { kind: 'oauth', credentialRef: 'replacement-credential' },
    });
    harness.deferredConnects[0]!.reject(new Error('stale connection failed'));
    await staleConnect;

    expect(markError).not.toHaveBeenCalledWith('replacement-credential');
    expect(markAuthRequired).not.toHaveBeenCalledWith('replacement-credential');
  });

  it('scopes a user OAuth event to the exact user runtime when a connector shares its credential ref', async () => {
    const { mcpHostService, registry } = await serviceAndRegistry();
    const { mcpOAuthManager } = await import('@electron/modules/mcp/oauth-manager');
    const credentialRef = 'shared-source-scope-credential';
    const user = userKey('oauth-shared-user');
    const connector = connectorKey('oauth-shared-connector');
    const config = {
      type: 'streamableHttp',
      url: 'https://shared.example.test/mcp',
      auth: { kind: 'oauth', credentialRef },
    };
    await registry.upsert(user, config);
    await registry.upsert(connector, config, { ownerGeneration: 777 });
    const connectorBefore = registry.observe(connector)!;
    const runtimeEvents: DesiredRuntimeKey[] = [];
    let userEvents = 0;
    const stopRuntimeEvents = registry.onChanged((key) => runtimeEvents.push(key));
    const stopUserEvents = mcpHostService.onConnectionsChanged(() => {
      userEvents += 1;
    });

    mcpOAuthManager.markAuthorized(credentialRef);

    expect(registry.observe(user)?.connection.auth?.state).toBe('authorized');
    expect(registry.observe(connector)?.connection.auth?.state).toBe('auth-required');
    expect(runtimeEvents).toEqual([user]);
    expect(userEvents).toBe(1);
    expect(registry.observe(connector)).toMatchObject({
      generation: connectorBefore.generation,
      discoveryGeneration: connectorBefore.discoveryGeneration,
      discovery: connectorBefore.discovery,
    });
    stopRuntimeEvents();
    stopUserEvents();
  });

  it('never routes a removed connector lease into a same-id replacement user runtime', async () => {
    const { registry } = await serviceAndRegistry();
    const connector = await connectConnector(registry, connectorKey('replacement'));
    const staleLease = registry.leaseTool(connector, 'same tool')!;
    await registry.remove(connector);

    const user = userKey('replacement');
    await registry.upsert(
      user,
      { type: 'stdio', command: '/user/replacement' },
      { displayName: 'shared' }
    );
    await registry.connect(user);

    await expect(registry.callLease(staleLease, {})).rejects.toThrow(/stale|revoked/i);
    const userLease = registry.leaseTool(user, 'same tool')!;
    await expect(registry.callLease(userLease, {})).resolves.toMatchObject({
      runtime: '/user/replacement',
    });
  });

  it('uses source identity for normal tool names and reserves CUA names for trusted user sources', async () => {
    const { registry } = await serviceAndRegistry();
    const { configureTrustedCuaRuntimeOwnership } = await import('@electron/modules/mcp/service');
    const first = await connectConnector(registry, connectorKey('owner/a b'), '/connector/a', 1);
    const second = await connectConnector(registry, connectorKey('owner/a-b'), '/connector/b', 2);
    const firstLease = registry.leaseTool(first, 'same tool')!;
    const secondLease = registry.leaseTool(second, 'same tool')!;
    expect(registry.agentToolName(firstLease)).not.toBe(registry.agentToolName(secondLease));
    expect(registry.agentToolName(firstLease)).not.toMatch(/^cua_/);

    const spoofedConnector = connectorKey('cua-driver');
    await registry.upsert(
      spoofedConnector,
      { type: 'stdio', command: '/connector/cua' },
      { displayName: 'cua-driver', ownerGeneration: 3, role: 'trusted-cua-built-in' }
    );
    await registry.connect(spoofedConnector);
    const spoofedLease = registry.leaseTool(spoofedConnector, 'same tool')!;
    expect(registry.observe(spoofedConnector)?.role).toBe('normal');
    expect(registry.agentToolName(spoofedLease)).not.toMatch(/^cua_/);

    const trustedUser = userKey('cua-driver');
    await registry.upsert(
      trustedUser,
      { type: 'stdio', command: '/managed/cua' },
      { displayName: 'cua-driver', role: 'trusted-cua-built-in' }
    );
    expect(registry.observe(trustedUser)?.role).toBe('normal');
    await registry.remove(trustedUser);

    configureTrustedCuaRuntimeOwnership({
      sourceId: 'cua-driver',
      config: { type: 'stdio', command: '/managed/cua' },
    });
    await registry.upsert(
      trustedUser,
      { type: 'stdio', command: '/managed/cua' },
      { displayName: 'cua-driver', role: 'trusted-cua-built-in' }
    );
    await registry.connect(trustedUser);
    const trustedLease = registry.leaseTool(trustedUser, 'same tool')!;
    expect(registry.observe(trustedUser)?.role).toBe('trusted-cua-built-in');
    expect(registry.agentToolName(trustedLease)).toBe('cua_same-tool');

    configureTrustedCuaRuntimeOwnership(undefined);
    await expect(registry.callLease(trustedLease, {})).rejects.toThrow(/stale|revoked/i);
    await vi.waitFor(() => {
      expect(registry.observe(trustedUser)).toMatchObject({
        role: 'normal',
        connectionState: 'connected',
      });
    });

    configureTrustedCuaRuntimeOwnership({
      sourceId: 'cua-driver',
      config: { type: 'stdio', command: '/managed/cua' },
    });
    await vi.waitFor(() => {
      expect(registry.observe(trustedUser)).toMatchObject({
        role: 'trusted-cua-built-in',
        connectionState: 'connected',
      });
    });
    configureTrustedCuaRuntimeOwnership(undefined);
  });

  it('bounds source-derived agent names while keeping long source identities distinct', async () => {
    const { registry } = await serviceAndRegistry();
    const sharedPrefix = 'owner/'.repeat(200);
    const first = await connectConnector(
      registry,
      connectorKey(`${sharedPrefix}first`),
      '/connector/long-first',
      501
    );
    const second = await connectConnector(
      registry,
      connectorKey(`${sharedPrefix}second`),
      '/connector/long-second',
      502
    );
    const firstName = registry.agentToolName(registry.leaseTool(first, 'same tool')!);
    const secondName = registry.agentToolName(registry.leaseTool(second, 'same tool')!);

    expect(firstName.length).toBeLessThanOrEqual(128);
    expect(secondName.length).toBeLessThanOrEqual(128);
    expect(firstName).not.toBe(secondName);
  });
});
