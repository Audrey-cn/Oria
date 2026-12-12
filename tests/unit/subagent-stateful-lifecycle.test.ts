import { describe, expect, it, vi } from 'vitest';
import type { AgentToolContext } from '@oria/agent-core';
import { buildSubAgentTools } from '@electron/modules/tool-registry/tool-builder';
import { StatefulSubAgentRegistry } from '@electron/modules/sub-agent/stateful-subagent-registry';

const toolContext: AgentToolContext = {
  agentId: 'parent-agent',
  sessionId: 'parent-session',
  iteration: 1,
};

describe('stateful sub-agent tools', () => {
  it('returns the child conversation ID and routes follow-ups through the continuation hook', async () => {
    const runSingle = vi.fn(async () => ({ conversationId: 'child-1', result: 'First result' }));
    const continueSubagent = vi.fn(async () => ({
      conversationId: 'child-1',
      result: 'Follow-up result',
    }));
    const [run] = buildSubAgentTools('/workspace', {
      runSingle,
      fanOut: vi.fn(),
      management: {
        continueSubagent,
        listSubagents: vi.fn(),
        killSubagent: vi.fn(),
        killAllSubagents: vi.fn(),
      },
    });

    await expect(
      run.execute({ description: 'Test child', prompt: 'First task' }, toolContext)
    ).resolves.toEqual({ conversationId: 'child-1', result: 'First result' });
    await expect(
      run.execute({ conversationId: 'child-1', prompt: 'Next task' }, toolContext)
    ).resolves.toEqual({ conversationId: 'child-1', result: 'Follow-up result' });
    expect(runSingle).toHaveBeenCalledTimes(1);
    expect(continueSubagent).toHaveBeenCalledWith('child-1', 'Next task', 'parent-session');
  });

  it('validates targeted kills before invoking management', async () => {
    const killSubagent = vi.fn();
    const tools = buildSubAgentTools('/workspace', {
      runSingle: vi.fn(),
      fanOut: vi.fn(),
      management: {
        continueSubagent: vi.fn(),
        listSubagents: vi.fn(),
        killSubagent,
        killAllSubagents: vi.fn(),
      },
    });
    const manage = tools.find(({ name }) => name === 'manage_subagents');

    expect(manage).toBeDefined();
    await expect(
      manage!.execute({ action: 'kill', conversationIds: ['child-1', '  '] }, toolContext)
    ).rejects.toThrow(/conversationIds/);
    expect(killSubagent).not.toHaveBeenCalled();
  });

  it('retains the conversation ID of each resumable team member in model-facing output', async () => {
    const tools = buildSubAgentTools('/workspace', {
      runSingle: vi.fn(),
      fanOut: async () => ({
        teamId: 'team-1',
        status: 'complete',
        startedAt: '2026-12-06T00:00:00.000Z',
        subtasks: [
          {
            subtaskLabel: 'Inspect',
            taskId: 'task-1',
            status: 'complete',
            conversationId: 'child-1',
          },
          {
            subtaskLabel: 'Review',
            taskId: 'task-2',
            status: 'complete',
            conversationId: 'child-2',
          },
        ],
      }),
    });
    const team = tools.find(({ name }) => name === 'runSubagentTeam')!;

    const result = await team.execute(
      {
        subtasks: [
          { label: 'Inspect', prompt: 'Inspect the fixture.' },
          { label: 'Review', prompt: 'Review the fixture.' },
        ],
      },
      toolContext
    );
    expect(JSON.parse(String(result)).subtasks).toEqual([
      { label: 'Inspect', status: 'complete', conversationId: 'child-1' },
      { label: 'Review', status: 'complete', conversationId: 'child-2' },
    ]);
  });
});

describe('stateful sub-agent sessions', () => {
  it('continues in the same workspace with prior turns and exposes list, kill, and kill_all', async () => {
    const registry = new StatefulSubAgentRegistry();
    const runTurn = vi.fn(async ({ prompt, history }) => ({
      result: history.length ? `${history[0].result}; ${prompt}` : 'The fixture is blue.',
    }));
    const runSingle = vi.fn(async ({ description, prompt, projectContext, parentSessionId }) =>
      registry.startSubagent(
        {
          conversationId: description,
          role: 'worker',
          workspacePath: projectContext,
          parentSessionId,
          runTurn,
        },
        prompt
      )
    );
    const tools = buildSubAgentTools('/workspace', {
      runSingle,
      fanOut: vi.fn(),
      management: registry,
    });
    const run = tools.find(({ name }) => name === 'runSubagent')!;
    const manage = tools.find(({ name }) => name === 'manage_subagents')!;

    await expect(
      run.execute({ description: 'child-1', prompt: 'Read the fixture.' }, toolContext)
    ).resolves.toEqual({ conversationId: 'child-1', result: 'The fixture is blue.' });
    await expect(manage.execute({ action: 'list' }, toolContext)).resolves.toEqual({
      subagents: [
        expect.objectContaining({
          conversationId: 'child-1',
          role: 'worker',
          status: 'idle',
          turnCount: 1,
          workspacePath: '/workspace',
        }),
      ],
    });
    await expect(
      run.execute({ conversationId: 'child-1', prompt: 'Report back.' }, toolContext)
    ).resolves.toEqual({ conversationId: 'child-1', result: 'The fixture is blue.; Report back.' });
    expect(runTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'child-1',
        workspacePath: '/workspace',
        history: [{ prompt: 'Read the fixture.', result: 'The fixture is blue.' }],
      })
    );
    expect(runSingle).toHaveBeenCalledTimes(1);

    const otherContext = { ...toolContext, sessionId: 'other-parent' };
    await run.execute({ description: 'other-child', prompt: 'Stay available.' }, otherContext);
    await expect(
      manage.execute({ action: 'kill', conversationIds: ['child-1', 'other-child'] }, toolContext)
    ).resolves.toEqual({
      results: [
        { conversationId: 'child-1', killed: true },
        { conversationId: 'other-child', killed: false },
      ],
    });
    await expect(
      run.execute({ conversationId: 'child-1', prompt: 'Try again.' }, toolContext)
    ).rejects.toThrow(/killed/);
    await expect(
      run.execute({ conversationId: 'other-child', prompt: 'Try again.' }, toolContext)
    ).rejects.toThrow(/not found/);

    await run.execute({ description: 'child-2', prompt: 'Stay available.' }, toolContext);
    await run.execute({ description: 'child-3', prompt: 'Stay available.' }, toolContext);
    await expect(manage.execute({ action: 'kill_all' }, toolContext)).resolves.toEqual({
      killedConversationIds: ['child-2', 'child-3'],
    });
    await expect(manage.execute({ action: 'list' }, toolContext)).resolves.toEqual({
      subagents: [
        expect.objectContaining({ conversationId: 'child-1', status: 'killed', turnCount: 2 }),
        expect.objectContaining({ conversationId: 'child-2', status: 'killed', turnCount: 1 }),
        expect.objectContaining({ conversationId: 'child-3', status: 'killed', turnCount: 1 }),
      ],
    });
    await expect(manage.execute({ action: 'list' }, otherContext)).resolves.toEqual({
      subagents: [expect.objectContaining({ conversationId: 'other-child', status: 'idle' })],
    });
  });

  it('aborts a running continuation and cleans its owned workspace once the turn exits', async () => {
    const registry = new StatefulSubAgentRegistry();
    const events: string[] = [];
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    await registry.startSubagent(
      {
        conversationId: 'child',
        role: 'worker',
        async runTurn({ history, signal }) {
          if (!history.length) return { result: 'Ready.' };
          notifyStarted();
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          );
          events.push('turn exited');
          return { result: 'Late result.' };
        },
        cleanupWorkspace() {
          events.push('workspace cleaned');
        },
      },
      'First prompt'
    );

    const running = registry.continueSubagent('child', 'Keep going');
    await started;
    expect(await registry.listSubagents()).toMatchObject([{ status: 'running', turnCount: 1 }]);
    await expect(registry.continueSubagent('child', 'Overlapping follow-up')).rejects.toThrow(
      /running/
    );
    await Promise.all([registry.killSubagent('child'), registry.killSubagent('child')]);
    await expect(running).resolves.toEqual({
      conversationId: 'child',
      error: expect.stringMatching(/killed/),
    });
    expect(events).toEqual(['turn exited', 'workspace cleaned']);
    expect(await registry.listSubagents()).toMatchObject([{ status: 'killed', turnCount: 1 }]);
  });

  it('evicts the least recently used idle session and cleans its owned workspace', async () => {
    const registry = new StatefulSubAgentRegistry(2);
    const cleanupWorkspace = vi.fn();
    const start = (conversationId: string, cleanup?: () => void) =>
      registry.startSubagent(
        {
          conversationId,
          role: 'reviewer',
          runTurn: async () => ({ result: 'Reviewed.' }),
          cleanupWorkspace: cleanup,
        },
        'Review the fixture'
      );

    await start('original');
    await start('victim', cleanupWorkspace);
    await registry.continueSubagent('original', 'Follow up');
    await start('new');

    expect((await registry.listSubagents()).map(({ conversationId }) => conversationId)).toEqual([
      'original',
      'new',
    ]);
    expect(cleanupWorkspace).toHaveBeenCalledTimes(1);
    await expect(registry.continueSubagent('victim', 'Follow up')).rejects.toThrow(/not found/);
  });
});
