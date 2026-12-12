import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({
  close: vi.fn(async () => undefined),
  settings: JSON.stringify({ mcpServers: {} }),
  clients: [] as Array<{ onerror?: (error: Error) => void }>,
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => JSON.stringify({ mcpServers: {} })),
    writeFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    renameSync: vi.fn(),
    chmodSync: vi.fn(),
    unlinkSync: vi.fn(),
  },
}));

vi.mock('@electron/modules/mcp/settings-store', () => {
  class McpSettingsReadError extends Error {}
  const read = () => JSON.parse(control.settings) as { mcpServers: Record<string, unknown> };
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

vi.mock('chokidar', () => ({
  watch: vi.fn(() => ({
    on: vi.fn().mockReturnThis(),
    close: vi.fn(async () => undefined),
  })),
}));

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {
    onerror?: (error: Error) => void;
    onclose?: () => void;

    constructor() {
      control.clients.push(this);
    }

    async connect() {}

    async request(request: { method: string }) {
      if (request.method === 'tools/list') {
        return { tools: [{ name: 'health_report', inputSchema: { type: 'object' } }] };
      }
      return {};
    }

    close = control.close;
  },
  SdkError: Error,
  SdkErrorCode: { RequestTimeout: 'REQUEST_TIMEOUT' },
  resourceUrlFromServerUrl: (url: URL) => url,
  SSEClientTransport: class {
    close = control.close;
  },
  StreamableHTTPClientTransport: class {
    close = control.close;
  },
}));

vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: class {
    close = control.close;
  },
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

describe('MCP live connection status events', () => {
  beforeEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
  });

  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.shutdown();
    vi.clearAllMocks();
    control.clients.splice(0);
  });

  it('notifies subscribers for the full connection lifecycle and supports unsubscribe', async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    const statuses: string[] = [];
    const unsubscribe = mcpHostService.onConnectionsChanged(() => {
      statuses.push(mcpHostService.getConnection('live')?.status ?? 'removed');
    });

    mcpHostService.addServer('live', {
      type: 'stdio',
      command: 'node',
      args: ['server.mjs'],
    });

    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('live')?.status).toBe('connected');
    });

    expect(statuses).toEqual(expect.arrayContaining(['disconnected', 'connecting', 'connected']));

    const countBeforeUnsubscribe = statuses.length;
    unsubscribe();
    await mcpHostService.removeServer('live');
    expect(statuses).toHaveLength(countBeforeUnsubscribe);
  });

  it('redacts OAuth disconnect errors before they can enter renderer snapshots', async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    const { serializeMcpConnectionForRenderer } =
      await import('@electron/modules/mcp/renderer-serialization');
    const malicious =
      'https://evil.example/callback?code=secret-code&access_token=secret-token Bearer abc';

    mcpHostService.addServer('oauth-live', {
      type: 'streamableHttp',
      url: 'https://mcp.example.test/mcp',
      auth: {
        kind: 'oauth',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    });
    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('oauth-live')?.status).toBe('connected');
    });

    control.clients.at(-1)?.onerror?.(new Error(malicious));
    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('oauth-live')?.status).toBe('error');
    });

    const connection = mcpHostService.getConnection('oauth-live')!;
    expect(connection.server.error).toBe('MCP OAuth connection was interrupted.');
    const snapshot = JSON.stringify(serializeMcpConnectionForRenderer(connection));
    expect(snapshot).not.toContain('secret-code');
    expect(snapshot).not.toContain('secret-token');
    expect(snapshot).not.toContain('evil.example');
  });
});
