import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import type { ToolCapability } from '@electron/modules/tool-registry/types';
import * as toolBuilder from '@electron/modules/tool-registry/tool-builder';

const builderPath = 'electron/modules/tool-registry/tool-builder.ts';
const servicePath = 'electron/modules/tool-registry/service.ts';
const compositionPath = 'electron/app/tool-builder-composition.ts';

const toolContext: AgentToolContext = {
  agentId: 'test-agent',
  sessionId: 'test-session',
  iteration: 1,
};

describe('ToolBuilderPorts boundary', () => {
  it.each(['core', 'plugin', 'user MCP', 'cross-owner'])(
    'omits both ambiguous definitions when an owner tool collides with %s tools',
    (source) => {
      const makeNamedTool = (name: string) =>
        ({
          name,
          description: source,
          inputSchema: { type: 'object', properties: {} },
          execute: vi.fn(),
        }) as unknown as AgentTool;
      const ambiguous = 'mcp_connector_collision_search';
      const result = toolBuilder.omitAmbiguousTools([
        makeNamedTool(ambiguous),
        makeNamedTool('safe_tool'),
        makeNamedTool(ambiguous),
      ]);

      expect(result.tools.map((tool) => tool.name)).toEqual(['safe_tool']);
      expect([...result.duplicateNames]).toEqual([ambiguous]);
    }
  );

  it('omits every duplicate within one owner proposal', () => {
    const tools = ['same_name', 'same_name'].map(
      (name) =>
        ({
          name,
          description: 'owner',
          inputSchema: { type: 'object', properties: {} },
          execute: vi.fn(),
        }) as unknown as AgentTool
    );

    expect(toolBuilder.omitAmbiguousTools(tools)).toEqual({
      tools: [],
      duplicateNames: new Set(['same_name']),
    });
  });

  it('keeps concrete Electron runtimes out of the neutral tool builder', () => {
    const source = readFileSync(builderPath, 'utf8');

    expect(source).not.toMatch(/['"]\.\.\/automations\/service['"]/);
    expect(source).not.toMatch(/['"]\.\.\/agent-bridge\/kernel\/native-kernel-adapter['"]/);
    expect(source).not.toMatch(/['"]\.\/service['"]/);
    expect(source).not.toMatch(/['"]\.\.\/agent-bridge\/sub-agent\/coordinator['"]/);
    expect(source).toContain('toolBuilderPorts: ToolBuilderPorts');
  });

  it('binds concrete runtimes once from the Electron app composition layer', () => {
    expect(existsSync(compositionPath)).toBe(true);
    if (!existsSync(compositionPath)) return;

    const composition = readFileSync(compositionPath, 'utf8');
    const lifecycle = readFileSync('electron/app/lifecycle.ts', 'utf8');
    const service = readFileSync(servicePath, 'utf8');

    expect(composition).toContain('../modules/automations/service');
    expect(composition).toContain('../modules/agent-bridge/kernel/native-kernel-adapter');
    expect(composition).toContain('../modules/agent-bridge/sub-agent/coordinator');
    expect(composition).toContain('toolRegistryService.executePluginTool');
    expect(composition).not.toContain('delegationHostPromise');
    expect(lifecycle).toContain('configureToolBuilderPorts');
    expect(service).toContain('setToolBuilderPorts');
  });

  it('executes generated plugin tools only through the injected executor', async () => {
    type BuildPluginAgentTools = (
      capabilities: Map<string, ToolCapability>,
      executePluginTool: (
        pluginId: string,
        toolName: string,
        input: Record<string, unknown>,
        context: AgentToolContext
      ) => Promise<unknown>
    ) => AgentTool[];
    const buildPluginAgentTools = (toolBuilder as unknown as Record<string, unknown>)
      .buildPluginAgentTools as BuildPluginAgentTools | undefined;

    expect(typeof buildPluginAgentTools).toBe('function');
    if (!buildPluginAgentTools) return;

    const executePluginTool = vi.fn(async () => 'plugin-result');
    const capabilities = new Map<string, ToolCapability>([
      [
        'plugin:test:inspect',
        {
          id: 'plugin:test:inspect',
          name: 'inspect',
          kind: 'tool',
          source: 'plugin',
          enabled: true,
          permissions: [],
          pluginId: 'test-plugin',
          pluginName: 'Test Plugin',
        },
      ],
    ]);
    const [tool] = buildPluginAgentTools(capabilities, executePluginTool);

    await expect(tool.execute({ command: 'status' }, toolContext)).resolves.toBe('plugin-result');
    expect(executePluginTool).toHaveBeenCalledWith(
      'test-plugin',
      'inspect',
      {
        command: 'status',
      },
      toolContext
    );
  });
});
