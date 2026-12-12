import { describe, expect, it } from 'vitest';
import {
  buildNativeTaskPlanEmission,
  type NativeTaskPlan,
} from '../../electron/modules/agent-bridge/taskPlan';

const plan: NativeTaskPlan = {
  source: 'agent-bridge',
  summary: 'Task checklist',
  steps: [
    { id: 'task-1', title: 'Inspect current output order', status: 'pending' },
    { id: 'task-2', title: 'Fix progress semantics', status: 'pending' },
    { id: 'task-3', title: 'Verify regression', status: 'pending' },
  ],
};

describe('native AgentBridge task plan', () => {
  it('does not mark earlier task steps complete just because runtime lifecycle advanced', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 2,
      status: 'running',
    });

    expect(emission.input.steps.map((step) => step.status)).toEqual([
      'pending',
      'pending',
      'running',
    ]);
    expect(emission.summary).toBe('0/3 task steps');
  });

  it('marks all task steps complete only when the task plan completes', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'complete',
    });

    expect(emission.input.steps.map((step) => step.status)).toEqual([
      'complete',
      'complete',
      'complete',
    ]);
    expect(emission.summary).toBe('3/3 task steps');
  });
});
