import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTool } from '@oria/agent-core';

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: class BrowserWindow {},
}));

import {
  OwnerToolNameCollisionError,
  ToolRegistryService,
} from '@electron/modules/tool-registry/service';
import { mcpHostService } from '@electron/modules/mcp/service';

function tool(name: string): AgentTool {
  return {
    name,
    description: 'fixture',
    inputSchema: { type: 'object', properties: {} },
    execute: vi.fn(async () => 'ok'),
  } as AgentTool;
}

function service(): ToolRegistryService {
  return new ToolRegistryService({
    buildBrowserTools: () => [],
    buildComputerUseTools: () => [],
  });
}

describe('ToolRegistryService global name uniqueness', () => {
  it('rejects an owner proposal that collides with a core tool', async () => {
    const registry = service();
    const [core] = await registry.createTools(tmpdir());
    expect(core).toBeDefined();

    expect(() => registry.registerOwnerTools(1, [tool(core!.name)])).toThrow(
      OwnerToolNameCollisionError
    );
    expect(
      (await registry.createTools(tmpdir())).filter((candidate) => candidate.name === core!.name)
    ).toHaveLength(1);
  });

  it('rejects an owner proposal that collides with a plugin tool', () => {
    const registry = service();
    registry.setPluginCapabilities([
      {
        pluginId: 'fixture',
        pluginName: 'Fixture',
        enabled: true,
        permissions: [],
        tools: ['search'],
        skills: [],
        commands: [],
      },
    ]);

    expect(() => registry.registerOwnerTools(2, [tool('plugin_fixture_search')])).toThrow(
      OwnerToolNameCollisionError
    );
  });

  it('rejects the exact normalized collision produced by a user MCP binding', () => {
    const registry = service();
    const serverName = 'connector_bce2fd4d7fc1d7632b04';
    vi.spyOn(mcpHostService, 'getUserToolBindings').mockReturnValueOnce([
      {
        observation: { displayName: serverName, role: 'normal' },
        tool: { name: 'search', inputSchema: { type: 'object' } },
        lease: {},
      } as never,
    ]);

    expect(() => registry.registerOwnerTools(6, [tool(`mcp_${serverName}_search`)])).toThrow(
      OwnerToolNameCollisionError
    );
  });

  it('atomically removes both owner registrations on a cross-owner collision', async () => {
    const registry = service();
    registry.registerOwnerTools(3, [tool('owner_unique_fixture')]);

    expect(() => registry.registerOwnerTools(4, [tool('owner_unique_fixture')])).toThrowError(
      expect.objectContaining({ conflictingOwnerGenerations: [3, 4] })
    );
    expect(
      (await registry.createTools(tmpdir())).some(
        (candidate) => candidate.name === 'owner_unique_fixture'
      )
    ).toBe(false);
  });

  it('rejects duplicate names within one owner proposal', async () => {
    const registry = service();

    expect(() =>
      registry.registerOwnerTools(5, [
        tool('owner_duplicate_fixture'),
        tool('owner_duplicate_fixture'),
      ])
    ).toThrow(OwnerToolNameCollisionError);
    expect(
      (await registry.createTools(tmpdir())).some(
        (candidate) => candidate.name === 'owner_duplicate_fixture'
      )
    ).toBe(false);
  });
});
