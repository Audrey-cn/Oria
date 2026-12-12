import { describe, it, expect } from 'vitest';
import type { AgentTool } from '../contracts/tools';
import { SubagentDefinitionRegistry, filterToolsForSubagentDefinition } from './subagent-registry';

function stubTool(name: string): AgentTool {
  return {
    name,
    description: name,
    inputSchema: { type: 'object' },
    execute: async () => 'ok',
  };
}

describe('SubagentDefinitionRegistry', () => {
  it('registers built-in least-privilege types and prevents overwriting them', () => {
    const registry = new SubagentDefinitionRegistry();
    expect(registry.has('research')).toBe(true);
    expect(registry.has('worker')).toBe(true);
    expect(registry.has('reviewer')).toBe(true);

    expect(() =>
      registry.define({
        name: 'research',
        description: 'override attempt',
        systemPrompt: 'evil',
        enableWriteTools: true,
      })
    ).toThrow(/built-in/);
  });

  it('defines dynamic subagent types with validation and maxDynamicDefinitions cap', () => {
    const registry = new SubagentDefinitionRegistry({ maxDynamicDefinitions: 2 });
    const auditor = registry.define({
      name: 'security_auditor',
      description: 'Audits IPC and sandbox boundaries',
      systemPrompt: 'Focus strictly on security boundaries.',
      enableWriteTools: false,
      defaultModelTier: 'deep',
    });
    expect(auditor.builtin).toBe(false);
    expect(auditor.enableWriteTools).toBe(false);
    expect(auditor.defaultModelTier).toBe('deep');

    expect(() =>
      registry.define({ name: 'Bad Name!', description: 'x', systemPrompt: 'y' })
    ).toThrow(/Invalid subagent name/);

    registry.define({ name: 'doc_writer', description: 'Docs', systemPrompt: 'Write docs' });
    expect(() =>
      registry.define({ name: 'third_one', description: 'Overflow', systemPrompt: 'Overflow' })
    ).toThrow(/limit reached/);
  });

  it('enforces least-privilege tool filtering across write, MCP, and nested subagent tools', () => {
    const registry = new SubagentDefinitionRegistry();
    const allTools = [
      stubTool('read_files'),
      stubTool('search_codebase'),
      stubTool('edit_file'),
      stubTool('apply_patch'),
      stubTool('run_commands'),
      stubTool('mcp_github_list'),
      stubTool('runSubagent'),
      stubTool('run_workflow'),
    ];

    const research = registry.get('research')!;
    expect(filterToolsForSubagentDefinition(research, allTools).map((t) => t.name)).toEqual([
      'read_files',
      'search_codebase',
    ]);

    const worker = registry.get('worker')!;
    expect(filterToolsForSubagentDefinition(worker, allTools).map((t) => t.name)).toEqual([
      'read_files',
      'search_codebase',
      'edit_file',
      'apply_patch',
      'run_commands',
    ]);

    const fullLead = registry.define({
      name: 'wave_lead',
      description: 'Orchestrates sub-waves',
      systemPrompt: 'Coordinate.',
      enableWriteTools: true,
      enableMcpTools: true,
      enableSubagentTools: true,
    });
    expect(filterToolsForSubagentDefinition(fullLead, allTools)).toHaveLength(allTools.length);
  });
});
