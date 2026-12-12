import { describe, expect, it, vi } from 'vitest';
import { buildSubAgentTools } from '@electron/modules/tool-registry/tool-builder';
import type { AgentToolContext } from '@oria/agent-core';

const toolContext: AgentToolContext = {
  agentId: 'test-agent',
  sessionId: 'parent-session',
  runId: 'parent-run',
  iteration: 1,
  signal: new AbortController().signal,
};

describe('model-facing sub-agent tools', () => {
  it('separates single delegation from a 2-5 member parallel team', () => {
    const tools = buildSubAgentTools('/workspace');

    expect(tools.map((tool) => tool.name)).toEqual(['runSubagent', 'runSubagentTeam']);
    expect(tools[0].description).toContain('exactly one');
    expect(tools[0].description).toContain('runSubagentTeam');
    expect(tools[1].inputSchema).toMatchObject({
      additionalProperties: false,
      required: ['subtasks'],
      properties: {
        subtasks: {
          minItems: 2,
          maxItems: 5,
          items: {
            required: ['label', 'prompt'],
            additionalProperties: false,
          },
        },
      },
    });
  });

  it('runs one child through the injected sub-agent port and keeps parent context', async () => {
    const runSingle = vi.fn(async () => ({ result: 'single-result' }));
    const fanOut = vi.fn();
    const tools = buildSubAgentTools('/workspace', { runSingle, fanOut });
    const singleTool = tools.find((tool) => tool.name === 'runSubagent')!;

    await expect(
      singleTool.execute(
        { description: 'inspect boundary', prompt: 'Inspect the module boundary.' },
        toolContext
      )
    ).resolves.toBe('single-result');
    expect(runSingle).toHaveBeenCalledWith({
      description: 'inspect boundary',
      prompt: 'Inspect the module boundary.',
      projectContext: '/workspace',
      parentSessionId: 'parent-session',
    });
    expect(fanOut).not.toHaveBeenCalled();
  });

  it('fans out a whole team in one coordinator call and keeps the parent session', async () => {
    const fanOut = vi.fn(async (request) => ({
      teamId: 'team-1',
      status: 'complete' as const,
      startedAt: '2026-07-28T00:00:00.000Z',
      completedAt: '2026-07-28T00:00:01.000Z',
      subtasks: request.subtasks.map((subtask: { label: string }, index: number) => ({
        subtaskLabel: subtask.label,
        taskId: `task-${index + 1}`,
        status: 'complete' as const,
        result: `result-${index + 1}`,
      })),
    }));
    const tools = buildSubAgentTools('/workspace', { runSingle: vi.fn(), fanOut });
    const teamTool = tools.find((tool) => tool.name === 'runSubagentTeam')!;

    const output = await teamTool.execute(
      {
        subtasks: [
          { label: 'scan files', prompt: 'Scan the workspace.' },
          { label: 'inspect stack', prompt: 'Inspect the application stack.', role: 'reviewer' },
          { label: 'check status', prompt: 'Check repository status.' },
        ],
      },
      toolContext
    );

    expect(fanOut).toHaveBeenCalledTimes(1);
    expect(fanOut).toHaveBeenCalledWith({
      parentSessionId: 'parent-session',
      waitForAll: true,
      subtasks: [
        {
          label: 'scan files',
          prompt: 'Scan the workspace.',
          role: undefined,
          projectContext: '/workspace',
        },
        {
          label: 'inspect stack',
          prompt: 'Inspect the application stack.',
          role: 'reviewer',
          projectContext: '/workspace',
        },
        {
          label: 'check status',
          prompt: 'Check repository status.',
          role: undefined,
          projectContext: '/workspace',
        },
      ],
    });
    expect(JSON.parse(String(output))).toMatchObject({
      teamId: 'team-1',
      status: 'complete',
      subtasks: [
        { label: 'scan files', status: 'complete', result: 'result-1' },
        { label: 'inspect stack', status: 'complete', result: 'result-2' },
        { label: 'check status', status: 'complete', result: 'result-3' },
      ],
    });
  });

  it('rejects malformed team input before starting any child', async () => {
    const fanOut = vi.fn();
    const tools = buildSubAgentTools('/workspace', { runSingle: vi.fn(), fanOut });
    const teamTool = tools.find((tool) => tool.name === 'runSubagentTeam')!;

    await expect(
      teamTool.execute({ subtasks: [{ label: 'only one', prompt: 'one task' }] }, toolContext)
    ).rejects.toThrow(/between 2 and 5 non-empty subtasks/i);
    expect(fanOut).not.toHaveBeenCalled();
  });
});
