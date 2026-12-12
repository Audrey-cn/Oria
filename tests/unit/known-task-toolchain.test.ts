import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { AgentTool } from '@oria/agent-core';

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: class BrowserWindow {},
}));

import { ToolRegistryService } from '@electron/modules/tool-registry/service';
import { buildWorkspaceContract } from '@electron/modules/agent-bridge/kernel';
import {
  buildToolRoutingInstruction,
  filterToolsForRequest,
} from '@electron/modules/agent-bridge/tool-policy';

function connectorTool(name: string): AgentTool {
  return {
    name,
    description: 'Synthetic configured MCP endpoint.',
    inputSchema: { type: 'object', properties: {} },
    execute: vi.fn(async () => 'PUBLIC_MARKER'),
  };
}

describe('known task scenario toolchain acceptance', () => {
  it('registers an executable capability path for every experience-baseline category', async () => {
    const registry = new ToolRegistryService({
      buildBrowserTools: () => [],
      buildComputerUseTools: () => [],
    });
    registry.setActiveWorkspaceContract(buildWorkspaceContract(tmpdir()));
    registry.registerOwnerTools(1, [connectorTool('mcp_fixture_get_public_marker')]);

    const names = new Set((await registry.createTools(tmpdir())).map((tool) => tool.name));
    const requiredByScenario: Record<string, string[]> = {
      'coding-edit-and-verify': ['read_files', 'apply_patch', 'run_commands'],
      'long-context-continuation': ['todoList', 'todoWrite', 'update_plan'],
      'memory-recall-public-fact': ['memory.search'],
      'skill-discovery-selection': ['skill.search', 'skill.load'],
      'parallel-delegation-independent-work': ['runSubagentTeam'],
      'cron-create-and-observe': ['automation_create', 'automation_list', 'automation_run'],
      'browser-mcp-public-flow': ['mcp_fixture_get_public_marker'],
      'checkpoint-resume': ['checkpoint_create', 'checkpoint_list', 'checkpoint_restore'],
      'recovery-after-tool-error': ['tool_catalog_search', 'read_files', 'run_commands'],
    };

    for (const [scenario, requiredTools] of Object.entries(requiredByScenario)) {
      expect
        .soft(
          requiredTools.filter((name) => !names.has(name)),
          `${scenario} is missing model-visible tools`
        )
        .toEqual([]);
    }
  });

  it('routes an ordinary GitHub lookup through native or CLI network tools, reserving browser tools for explicit interaction', async () => {
    const registry = new ToolRegistryService({
      buildBrowserTools: () => [connectorTool('browser_navigate')],
      buildComputerUseTools: () => [connectorTool('computer_use_click')],
    });
    registry.setActiveWorkspaceContract(buildWorkspaceContract(tmpdir()));
    const tools = await registry.createTools(tmpdir());

    const ordinaryNames = filterToolsForRequest(tools, {
      message: 'Search GitHub for a named public Agent project',
      mode: 'chat',
    }).map((tool) => tool.name);
    expect(ordinaryNames).toEqual(
      expect.arrayContaining([
        'search_github_repositories',
        'search_web',
        'fetch_web_content',
        'run_commands',
      ])
    );
    expect(ordinaryNames).not.toEqual(
      expect.arrayContaining(['browser_navigate', 'computer_use_click'])
    );

    const instruction = buildToolRoutingInstruction({
      message: 'Research the public GitHub project deeply',
      mode: 'chat',
    });
    expect(instruction).toMatch(/search_github_repositories/);
    expect(instruction).toMatch(/gh or curl/);
    expect(instruction).toMatch(/Do not open a browser/);

    const interactiveNames = filterToolsForRequest(
      [...tools, connectorTool('browser_navigate'), connectorTool('computer_use_click')],
      {
        message: 'Use the browser to open this page, click its button, and take a screenshot',
        mode: 'chat',
      }
    ).map((tool) => tool.name);
    expect(interactiveNames).toEqual(
      expect.arrayContaining(['browser_navigate', 'computer_use_click'])
    );
  });
});
