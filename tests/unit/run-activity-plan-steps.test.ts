import { describe, expect, it } from 'vitest';
import { buildRunActivity, normalizeRawRunEvent } from '../../src/features/run-activity';
import type { RawRunEvent } from '../../src/features/run-activity';

const taskPlanEvent = normalizeRawRunEvent({
  schemaVersion: 1,
  sessionId: 'session-plan',
  id: 'tool-plan',
  eventType: 'run:step:complete',
  runId: 'run-plan',
  stepId: 'tool:task-plan',
  order: 1,
  kind: 'tool',
  title: 'task-plan',
  status: 'complete',
  timestamp: '2026-08-24T00:00:00.000Z',
  turnItem: {
    itemId: 'plan-1',
    type: 'task-plan',
    phase: 'complete',
    title: '执行计划',
    steps: [
      { id: 'step-1', title: '安装依赖', status: 'completed' },
      { id: 'step-2', title: '运行测试', status: 'in_progress' },
      { id: 'step-3', title: '提交', status: 'pending' },
    ],
  },
} satisfies RawRunEvent);

describe('task-plan turnItem → RunBlock.steps (B8 §6.5 通道)', () => {
  it('maps task-plan steps onto the RunStep and copies them to RunBlock.steps', () => {
    const activity = buildRunActivity('session-plan', [taskPlanEvent]);

    const step = activity.runState.steps[0];
    expect(step?.steps).toEqual([
      { id: 'step-1', description: '安装依赖', completed: true },
      { id: 'step-2', description: '运行测试', completed: false, inProgress: true },
      { id: 'step-3', description: '提交', completed: false },
    ]);

    const block = activity.runBlocks.find((item) => item.kind === 'tool');
    expect(block?.steps).toHaveLength(3);
    expect(block?.steps?.[0]).toMatchObject({
      id: 'step-1',
      description: '安装依赖',
      completed: true,
    });
  });

  it('maps failure status to failed', () => {
    const event = normalizeRawRunEvent({
      ...taskPlanEvent,
      id: 'tool-plan-2',
      turnItem: {
        itemId: 'plan-2',
        type: 'task-plan',
        steps: [{ id: 'steps-1', title: '出错步骤', status: 'error' }],
      },
    });
    const block = buildRunActivity('session-plan', [event]).runBlocks[0];
    expect(block?.steps?.[0]).toMatchObject({
      description: '出错步骤',
      failed: true,
      completed: false,
    });
  });

  it('leaves the step sparse without steps when the turn item carries none', () => {
    const event = normalizeRawRunEvent({
      ...taskPlanEvent,
      id: 'tool-plan-3',
      turnItem: { itemId: 'plan-3', type: 'task-plan', phase: 'start' },
    });
    const block = buildRunActivity('session-plan', [event]).runBlocks[0];
    expect(block).not.toHaveProperty('steps');
  });
});
