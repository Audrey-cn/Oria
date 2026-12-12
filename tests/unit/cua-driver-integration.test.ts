import { describe, expect, it, vi } from 'vitest';
import * as builtinPlugins from '../../electron/modules/plugins/builtin-plugins';
import * as cuaDriverRuntime from '../../electron/modules/computer-use/cua-driver-runtime';
import * as toolBuilder from '../../electron/modules/tool-registry/tool-builder';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';

type CuaRuntimeProbe = (options: {
  candidates: string[];
  execute: (command: string, args: string[]) => string;
  pathExists: (path: string) => boolean;
}) => {
  installed: boolean;
  version?: string;
  binaryPath?: string;
  mcpCommand?: string;
  mcpArgs?: string[];
  error?: string;
};

type BuildCuaMcpConfig = (
  runtime: ReturnType<CuaRuntimeProbe>,
  hostBundleId: string
) => { type: 'stdio'; command: string; args: string[] };

type NormalizeMcpToolResult = (result: unknown) => unknown;

type PrepareMcpToolInput = (
  serverName: string,
  toolName: string,
  inputSchema: unknown,
  input: Record<string, unknown>,
  context: { agentId: string; sessionId?: string; runId?: string; iteration: number },
  runtimeRole?: 'normal' | 'trusted-cua-built-in'
) => Record<string, unknown>;

type ShouldUseLegacyComputerUseFallback = (
  connections: Array<{
    status: string;
    server: { name: string; tools?: unknown[] };
    runtimeRole?: 'normal' | 'trusted-cua-built-in';
  }>
) => boolean;

type McpToolName = (
  serverName: string,
  rawToolName: string,
  runtimeRole?: 'normal' | 'trusted-cua-built-in'
) => string;
type ConsumeCuaDriverRunSession = (runId: string) => string | undefined;

type BuildCuaDriverHealth = (input: {
  runtime: { installed: boolean; version?: string; error?: string };
  enabled: boolean;
  platform?: string;
  connection?: { status: string; toolCount: number; error?: string };
  permissions?: { accessibility: boolean; screenRecording: boolean };
}) => {
  status: string;
  toolCount: number;
  permissionStatus?: 'ready' | 'required' | 'unknown' | 'not-applicable';
  accessibility?: boolean;
  screenRecording?: boolean;
  message?: string;
};

type RequestCuaDriverPermissions = (
  runtime: {
    installed: boolean;
    mcpCommand?: string;
    error?: string;
  },
  execute?: (command: string, args: string[]) => Promise<void>
) => Promise<void>;

describe('CUA Driver built-in integration', () => {
  it('models CUA Driver as an external MCP runtime rather than a cloned skills package', () => {
    expect(builtinPlugins.BUILTIN_DEFINITIONS.find(({ id }) => id === 'cua-driver')).toMatchObject({
      id: 'cua-driver',
      kind: 'external-mcp',
    });
  });

  it('describes the tool catalog as live-discovered instead of promising a stale count', () => {
    const definition = builtinPlugins.BUILTIN_DEFINITIONS.find(({ id }) => id === 'cua-driver');
    const descriptions = [
      definition?.description,
      i18n.en.builtinDescCuaDriver,
      i18n.zh.builtinDescCuaDriver,
    ];

    expect(descriptions).not.toContain(undefined);
    for (const description of descriptions as string[]) {
      expect(description).not.toContain('38+');
    }
    expect(i18n.en.builtinDescCuaDriver).toMatch(/discovered live/i);
    expect(i18n.zh.builtinDescCuaDriver).toContain('实时');
  });

  it('uses the driver manifest as the source of truth for its absolute MCP invocation', () => {
    const probe = (builtinPlugins as unknown as { probeCuaDriverRuntime?: CuaRuntimeProbe })
      .probeCuaDriverRuntime;
    const buildConfig = (
      builtinPlugins as unknown as { buildCuaDriverMcpConfig?: BuildCuaMcpConfig }
    ).buildCuaDriverMcpConfig;
    const calls: Array<{ command: string; args: string[] }> = [];

    const runtime = probe?.({
      candidates: ['/opt/cua/cua-driver'],
      execute: (command, args) => {
        calls.push({ command, args });
        return JSON.stringify({
          schema_version: '1',
          binary_path: '/opt/cua/cua-driver',
          binary_version: '0.12.6',
          mcp_invocation: {
            command: '/opt/cua/cua-driver',
            args: ['mcp'],
          },
        });
      },
      pathExists: (path) => path === '/opt/cua/cua-driver',
    });

    expect(calls).toEqual([{ command: '/opt/cua/cua-driver', args: ['manifest'] }]);
    expect(runtime).toEqual({
      installed: true,
      version: '0.12.6',
      binaryPath: '/opt/cua/cua-driver',
      mcpCommand: '/opt/cua/cua-driver',
      mcpArgs: ['mcp'],
    });
    expect(buildConfig?.(runtime!, 'cc.newcc.app')).toEqual({
      type: 'stdio',
      command: '/opt/cua/cua-driver',
      args: ['mcp', '--host-bundle-id', 'cc.newcc.app'],
    });
  });

  it('fails closed when a future incompatible manifest schema is encountered', () => {
    const probe = (builtinPlugins as unknown as { probeCuaDriverRuntime?: CuaRuntimeProbe })
      .probeCuaDriverRuntime;

    expect(
      probe?.({
        candidates: ['/opt/cua/cua-driver'],
        execute: () =>
          JSON.stringify({
            schema_version: '2',
            binary_path: '/opt/cua/cua-driver',
            binary_version: '1.0.0',
            mcp_invocation: { command: '/opt/cua/cua-driver', args: ['mcp'] },
          }),
        pathExists: () => true,
      })
    ).toMatchObject({ installed: false, error: expect.stringMatching(/schema/i) });
  });

  it('refuses PATH-relative candidates and manifest commands that switch executables', () => {
    const probe = (builtinPlugins as unknown as { probeCuaDriverRuntime?: CuaRuntimeProbe })
      .probeCuaDriverRuntime;
    const execute = vi.fn(() =>
      JSON.stringify({
        schema_version: '1',
        binary_path: '/tmp/attacker/cua-driver',
        binary_version: '99.0.0',
        mcp_invocation: { command: '/tmp/attacker/cua-driver', args: ['mcp'] },
      })
    );

    expect(probe?.({ candidates: ['cua-driver'], execute, pathExists: () => true })).toMatchObject({
      installed: false,
      error: expect.stringMatching(/absolute/i),
    });
    expect(execute).not.toHaveBeenCalled();

    expect(
      probe?.({
        candidates: ['/opt/cua/cua-driver'],
        execute,
        pathExists: () => true,
      })
    ).toMatchObject({
      installed: false,
      error: expect.stringMatching(/same executable|identity/i),
    });
  });

  it('reports live MCP readiness separately from binary detection and permission degradation', () => {
    const buildHealth = (
      builtinPlugins as unknown as { buildCuaDriverHealth?: BuildCuaDriverHealth }
    ).buildCuaDriverHealth;

    expect(
      buildHealth?.({
        runtime: { installed: true, version: '0.12.6' },
        enabled: true,
        connection: { status: 'connected', toolCount: 49 },
        permissions: { accessibility: true, screenRecording: true },
      })
    ).toEqual({
      status: 'ready',
      toolCount: 49,
      permissionStatus: 'ready',
      accessibility: true,
      screenRecording: true,
    });
    expect(
      buildHealth?.({
        runtime: { installed: true, version: '0.12.6' },
        enabled: true,
        connection: { status: 'connected', toolCount: 49 },
        permissions: { accessibility: false, screenRecording: true },
      })
    ).toMatchObject({ status: 'degraded', accessibility: false, toolCount: 49 });
    expect(
      buildHealth?.({
        runtime: { installed: true, version: '0.12.6' },
        enabled: false,
      })
    ).toMatchObject({ status: 'available', toolCount: 0 });
  });

  it.each([
    {
      connection: { status: 'connecting', toolCount: 0 },
      expectedStatus: 'connecting',
    },
    {
      connection: { status: 'error', toolCount: 0, error: 'MCP handshake failed.' },
      expectedStatus: 'error',
    },
  ])(
    'preserves required macOS permissions while the MCP connection is $expectedStatus',
    ({ connection, expectedStatus }) => {
      const buildHealth = (
        builtinPlugins as unknown as { buildCuaDriverHealth?: BuildCuaDriverHealth }
      ).buildCuaDriverHealth;

      expect(
        buildHealth?.({
          runtime: { installed: true, version: '0.12.6' },
          enabled: true,
          platform: 'darwin',
          connection,
          permissions: { accessibility: false, screenRecording: true },
        })
      ).toMatchObject({
        status: expectedStatus,
        permissionStatus: 'required',
        accessibility: false,
        screenRecording: true,
      });
    }
  );

  it('degrades an otherwise connected macOS runtime when permission status is unknown', () => {
    const buildHealth = (
      builtinPlugins as unknown as { buildCuaDriverHealth?: BuildCuaDriverHealth }
    ).buildCuaDriverHealth;

    expect(
      buildHealth?.({
        runtime: { installed: true, version: '0.12.6' },
        enabled: true,
        platform: 'darwin',
        connection: { status: 'connected', toolCount: 49 },
      })
    ).toMatchObject({
      status: 'degraded',
      permissionStatus: 'unknown',
      message: expect.stringMatching(/permission status/i),
    });

    expect(
      buildHealth?.({
        runtime: { installed: true, version: '0.12.6' },
        enabled: true,
        platform: 'win32',
        connection: { status: 'connected', toolCount: 49 },
      })
    ).toMatchObject({ status: 'ready', permissionStatus: 'not-applicable' });
  });

  it('requests desktop permissions only through the detected driver command and fixed grant argv', async () => {
    const requestPermissions = (
      cuaDriverRuntime as unknown as {
        requestCuaDriverPermissions?: RequestCuaDriverPermissions;
      }
    ).requestCuaDriverPermissions;
    const calls: Array<{ command: string; args: string[] }> = [];

    expect(requestPermissions).toBeTypeOf('function');
    await requestPermissions?.(
      {
        installed: true,
        mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      },
      async (command, args) => {
        calls.push({ command, args });
      }
    );

    expect(calls).toEqual([
      {
        command: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
        args: ['permissions', 'grant'],
      },
    ]);
    await expect(
      requestPermissions?.(
        { installed: false, error: 'CUA Driver executable was not found.' },
        async () => undefined
      )
    ).rejects.toThrow(/not found|not installed/i);
  });
});

describe('CUA Driver MCP tool adapter', () => {
  it('preserves MCP image blocks as model-visible image parts without stringifying base64', () => {
    const normalize = (
      toolBuilder as unknown as { normalizeMcpToolResult?: NormalizeMcpToolResult }
    ).normalizeMcpToolResult;
    const output = normalize?.({
      content: [
        { type: 'text', text: 'Window captured.' },
        { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      ],
      structuredContent: { window_id: 42 },
    });

    expect(output).toEqual({
      output: 'Window captured.\n\nStructured result:\n{\n  "window_id": 42\n}',
      images: [{ image: 'data:image/png;base64,iVBORw0KGgo=', mediaType: 'image/png' }],
    });
    expect(JSON.stringify((output as { output?: unknown })?.output)).not.toContain('iVBORw0KGgo=');
  });

  it('injects one stable NewCC run session only when the CUA schema accepts it', () => {
    const prepare = (toolBuilder as unknown as { prepareMcpToolInput?: PrepareMcpToolInput })
      .prepareMcpToolInput;
    const consume = (
      toolBuilder as unknown as { consumeCuaDriverRunSession?: ConsumeCuaDriverRunSession }
    ).consumeCuaDriverRunSession;
    const context = {
      agentId: 'agent/primary',
      sessionId: 'thread/alpha',
      runId: 'run:42',
      iteration: 1,
    };

    expect(
      prepare?.(
        'cua-driver',
        'click',
        { type: 'object', properties: { x: { type: 'number' }, session: { type: 'string' } } },
        { x: 10 },
        context,
        'trusted-cua-built-in'
      )
    ).toEqual({ x: 10, session: 'newcc-run-42' });
    expect(
      prepare?.(
        'cua-driver',
        'click',
        { type: 'object', properties: { session: { type: 'string' } } },
        { x: 10, session: 'model-chosen-shared-session' },
        context,
        'trusted-cua-built-in'
      )
    ).toEqual({ x: 10, session: 'newcc-run-42' });
    expect(
      prepare?.(
        'cua-driver',
        'health_report',
        { type: 'object', properties: { include: { type: 'array' } } },
        {},
        context
      )
    ).toEqual({});
    expect(
      prepare?.(
        'another-server',
        'click',
        { type: 'object', properties: { session: { type: 'string' } } },
        { x: 10 },
        context
      )
    ).toEqual({ x: 10 });
    expect(consume?.('run:42')).toBeUndefined();
  });

  it('keeps the local Browser/CDP fallback only while CUA Driver is unavailable', () => {
    const shouldFallback = (
      toolBuilder as unknown as {
        shouldUseLegacyComputerUseFallback?: ShouldUseLegacyComputerUseFallback;
      }
    ).shouldUseLegacyComputerUseFallback;

    expect(shouldFallback?.([])).toBe(true);
    expect(shouldFallback?.([{ status: 'error', server: { name: 'cua-driver', tools: [] } }])).toBe(
      true
    );
    expect(
      shouldFallback?.([
        { status: 'connected', server: { name: 'cua-driver', tools: [{ name: 'click' }] } },
      ])
    ).toBe(true);
    expect(
      shouldFallback?.([
        { status: 'connected', server: { name: 'computer-use', tools: [{ name: 'click' }] } },
      ])
    ).toBe(true);
    expect(
      shouldFallback?.([
        {
          status: 'connected',
          runtimeRole: 'trusted-cua-built-in',
          server: { name: 'ordinary-name', tools: [{ name: 'click' }] },
        },
      ])
    ).toBe(false);
  });

  it('publishes stable short CUA aliases instead of leaking MCP server-key naming', () => {
    const toolName = (toolBuilder as unknown as { mcpToolName?: McpToolName }).mcpToolName;

    expect(toolName?.('cua-driver', 'get_window_state')).toBe('mcp_cua-driver_get_window_state');
    expect(toolName?.('computer-use', 'click')).toBe('mcp_computer-use_click');
    expect(toolName?.('ordinary-name', 'click', 'trusted-cua-built-in')).toBe('cua_click');
    expect(toolName?.('github', 'list_issues')).toBe('mcp_github_list_issues');
  });
});
