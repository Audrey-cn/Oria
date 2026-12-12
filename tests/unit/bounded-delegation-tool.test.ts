import { describe, expect, it, vi } from 'vitest';
import type { AgentToolContext, DelegationHost } from '@oria/agent-core';
import { buildBoundedDelegationTool } from '../../electron/modules/tool-registry/tool-builder';
import { buildWorkspaceContract } from '../../electron/shared/contracts/workspace-contract-builder';

describe('bounded delegation Tool Registry composition', () => {
  it('exposes one owned batch action only when a workspace contract is present', () => {
    expect(buildBoundedDelegationTool(null)).toEqual([]);

    const contract = buildWorkspaceContract('/workspace');
    const tools = buildBoundedDelegationTool(contract);

    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('delegate_batch');
    expect(contract.allowedTools).toContain('delegate_batch');
    expect(tools[0].inputSchema).toMatchObject({
      required: ['requests', 'allowedTools', 'maxConcurrency'],
      properties: {
        requests: { minItems: 1, maxItems: 5 },
        maxConcurrency: { minimum: 1, maximum: 5 },
      },
    });
  });

  it('loads one isolated delegation host lazily for each built tool', async () => {
    const host: DelegationHost = {
      async listAgents() {
        return [];
      },
      async run(request) {
        return { status: 'completed', text: `done:${request.prompt}` };
      },
    };
    const loadHost = vi.fn(async () => host);
    const contract = buildWorkspaceContract('/workspace');
    const firstTool = buildBoundedDelegationTool(contract, loadHost)[0];
    const secondTool = buildBoundedDelegationTool(contract, loadHost)[0];
    const context: AgentToolContext = {
      agentId: 'parent-agent',
      sessionId: 'parent-session',
      iteration: 1,
    };
    const input = {
      requests: [{ id: 'one', description: 'inspect', prompt: 'Inspect boundary.' }],
      allowedTools: ['filesystem.read'],
      maxConcurrency: 1,
    };

    expect(loadHost).not.toHaveBeenCalled();
    await firstTool.execute(input, context);
    await firstTool.execute(input, context);
    await secondTool.execute(input, context);

    expect(loadHost).toHaveBeenCalledTimes(2);
  });
});
