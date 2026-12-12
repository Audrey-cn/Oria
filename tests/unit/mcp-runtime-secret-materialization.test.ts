import { describe, expect, it, vi } from 'vitest';
import { McpRuntimeRegistry } from '../../electron/modules/mcp/runtime-registry';
import type { McpServerConfig } from '../../electron/modules/mcp/types';

function client() {
  return {
    close: vi.fn(async () => undefined),
    connect: vi.fn(async () => undefined),
    request: vi.fn(async () => ({ tools: [] })),
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as ((error: Error) => void) | undefined,
  };
}

describe('MCP runtime secret materialization', () => {
  it('keeps the persisted descriptor in observations and resolves only for transport creation', async () => {
    const transportConfigs: McpServerConfig[] = [];
    const persisted: McpServerConfig = {
      type: 'stdio',
      command: 'npx',
      args: ['server.mjs'],
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    };
    const registry = new McpRuntimeRegistry({
      createClient: client,
      resolveTransportConfig: vi.fn(async (_key, config) => ({
        ...config,
        credentials: undefined,
        env: { TOKEN: 'runtime-only-secret' },
      })),
      createTransport: (config) => {
        transportConfigs.push(structuredClone(config));
        return { close: vi.fn(async () => undefined) } as never;
      },
    });
    const key = { sourceKind: 'user-settings' as const, sourceId: 'secure' };

    await registry.upsert(key, persisted);
    await registry.connect(key);

    expect(transportConfigs).toEqual([
      {
        type: 'stdio',
        command: 'npx',
        args: ['server.mjs'],
        env: { TOKEN: 'runtime-only-secret' },
      },
    ]);
    expect(registry.observe(key)?.connection.server.config).toEqual(persisted);
    await registry.shutdown();
  });

  it('publishes a sanitized error and never creates a transport when resolution fails', async () => {
    const createTransport = vi.fn();
    const registry = new McpRuntimeRegistry({
      createClient: client,
      resolveTransportConfig: vi.fn(async () => {
        throw new Error('decrypt failed for ref 1111 and secret TOP-SECRET');
      }),
      createTransport,
    });
    const key = { sourceKind: 'user-settings' as const, sourceId: 'broken' };

    await registry.upsert(key, {
      type: 'stdio',
      command: 'npx',
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    });
    await registry.connect(key);

    expect(createTransport).not.toHaveBeenCalled();
    expect(registry.observe(key)?.connectionState).toBe('error');
    expect(registry.observe(key)?.connection.server.error).toBe(
      'MCP credentials are unavailable from secure storage.'
    );
    await registry.shutdown();
  });
});
