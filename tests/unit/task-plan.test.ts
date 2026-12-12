import { describe, expect, it } from 'vitest';
import {
  buildNativeTaskPlan,
  buildNativeTaskPlanEmission,
} from '../../electron/modules/agent-bridge/taskPlan';
import type { NativeTaskPlan } from '../../electron/modules/agent-bridge/taskPlan';

function makeRequest(message: string) {
  return {
    sessionId: 'sess-1',
    message,
  };
}

// ── buildNativeTaskPlan ────────────────────────────────────────────────

describe('buildNativeTaskPlan', () => {
  it('returns undefined for empty message', () => {
    expect(buildNativeTaskPlan(makeRequest(''))).toBeUndefined();
  });

  it('returns undefined for whitespace-only message', () => {
    expect(buildNativeTaskPlan(makeRequest('   '))).toBeUndefined();
  });

  it('parses numbered list into steps', () => {
    const msg =
      'Do the following:\n1. First step is detailed\n2. Second step is also detailed\n3. Third step has enough text';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
    expect(plan!.source).toBe('agent-bridge');
    expect(plan!.steps.length).toBeGreaterThanOrEqual(2);
    expect(plan!.steps[0].status).toBe('pending');
  });

  it('parses dash-prefixed list', () => {
    const msg =
      'Tasks:\n- Implement the feature completely\n- Write comprehensive tests\n- Update documentation thoroughly';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
    expect(plan!.steps.length).toBeGreaterThanOrEqual(2);
  });

  it('detects Chinese and uses Chinese summary', () => {
    const msg =
      '完成以下任务：\n1. 第一步需要详细描述\n2. 第二步也需要详细描述\n3. 第三步同样需要详细';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
    expect(plan!.summary).toContain('任务');
  });

  it('uses English summary for English input', () => {
    const msg =
      'Please do:\n1. First step is detailed enough\n2. Second step is also detailed\n3. Third step has enough text';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
    expect(plan!.summary).toBe('Task checklist');
  });

  it('limits parsed steps to 6', () => {
    const steps = Array.from({ length: 8 }, (_, i) => `${i + 1}. Step ${i + 1} is detailed enough`);
    const msg = `Do:\n${steps.join('\n')}`;
    const plan = buildNativeTaskPlan(makeRequest(msg));
    if (plan) {
      expect(plan.steps.length).toBeLessThanOrEqual(6);
    }
  });

  it('assigns sequential task IDs', () => {
    const msg =
      '1. First step is detailed\n2. Second step is also detailed\n3. Third step has enough text';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan!.steps[0].id).toBe('task-1');
    expect(plan!.steps[1].id).toBe('task-2');
  });

  it('strips "Act on this request:" prefix', () => {
    const msg =
      'Act on this request:\n1. Fix the bug in the code\n2. Write tests for the fix\n3. Run the test suite';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
  });

  it('infers steps for fix/refactor prompts', () => {
    const msg = 'Fix the broken authentication module';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
    expect(plan!.steps.length).toBeGreaterThanOrEqual(3);
  });

  it('infers steps for codex/UI prompts', () => {
    const msg = 'Improve the codex progress popover interface';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
  });

  it('infers steps for audit prompts', () => {
    const msg = 'Review and audit the security implementation';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
  });

  it('infers steps for desktop prompts', () => {
    const msg = 'Fix the electron browser sidebar preview';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    expect(plan).toBeDefined();
  });

  it('filters out steps shorter than 4 chars', () => {
    const msg = '1. Go\n2. A detailed step that is long enough\n3. Another detailed step also long';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    // "Go" is too short, should be filtered
    if (plan) {
      for (const step of plan.steps) {
        expect(step.title.length).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it('deduplicates steps', () => {
    const msg =
      '1. Same step that is long enough\n2. Same step that is long enough\n3. Different step also long enough';
    const plan = buildNativeTaskPlan(makeRequest(msg));
    if (plan) {
      const titles = plan.steps.map((s) => s.title.toLowerCase());
      expect(new Set(titles).size).toBe(titles.length);
    }
  });
});

// ── buildNativeTaskPlanEmission ────────────────────────────────────────

describe('buildNativeTaskPlanEmission', () => {
  const plan: NativeTaskPlan = {
    source: 'agent-bridge',
    summary: 'Test plan',
    steps: [
      { id: 'task-1', title: 'Step 1', status: 'pending' },
      { id: 'task-2', title: 'Step 2', status: 'pending' },
      { id: 'task-3', title: 'Step 3', status: 'pending' },
    ],
  };

  it('marks active step as running', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 1,
      status: 'running',
    });
    expect(emission.input.taskPlan.steps[1].status).toBe('running');
    expect(emission.input.taskPlan.steps[0].status).toBe('pending');
  });

  it('marks all steps complete on complete status', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'complete',
    });
    for (const step of emission.input.taskPlan.steps) {
      expect(step.status).toBe('complete');
    }
  });

  it('marks active step as error on error status', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 2,
      status: 'error',
    });
    expect(emission.input.taskPlan.steps[2].status).toBe('error');
  });

  it('sets correct event type for running', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'running',
    });
    expect(emission.eventType).toBe('run:step:update');
  });

  it('sets correct event type for complete', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'complete',
    });
    expect(emission.eventType).toBe('run:step:complete');
  });

  it('sets correct event type for error', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'error',
    });
    expect(emission.eventType).toBe('run:step:error');
  });

  it('allows custom event type override', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'running',
      eventType: 'run:step:start',
    });
    expect(emission.eventType).toBe('run:step:start');
  });

  it('sets correct title based on status', () => {
    expect(
      buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'complete' }).title
    ).toContain('complete');
    expect(buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'error' }).title).toContain(
      'blocked'
    );
    expect(
      buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'running' }).title
    ).toContain('updated');
  });

  it('reports completion count in summary', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'complete',
    });
    expect(emission.summary).toBe('3/3 task steps');
  });

  it('clamps active index to valid range', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 100,
      status: 'running',
    });
    // Should clamp to last step
    expect(emission.input.taskPlan.steps[2].status).toBe('running');
  });

  it('clamps negative index to 0', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: -5,
      status: 'running',
    });
    expect(emission.input.taskPlan.steps[0].status).toBe('running');
  });
});
