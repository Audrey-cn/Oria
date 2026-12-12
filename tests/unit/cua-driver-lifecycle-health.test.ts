import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  trustedConnection: undefined as
    | {
        status: string;
        server: { name: string; tools: unknown[]; error?: string };
      }
    | undefined,
  connection: {
    status: 'error',
    server: {
      name: 'cua-driver',
      tools: [] as unknown[],
      error: 'MCP handshake failed.',
    },
  },
  permissions: { accessibility: false, screenRecording: true } as
    { accessibility: boolean; screenRecording: boolean } | undefined,
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/newcc-cua-lifecycle-health',
    getAppPath: () => '/tmp/newcc-cua-lifecycle-health/app',
    isPackaged: false,
  },
}));

vi.mock('../../electron/modules/plugins/builtin-plugins', () => ({
  configuredCuaDriverRuntime: () => ({
    installed: true,
    trusted: true,
    provenance: 'verified-release',
    version: '0.12.6',
    binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
    mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
    mcpArgs: ['mcp'],
  }),
  listBuiltinPlugins: () => [
    {
      id: 'cua-driver',
      name: 'CUA Driver',
      description: 'Third-party Computer Use runtime.',
      kind: 'external-mcp',
      enabled: true,
      status: 'available',
      installed: true,
      installable: true,
      installationSource: 'verified-release',
      version: '0.12.6',
      canUpdate: true,
      path: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
    },
  ],
}));

vi.mock('../../electron/modules/mcp', () => ({
  mcpHostService: {
    getConnection: () => harness.connection,
    getTrustedCuaConnection: () => harness.trustedConnection,
  },
}));

vi.mock('../../electron/modules/computer-use/cua-driver-runtime', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../electron/modules/computer-use/cua-driver-runtime')>();
  return {
    ...original,
    getCuaDriverRuntime: () => ({
      installed: true,
      version: '0.12.6',
      binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      mcpArgs: ['mcp'],
    }),
    getCuaDriverPermissionStatus: () => harness.permissions,
  };
});

import { lifecycleMethods } from '../../electron/modules/plugins/plugin-lifecycle';

describe('CUA Driver lifecycle health', () => {
  beforeEach(() => {
    harness.connection = {
      status: 'error',
      server: { name: 'cua-driver', tools: [], error: 'MCP handshake failed.' },
    };
    harness.permissions = { accessibility: false, screenRecording: true };
    harness.trustedConnection = harness.connection;
  });

  it('keeps permission recovery data when the live MCP connection is in error', async () => {
    const cuaDriver = (await lifecycleMethods.listBuiltin()).find(
      (plugin) => plugin.id === 'cua-driver'
    );

    expect(cuaDriver?.runtimeHealth).toMatchObject({
      status: 'error',
      permissionStatus: 'required',
      accessibility: false,
      screenRecording: true,
      message: 'MCP handshake failed.',
    });
  });

  it('reports an ordinary same-name connection as external without trusting it', async () => {
    harness.trustedConnection = undefined;
    harness.connection = {
      status: 'connected',
      server: { name: 'cua-driver', tools: [{ name: 'health_report' }] },
    };

    const cuaDriver = (await lifecycleMethods.listBuiltin()).find(
      (plugin) => plugin.id === 'cua-driver'
    );

    expect(cuaDriver?.runtimeHealth).toMatchObject({
      status: 'external',
      permissionStatus: 'required',
      toolCount: 1,
    });
  });
});
