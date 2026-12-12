import { describe, expect, it, vi } from 'vitest';
import {
  buildAutomationTools,
  buildCheckpointTools,
} from '@electron/modules/tool-registry/state-tools';
import { classifyRisk } from '@electron/modules/tool-registry/risk-classification';
import {
  buildWorkspaceContract,
  enforceWorkspaceContract,
} from '@electron/modules/agent-bridge/kernel';

const context = {
  agentId: 'newcc-native',
  iteration: 0,
  cwd: '/workspace/project',
  sessionId: 'session-1',
};

describe('model-visible durable state tools', () => {
  it('creates and lists a scheduled automation through the owned service port', async () => {
    const add = vi.fn(async (request) => ({
      id: 'automation-1',
      name: request.name,
      schedule: request.schedule ?? 'manual',
      cronExpression: request.cronExpression,
      enabled: request.enabled ?? true,
      status: 'pending',
      nextRunAt: '2030-01-02T03:04:00.000Z',
    }));
    const list = vi.fn(async () => ({ automations: [await add.mock.results[0].value] }));
    const run = vi.fn(async () => ({
      id: 'automation-1',
      name: 'Synthetic one-shot',
      schedule: 'cron' as const,
      enabled: true,
      status: 'success',
      lastRunAt: '2030-01-02T03:04:05.000Z',
      lastOutput: 'AUTOMATION_MARKER',
      runHistory: [
        {
          id: 'run-1',
          attempt: 1,
          source: 'manual' as const,
          status: 'success',
          startedAt: '2030-01-02T03:04:04.000Z',
          finishedAt: '2030-01-02T03:04:05.000Z',
        },
      ],
    }));
    const tools = buildAutomationTools({ add, list, run });

    expect(tools.map((tool) => tool.name)).toEqual([
      'automation_create',
      'automation_list',
      'automation_run',
    ]);
    expect(tools[0].inputSchema).toMatchObject({
      required: ['name', 'command', 'schedule'],
    });

    const created = await tools[0].execute(
      {
        name: 'Synthetic one-shot',
        command: 'node fixture-action.mjs',
        schedule: 'cron',
        cronExpression: '4 3 2 1 *',
        enabled: true,
        recoveryPolicy: 'needs-review',
      },
      context
    );

    expect(add).toHaveBeenCalledWith({
      name: 'Synthetic one-shot',
      description: undefined,
      command: 'node fixture-action.mjs',
      agentPrompt: undefined,
      enabled: true,
      schedule: 'cron',
      intervalMinutes: undefined,
      cronExpression: '4 3 2 1 *',
      rrule: undefined,
      recoveryPolicy: 'needs-review',
    });
    expect(created).toEqual({
      id: 'automation-1',
      name: 'Synthetic one-shot',
      schedule: 'cron',
      cronExpression: '4 3 2 1 *',
      enabled: true,
      status: 'pending',
      nextRunAt: '2030-01-02T03:04:00.000Z',
    });

    await expect(tools[1].execute({}, context)).resolves.toEqual({
      automations: [
        {
          id: 'automation-1',
          name: 'Synthetic one-shot',
          schedule: 'cron',
          cronExpression: '4 3 2 1 *',
          enabled: true,
          status: 'pending',
          nextRunAt: '2030-01-02T03:04:00.000Z',
        },
      ],
    });

    await expect(tools[2].execute({ id: 'automation-1' }, context)).resolves.toMatchObject({
      id: 'automation-1',
      status: 'success',
      lastOutput: 'AUTOMATION_MARKER',
      latestRun: { id: 'run-1', status: 'success', source: 'manual' },
    });
    expect(run).toHaveBeenCalledWith('automation-1', 'manual', {
      sessionId: 'session-1',
      workspaceRoot: '/workspace/project',
    });
  });

  it('rejects invalid automation payloads before reaching persistence', async () => {
    const add = vi.fn();
    const tools = buildAutomationTools({ add, list: vi.fn(), run: vi.fn() });

    await expect(
      tools[0].execute(
        { name: '', command: 'echo ok', schedule: 'cron', cronExpression: '4 3 2 1 *' },
        context
      )
    ).rejects.toThrow('Automation name is required');
    await expect(
      tools[0].execute({ name: 'Missing cron', command: 'echo ok', schedule: 'cron' }, context)
    ).rejects.toThrow('cronExpression');
    expect(add).not.toHaveBeenCalled();
  });

  it('creates, lists, and restores named checkpoints inside the execution workspace', async () => {
    const create = vi.fn(async (rootPath: string, name: string) => ({
      id: 'cp-1',
      name,
      createdAt: 1,
      fileCount: 2,
      files: ['a.txt', 'b.txt'],
    }));
    const list = vi.fn(async () => [
      { id: 'cp-1', name: 'before-step-two', createdAt: 1, fileCount: 2, files: ['a.txt'] },
    ]);
    const restore = vi.fn(async () => ({
      restored: ['a.txt'],
      failed: [],
      addedSince: ['b.txt'],
      deleted: [],
    }));
    const tools = buildCheckpointTools({ create, list, restore });

    expect(tools.map((tool) => tool.name)).toEqual([
      'checkpoint_create',
      'checkpoint_list',
      'checkpoint_restore',
    ]);
    await expect(tools[0].execute({ name: 'before-step-two' }, context)).resolves.toMatchObject({
      id: 'cp-1',
      name: 'before-step-two',
    });
    await expect(tools[1].execute({}, context)).resolves.toMatchObject({
      checkpoints: [{ id: 'cp-1' }],
    });
    await expect(tools[2].execute({ id: 'cp-1' }, context)).resolves.toMatchObject({
      restored: ['a.txt'],
      addedSince: ['b.txt'],
    });

    expect(create).toHaveBeenCalledWith('/workspace/project', 'before-step-two');
    expect(list).toHaveBeenCalledWith('/workspace/project');
    expect(restore).toHaveBeenCalledWith('/workspace/project', 'cp-1', { deleteAdded: false });
  });

  it('requires an execution workspace and never exposes destructive checkpoint deletion', async () => {
    const tools = buildCheckpointTools({
      create: vi.fn(),
      list: vi.fn(),
      restore: vi.fn(),
    });

    expect(tools.some((tool) => tool.name.includes('delete'))).toBe(false);
    await expect(
      tools[0].execute({ name: 'checkpoint' }, { agentId: 'newcc-native', iteration: 0 })
    ).rejects.toThrow('workspace');
  });

  it('keeps durable state writes behind the workspace and approval boundaries', () => {
    const contract = buildWorkspaceContract('/workspace/project');

    expect(contract.allowedTools).toEqual(
      expect.arrayContaining([
        'automation_create',
        'automation_list',
        'automation_run',
        'checkpoint_create',
        'checkpoint_list',
        'checkpoint_restore',
      ])
    );
    expect(
      enforceWorkspaceContract(contract, 'automation_create', {
        command: 'node fixture-action.mjs',
      })
    ).toEqual({ allowed: true });
    expect(classifyRisk('automation_create', { command: 'node fixture-action.mjs' })).toMatchObject(
      {
        risk: 'dangerous',
        category: 'shell',
      }
    );
    expect(classifyRisk('automation_run', { id: 'automation-1' })).toMatchObject({
      risk: 'safe',
      category: 'read',
    });
    expect(classifyRisk('checkpoint_create', { name: 'before' })).toMatchObject({
      risk: 'cautious',
      category: 'write',
    });
    expect(classifyRisk('checkpoint_restore', { id: 'cp-1' })).toMatchObject({
      risk: 'cautious',
      category: 'write',
    });
  });
});
