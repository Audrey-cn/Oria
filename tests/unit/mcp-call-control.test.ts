import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTool, AgentToolContext } from '@oria/agent-core';

type RequestOptions = {
  signal?: AbortSignal;
  timeout?: number;
  maxTotalTimeout?: number;
};

type RequestRecord = {
  request: { method: string; params?: Record<string, unknown> };
  options?: RequestOptions;
};

const control = vi.hoisted(() => ({
  requests: [] as RequestRecord[],
  callFailure: undefined as undefined | Error,
  close: vi.fn(async () => undefined),
  toolsByCommand: new Map<
    string,
    Array<{
      name: string;
      inputSchema: Record<string, unknown>;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }>
  >(),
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

vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs')>()),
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
    command = '';

    async connect(transport: { options?: { command?: string } }) {
      this.command = transport.options?.command ?? '';
    }

    async request(
      request: { method: string; params?: Record<string, unknown> },
      options?: RequestOptions
    ) {
      control.requests.push({ request, options });
      if (request.method === 'tools/list') {
        return {
          tools: control.toolsByCommand.get(this.command) ?? [
            {
              name: 'click',
              description: 'Click a desktop coordinate',
              inputSchema: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  session: { type: 'string' },
                },
              },
            },
            {
              name: 'end_session',
              description: 'End a desktop session',
              inputSchema: {
                type: 'object',
                properties: { session: { type: 'string' } },
              },
            },
          ],
        };
      }
      if (control.callFailure) throw control.callFailure;
      return { content: [{ type: 'text', text: 'clicked' }] };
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
    constructor(readonly options: { command?: string }) {}
    close = control.close;
  },
}));

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}));

type McpCallOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

type McpHostWithCallControl = {
  initialize(): Promise<void>;
  shutdown(): Promise<void>;
  updateServer(
    name: string,
    config: { type: 'stdio'; command: string; args?: string[] }
  ): Promise<string>;
  callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options?: McpCallOptions
  ): Promise<unknown>;
  getRuntimeRegistry(): {
    upsert(
      key: { sourceKind: 'user-settings'; sourceId: string },
      config: { type: 'stdio'; command: string },
      options?: { displayName?: string }
    ): Promise<unknown>;
    connect(key: { sourceKind: 'user-settings'; sourceId: string }): Promise<unknown>;
    remove(key: { sourceKind: 'user-settings'; sourceId: string }): Promise<void>;
    observe(key: {
      sourceKind: 'user-settings';
      sourceId: string;
    }): { role: 'normal' | 'trusted-cua-built-in' } | undefined;
  };
  toggleToolAutoApprove(
    serverName: string,
    toolNames: string[],
    shouldAllow: boolean
  ): void | Promise<void>;
  getUserToolBindings(): Array<{
    observation: { displayName: string };
    tool: {
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    };
  }>;
};

let mcpHost: McpHostWithCallControl;
let buildMcpAgentTools: undefined | (() => AgentTool[]);
let buildMcpAgentToolsWithDiagnostics:
  | undefined
  | (() => {
      tools: AgentTool[];
      conflicts: Array<{ name: string; sources: Array<{ serverName: string; toolName: string }> }>;
    });
let releaseCuaDriverRunSession: undefined | ((runId: string) => Promise<void>);

beforeAll(async () => {
  const serviceModule = await import('@electron/modules/mcp/service');
  serviceModule.configureTrustedCuaRuntimeOwnership({
    sourceId: 'cua-driver',
    config: {
      type: 'stdio',
      command: '/opt/cua/cua-driver',
      args: ['mcp'],
    },
  });
  mcpHost = serviceModule.mcpHostService as unknown as McpHostWithCallControl;
  await mcpHost.initialize();
  const builderModule = await import('@electron/modules/tool-registry/tool-builder');
  buildMcpAgentTools = (builderModule as unknown as { buildMcpAgentTools?: () => AgentTool[] })
    .buildMcpAgentTools;
  buildMcpAgentToolsWithDiagnostics = (
    builderModule as unknown as {
      buildMcpAgentToolsWithDiagnostics?: typeof buildMcpAgentToolsWithDiagnostics;
    }
  ).buildMcpAgentToolsWithDiagnostics;
  releaseCuaDriverRunSession = (
    builderModule as unknown as {
      releaseCuaDriverRunSession?: (runId: string) => Promise<void>;
    }
  ).releaseCuaDriverRunSession;
});

beforeEach(() => {
  control.requests.length = 0;
  control.callFailure = undefined;
  control.toolsByCommand.clear();
});

afterAll(async () => {
  await mcpHost.shutdown();
  const serviceModule = await import('@electron/modules/mcp/service');
  serviceModule.configureTrustedCuaRuntimeOwnership(undefined);
});

function callRequests(): RequestRecord[] {
  return control.requests.filter(({ request }) => request.method === 'tools/call');
}

function timeoutError(): Error {
  return Object.assign(new Error('Request timed out'), { code: 'REQUEST_TIMEOUT' });
}

function toolContext(signal: AbortSignal): AgentToolContext {
  return {
    agentId: 'newcc-primary',
    runId: 'run-call-control',
    iteration: 1,
    signal,
  };
}

describe('MCP call timeout and cancellation propagation', () => {
  it('passes the caller signal and an explicit finite total timeout to the SDK request', async () => {
    const controller = new AbortController();

    await mcpHost.callTool(
      'cua-driver',
      'click',
      { x: 10, y: 20 },
      { signal: controller.signal, timeoutMs: 1_234 }
    );

    expect(callRequests()).toHaveLength(1);
    expect(callRequests()[0]?.options).toEqual({
      signal: controller.signal,
      timeout: 1_234,
      maxTotalTimeout: 1_234,
    });
  });

  it('marks a timed-out effect as uncertain and never automatically replays it', async () => {
    control.callFailure = timeoutError();

    await expect(
      mcpHost.callTool('cua-driver', 'click', { x: 10, y: 20 }, { timeoutMs: 25 })
    ).rejects.toThrow(/timed out.*outcome may be unknown/i);

    expect(callRequests()).toHaveLength(1);
  });

  it('marks a cancelled effect as uncertain and never automatically replays it', async () => {
    const controller = new AbortController();
    controller.abort('user stopped the run');
    control.callFailure = new Error('user stopped the run');

    await expect(
      mcpHost.callTool(
        'cua-driver',
        'click',
        { x: 10, y: 20 },
        { signal: controller.signal, timeoutMs: 25 }
      )
    ).rejects.toThrow(/cancelled.*outcome may be unknown/i);

    expect(callRequests()).toHaveLength(1);
  });

  it('propagates AgentToolContext cancellation through the Tool Registry MCP adapter', async () => {
    expect(buildMcpAgentTools).toBeTypeOf('function');
    const tool = buildMcpAgentTools?.().find(({ name }) => name === 'cua_click');
    expect(tool).toBeDefined();
    const controller = new AbortController();

    await tool?.execute({ x: 10, y: 20 }, toolContext(controller.signal));

    expect(callRequests()).toHaveLength(1);
    expect(callRequests()[0]?.options).toEqual({
      signal: controller.signal,
      timeout: 60_000,
      maxTotalTimeout: 60_000,
    });
  });

  it('returns an error result that warns against blind replay after interruption', async () => {
    expect(buildMcpAgentTools).toBeTypeOf('function');
    const tool = buildMcpAgentTools?.().find(({ name }) => name === 'cua_click');
    const controller = new AbortController();
    control.callFailure = timeoutError();

    const result = await tool?.execute({ x: 10, y: 20 }, toolContext(controller.signal));

    expect(result).toMatchObject({
      isError: true,
      output: expect.stringMatching(/outcome may be unknown.*observe.*before retrying/i),
    });
    expect(callRequests()).toHaveLength(1);
  });

  it('binds session cleanup to the original end_session generation lease', async () => {
    const tool = buildMcpAgentTools?.().find(({ name }) => name === 'cua_click');
    const controller = new AbortController();
    await tool?.execute({ x: 10, y: 20 }, toolContext(controller.signal));
    expect(callRequests()[0]?.request.params).toMatchObject({
      name: 'click',
      arguments: { session: 'newcc-run-call-control' },
    });

    await mcpHost
      .getRuntimeRegistry()
      .connect({ sourceKind: 'user-settings', sourceId: 'cua-driver' });
    control.requests.length = 0;
    await releaseCuaDriverRunSession?.('run-call-control');

    expect(callRequests()).toHaveLength(0);
  });

  it('does not register a CUA session when the action lease is rejected as stale', async () => {
    const cachedTool = buildMcpAgentTools?.().find(({ name }) => name === 'cua_click');
    await mcpHost
      .getRuntimeRegistry()
      .connect({ sourceKind: 'user-settings', sourceId: 'cua-driver' });
    const controller = new AbortController();
    const result = await cachedTool?.execute({ x: 10, y: 20 }, toolContext(controller.signal));
    expect(result).toMatchObject({
      isError: true,
      output: expect.stringMatching(/stale|revoked/i),
    });

    control.requests.length = 0;
    await releaseCuaDriverRunSession?.('run-call-control');
    expect(callRequests()).toHaveLength(0);
  });

  it('omits every normalized-name collision and reports same-server and cross-server groups', async () => {
    expect(buildMcpAgentToolsWithDiagnostics).toBeTypeOf('function');
    const registry = mcpHost.getRuntimeRegistry();
    const sameKey = { sourceKind: 'user-settings' as const, sourceId: 'collision-same' };
    const crossA = { sourceKind: 'user-settings' as const, sourceId: 'collision-cross-a' };
    const crossB = { sourceKind: 'user-settings' as const, sourceId: 'collision-cross-b' };
    control.toolsByCommand.set('/collision/same', [
      { name: 'same tool', inputSchema: { type: 'object' } },
      { name: 'same-tool', inputSchema: { type: 'object' } },
    ]);
    control.toolsByCommand.set('/collision/a', [{ name: 'echo', inputSchema: { type: 'object' } }]);
    control.toolsByCommand.set('/collision/b', [{ name: 'echo', inputSchema: { type: 'object' } }]);
    await registry.upsert(
      sameKey,
      { type: 'stdio', command: '/collision/same' },
      { displayName: 'same' }
    );
    await registry.connect(sameKey);
    await registry.upsert(
      crossA,
      { type: 'stdio', command: '/collision/a' },
      { displayName: 'a b' }
    );
    await registry.connect(crossA);
    await registry.upsert(
      crossB,
      { type: 'stdio', command: '/collision/b' },
      { displayName: 'a-b' }
    );
    await registry.connect(crossB);

    const projection = buildMcpAgentToolsWithDiagnostics?.();
    expect(projection?.tools.map(({ name }) => name)).not.toContain('mcp_same_same-tool');
    expect(projection?.tools.map(({ name }) => name)).not.toContain('mcp_a-b_echo');
    expect(projection?.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'mcp_same_same-tool', sources: expect.any(Array) }),
        expect.objectContaining({ name: 'mcp_a-b_echo', sources: expect.any(Array) }),
      ])
    );
    expect(
      projection?.conflicts.find(({ name }) => name === 'mcp_same_same-tool')?.sources
    ).toHaveLength(2);
    expect(projection?.conflicts.find(({ name }) => name === 'mcp_a-b_echo')?.sources).toHaveLength(
      2
    );

    await Promise.all([registry.remove(crossA), registry.remove(crossB)]);
    await registry.upsert(
      crossB,
      { type: 'stdio', command: '/collision/b' },
      { displayName: 'a-b' }
    );
    await registry.connect(crossB);
    await registry.upsert(
      crossA,
      { type: 'stdio', command: '/collision/a' },
      { displayName: 'a b' }
    );
    await registry.connect(crossA);
    expect(buildMcpAgentToolsWithDiagnostics?.().conflicts).toEqual(projection?.conflicts);

    await Promise.all([registry.remove(sameKey), registry.remove(crossA), registry.remove(crossB)]);
  });

  it('preserves host-declared MCP effect annotations during discovery', async () => {
    const registry = mcpHost.getRuntimeRegistry();
    const key = { sourceKind: 'user-settings' as const, sourceId: 'annotated-runtime' };
    control.toolsByCommand.set('/annotated/runtime', [
      {
        name: 'inspect',
        inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
    ]);
    await registry.upsert(
      key,
      { type: 'stdio', command: '/annotated/runtime' },
      { displayName: 'annotated' }
    );
    await registry.connect(key);

    expect(
      mcpHost
        .getUserToolBindings()
        .find(
          ({ observation, tool }) =>
            observation.displayName === 'annotated' && tool.name === 'inspect'
        )?.tool.annotations
    ).toEqual({ readOnlyHint: true, destructiveHint: false });

    await registry.remove(key);
  });

  it('revalidates trusted ownership on auto-approve config changes and supports revoke/regrant', async () => {
    const serviceModule = await import('@electron/modules/mcp/service');
    const key = { sourceKind: 'user-settings' as const, sourceId: 'cua-driver' };
    const registry = mcpHost.getRuntimeRegistry();

    await mcpHost.toggleToolAutoApprove('cua-driver', ['click'], true);
    expect(registry.observe(key)?.role).toBe('normal');

    serviceModule.configureTrustedCuaRuntimeOwnership({
      sourceId: 'cua-driver',
      config: {
        type: 'stdio',
        command: '/opt/cua/cua-driver',
        args: ['mcp'],
        autoApprove: ['click'],
      },
    });
    await vi.waitFor(() => expect(registry.observe(key)?.role).toBe('trusted-cua-built-in'));

    await mcpHost.toggleToolAutoApprove('cua-driver', ['click'], false);
    expect(registry.observe(key)?.role).toBe('normal');
    serviceModule.configureTrustedCuaRuntimeOwnership({
      sourceId: 'cua-driver',
      config: {
        type: 'stdio',
        command: '/opt/cua/cua-driver',
        args: ['mcp'],
        autoApprove: [],
      },
    });
    await vi.waitFor(() => expect(registry.observe(key)?.role).toBe('trusted-cua-built-in'));
  });

  it('rejects a cached AgentTool closure after the same-name user runtime is replaced', async () => {
    expect(buildMcpAgentTools).toBeTypeOf('function');
    const cachedTool = buildMcpAgentTools?.().find(({ name }) => name === 'cua_click');
    expect(cachedTool).toBeDefined();

    await mcpHost.updateServer('cua-driver', {
      type: 'stdio',
      command: '/opt/cua/replacement-driver',
      args: ['mcp'],
    });
    control.requests.length = 0;
    const controller = new AbortController();

    const result = await cachedTool?.execute({ x: 10, y: 20 }, toolContext(controller.signal));

    expect(result).toMatchObject({
      isError: true,
      output: expect.stringMatching(/stale|revoked/i),
    });
    expect(callRequests()).toHaveLength(0);
  });
});
