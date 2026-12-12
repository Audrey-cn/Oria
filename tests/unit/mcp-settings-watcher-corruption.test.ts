import { afterEach, describe, expect, it, vi } from 'vitest';

const watcherHarness = vi.hoisted(() => ({
  settings: JSON.stringify({
    mcpServers: {
      'server-a': { type: 'stdio', command: 'node', disabled: true },
    },
  }),
  listeners: new Map<string, () => void>(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
}));

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn(() => true),
    readFileSync: vi.fn(() => watcherHarness.settings),
    writeFileSync: watcherHarness.writeFileSync,
    mkdirSync: vi.fn(),
    renameSync: watcherHarness.renameSync,
    chmodSync: vi.fn(),
    unlinkSync: vi.fn(),
  },
}));

vi.mock('@electron/modules/mcp/settings-store', () => {
  class McpSettingsReadError extends Error {
    constructor(
      readonly settingsPath: string,
      detail: string
    ) {
      super(detail);
    }
  }
  const read = () => {
    try {
      return JSON.parse(watcherHarness.settings) as { mcpServers: Record<string, unknown> };
    } catch (error) {
      throw new McpSettingsReadError(
        '/tmp/newcc-test/mcp-settings.json',
        error instanceof Error ? error.message : String(error)
      );
    }
  };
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
      watcherHarness.settings = JSON.stringify(next);
      return next;
    },
  };
});

vi.mock('chokidar', () => {
  const watcher = {
    on: vi.fn((event: string, listener: () => void) => {
      watcherHarness.listeners.set(event, listener);
      return watcher;
    }),
    close: vi.fn(async () => undefined),
  };
  return { watch: vi.fn(() => watcher) };
});

vi.mock('@modelcontextprotocol/client', () => ({
  Client: class {},
  SdkError: Error,
  SdkErrorCode: { RequestTimeout: 'REQUEST_TIMEOUT' },
  SSEClientTransport: class {},
  StreamableHTTPClientTransport: class {},
}));

vi.mock('@modelcontextprotocol/client/stdio', () => ({
  StdioClientTransport: class {},
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

describe('MCP settings watcher corruption handling', () => {
  afterEach(async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.shutdown();
  });

  it('keeps the live registry unchanged when a watched settings file becomes malformed', async () => {
    const { mcpHostService } = await import('@electron/modules/mcp/service');
    await mcpHostService.initialize();
    expect(mcpHostService.getConnection('server-a')).toBeDefined();
    watcherHarness.writeFileSync.mockClear();
    watcherHarness.renameSync.mockClear();

    watcherHarness.settings = '{"mcpServers":';
    watcherHarness.listeners.get('change')?.();
    for (let index = 0; index < 5; index += 1) await Promise.resolve();

    expect(mcpHostService.getConnection('server-a')).toBeDefined();
    expect(watcherHarness.writeFileSync).not.toHaveBeenCalled();
    expect(watcherHarness.renameSync).not.toHaveBeenCalled();

    watcherHarness.settings = JSON.stringify({
      mcpServers: {
        'server-a': {
          type: 'stdio',
          command: 'node',
          args: ['recovered.mjs'],
          disabled: true,
        },
      },
    });
    watcherHarness.listeners.get('change')?.();
    await vi.waitFor(() => {
      expect(mcpHostService.getConnection('server-a')?.server.config).toMatchObject({
        args: ['recovered.mjs'],
      });
    });
  });
});
