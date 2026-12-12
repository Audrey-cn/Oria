import { afterEach, describe, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({
  resolveConnect: undefined as undefined | (() => void),
  createClient: vi.fn(),
  close: vi.fn(async () => undefined),
  settings: JSON.stringify({
    mcpServers: {
      'cua-driver': {
        type: 'stdio',
        command: '/opt/cua/cua-driver',
        args: ['mcp'],
      },
    },
  }),
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn(() => true),
    readFileSync: vi.fn(() =>
      JSON.stringify({
        mcpServers: {
          'cua-driver': {
            type: 'stdio',
            command: '/opt/cua/cua-driver',
            args: ['mcp'],
          },
        },
      })
    ),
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
    constructor(identity: { name: string; version: string }) {
      control.createClient(identity);
    }

    async connect() {
      await new Promise<void>((resolve) => {
        control.resolveConnect = resolve;
      });
    }

    async request(request: { method: string }) {
      if (request.method === 'tools/list') {
        return {
          tools: [
            {
              name: 'health_report',
              description: 'Driver health',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        };
      }
      return {};
    }

    close = control.close;
  },
  SdkError: Error,
  SdkErrorCode: { RequestTimeout: 'REQUEST_TIMEOUT' },
  SSEClientTransport: class {},
  StreamableHTTPClientTransport: class {},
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

describe('MCP host startup readiness', () => {
  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.shutdown();
    control.resolveConnect = undefined;
    vi.clearAllMocks();
  });

  it('does not resolve initialization until configured MCP servers finish tool discovery', async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    let settled = false;

    const initialization = mcpHostService.initialize().then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(control.createClient).toHaveBeenCalledExactlyOnceWith({
      name: 'oria',
      version: '1.0.0',
    });
    expect(control.resolveConnect).toBeTypeOf('function');
    expect(settled).toBe(false);

    control.resolveConnect?.();
    await initialization;

    expect(mcpHostService.getConnection('cua-driver')).toMatchObject({
      status: 'connected',
      server: {
        status: 'connected',
        tools: [{ name: 'health_report' }],
      },
    });
  });
});
