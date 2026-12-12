import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface RuntimeClient {
  close: ReturnType<typeof vi.fn>;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

const runtimeHarness = vi.hoisted(() => ({
  mode: 'fail' as 'fail' | 'block' | 'success',
  settings: {
    mcpServers: {
      lifecycle: { type: 'stdio', command: 'node', args: ['server.mjs'] },
    },
  } as { mcpServers: Record<string, Record<string, unknown>> },
  resolveConnect: undefined as (() => void) | undefined,
  clients: [] as RuntimeClient[],
  transports: [] as Array<{ close: ReturnType<typeof vi.fn> }>,
  watcherListeners: new Map<string, Array<() => void>>(),
  watcherClose: vi.fn(async () => undefined),
  blockClientCloses: false,
  closeResolvers: [] as Array<() => void>,
  activeClientCloses: 0,
  maxActiveClientCloses: 0,
}));

vi.mock('@electron/modules/mcp/settings-store', () => ({
  McpSettingsReadError: class extends Error {},
  getMcpSettingsPath: vi.fn(() => '/tmp/newcc-test/mcp-settings.json'),
  readMcpSettingsFile: vi.fn(() => structuredClone(runtimeHarness.settings)),
  mutateMcpSettingsFile: vi.fn((_settingsPath, updater) => {
    const current = structuredClone(runtimeHarness.settings);
    const next = updater(current) ?? current;
    runtimeHarness.settings = structuredClone(next);
    return structuredClone(next);
  }),
}));

vi.mock('chokidar', () => ({
  watch: vi.fn(() => ({
    on(event: string, listener: () => void) {
      const listeners = runtimeHarness.watcherListeners.get(event) ?? [];
      listeners.push(listener);
      runtimeHarness.watcherListeners.set(event, listeners);
      return this;
    },
    close: runtimeHarness.watcherClose,
  })),
}));

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    onclose?: () => void;
    onerror?: (error: Error) => void;
    close = vi.fn(async () => {
      runtimeHarness.activeClientCloses += 1;
      runtimeHarness.maxActiveClientCloses = Math.max(
        runtimeHarness.maxActiveClientCloses,
        runtimeHarness.activeClientCloses
      );
      try {
        if (runtimeHarness.blockClientCloses) {
          await new Promise<void>((resolve) => runtimeHarness.closeResolvers.push(resolve));
        }
      } finally {
        runtimeHarness.activeClientCloses -= 1;
      }
    });

    constructor() {
      runtimeHarness.clients.push(this);
    }

    async connect() {
      if (runtimeHarness.mode === 'fail') throw new Error('connect failed');
      if (runtimeHarness.mode === 'block') {
        await new Promise<void>((resolve) => {
          runtimeHarness.resolveConnect = resolve;
        });
      }
    }

    async request() {
      return { tools: [] };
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

    constructor() {
      runtimeHarness.transports.push(this);
    }
  },
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

describe('MCP runtime lifecycle regressions', () => {
  beforeEach(() => {
    runtimeHarness.settings = {
      mcpServers: {
        lifecycle: { type: 'stdio', command: 'node', args: ['server.mjs'] },
      },
    };
    runtimeHarness.mode = 'fail';
    runtimeHarness.resolveConnect = undefined;
    runtimeHarness.clients = [];
    runtimeHarness.transports = [];
    runtimeHarness.watcherListeners.clear();
    runtimeHarness.watcherClose.mockClear();
    runtimeHarness.blockClientCloses = false;
    runtimeHarness.closeResolvers = [];
    runtimeHarness.activeClientCloses = 0;
    runtimeHarness.maxActiveClientCloses = 0;
  });

  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    runtimeHarness.resolveConnect?.();
    runtimeHarness.blockClientCloses = false;
    for (const resolve of runtimeHarness.closeResolvers) resolve();
    await mcpHostService.shutdown();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('closes both the client and transport when initial connection fails', async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');

    await mcpHostService.initialize();

    expect(mcpHostService.getConnection('lifecycle')?.status).toBe('error');
    expect(runtimeHarness.clients[0]?.close).toHaveBeenCalledTimes(1);
    expect(runtimeHarness.transports[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('finishes disabling a server that is still connecting', async () => {
    runtimeHarness.mode = 'block';
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    const initialization = mcpHostService.initialize();
    await vi.waitFor(() => expect(runtimeHarness.resolveConnect).toBeTypeOf('function'));

    const disabling = mcpHostService.toggleServerDisabled('lifecycle', true);
    runtimeHarness.resolveConnect?.();
    await initialization;
    await disabling;

    expect(mcpHostService.getConnection('lifecycle')).toMatchObject({
      status: 'disconnected',
      server: { status: 'disconnected', disabled: true },
    });
    expect(runtimeHarness.clients[0]?.close).toHaveBeenCalledTimes(1);
    expect(runtimeHarness.transports[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('moves an errored server to a clean disabled state', async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();

    expect(mcpHostService.getConnection('lifecycle')?.status).toBe('error');
    await mcpHostService.toggleServerDisabled('lifecycle', true);

    expect(mcpHostService.getConnection('lifecycle')).toMatchObject({
      client: null,
      transport: null,
      status: 'disconnected',
      server: { status: 'disconnected', disabled: true },
    });
    expect(mcpHostService.getConnection('lifecycle')?.server.error).toBeUndefined();
  });

  it('retries an enabled errored server when settings are reloaded', async () => {
    vi.useFakeTimers();
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await vi.runOnlyPendingTimersAsync();
      await Promise.resolve();
    }
    expect(mcpHostService.getConnection('lifecycle')?.status).toBe('error');
    expect(vi.getTimerCount()).toBe(0);
    runtimeHarness.mode = 'success';

    for (const listener of runtimeHarness.watcherListeners.get('change') ?? []) listener();
    for (let index = 0; index < 5; index += 1) await Promise.resolve();

    expect(mcpHostService.getConnection('lifecycle')?.status).toBe('connected');
  });

  it('clears stale handles on client error and reconnects an enabled server', async () => {
    vi.useFakeTimers();
    runtimeHarness.mode = 'success';
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
    const firstClient = runtimeHarness.clients[0];

    firstClient?.onerror?.(new Error('transport failed'));
    await Promise.resolve();

    expect(mcpHostService.getConnection('lifecycle')).toMatchObject({
      client: null,
      transport: null,
      status: 'error',
      server: { status: 'error', error: 'transport failed' },
    });

    await vi.runOnlyPendingTimersAsync();

    expect(runtimeHarness.clients).toHaveLength(2);
    expect(mcpHostService.getConnection('lifecycle')).toMatchObject({
      status: 'connected',
      server: { status: 'connected' },
    });
  });

  it('bounds reconnect attempts after an unexpected close', async () => {
    vi.useFakeTimers();
    runtimeHarness.mode = 'success';
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
    const firstClient = runtimeHarness.clients[0];
    runtimeHarness.mode = 'fail';

    firstClient?.onclose?.();
    await Promise.resolve();
    expect(mcpHostService.getConnection('lifecycle')).toMatchObject({
      client: null,
      transport: null,
      status: 'disconnected',
    });

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await vi.runOnlyPendingTimersAsync();
      await Promise.resolve();
    }

    expect(runtimeHarness.clients).toHaveLength(4);
    expect(mcpHostService.getConnection('lifecycle')?.status).toBe('error');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('serializes rapid settings reloads', async () => {
    runtimeHarness.mode = 'success';
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
    runtimeHarness.blockClientCloses = true;

    runtimeHarness.settings = {
      mcpServers: {
        lifecycle: { type: 'stdio', command: 'node', args: ['second.mjs'] },
      },
    };
    for (const listener of runtimeHarness.watcherListeners.get('change') ?? []) listener();
    runtimeHarness.settings = {
      mcpServers: {
        lifecycle: { type: 'stdio', command: 'node', args: ['third.mjs'] },
      },
    };
    for (const listener of runtimeHarness.watcherListeners.get('change') ?? []) listener();

    await vi.waitFor(() => expect(runtimeHarness.closeResolvers.length).toBeGreaterThan(0));
    await Promise.resolve();
    runtimeHarness.blockClientCloses = false;
    for (const resolve of runtimeHarness.closeResolvers) resolve();

    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('lifecycle')?.server.config).toMatchObject({
        args: ['third.mjs'],
      });
    });
    expect(runtimeHarness.maxActiveClientCloses).toBe(1);
  });

  it('does not resolve shutdown until active resources have closed', async () => {
    runtimeHarness.mode = 'success';
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
    runtimeHarness.blockClientCloses = true;
    let shutdownResolved = false;

    const shutdown = mcpHostService.shutdown().then(() => {
      shutdownResolved = true;
    });
    await vi.waitFor(() => expect(runtimeHarness.closeResolvers.length).toBeGreaterThan(0));

    expect(shutdownResolved).toBe(false);
    runtimeHarness.blockClientCloses = false;
    for (const resolve of runtimeHarness.closeResolvers) resolve();
    await shutdown;

    expect(shutdownResolved).toBe(true);
    expect(runtimeHarness.watcherClose).toHaveBeenCalledTimes(1);
    expect(mcpHostService.getConnections()).toEqual([]);
  });
});
