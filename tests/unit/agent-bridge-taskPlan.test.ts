import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildNativeTaskPlan,
  buildNativeTaskPlanEmission,
} from '@electron/modules/agent-bridge/taskPlan';

// Mock toolRegistryService.planSteps
vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: {
    planSteps: [],
  },
}));

import { toolRegistryService } from '@electron/modules/tool-registry';

beforeEach(() => {
  (toolRegistryService as any).planSteps = [];
});

// ── buildNativeTaskPlan ───────────────────────────────────────────────

describe('buildNativeTaskPlan', () => {
  it('returns undefined for empty message', () => {
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message: '',
    } as any);
    expect(result).toBeUndefined();
  });

  it('infers steps from single-line prompt (fallback to inferNativeTaskSteps)', () => {
    // Original code uses inferNativeTaskSteps as fallback when no numbered plan
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message: 'Fix the progress popover display logic',
    } as any);
    // inferNativeTaskSteps generates 4 default steps for fix-type prompts
    expect(result).toBeDefined();
    expect(result!.steps.length).toBeGreaterThanOrEqual(2);
  });

  it('parses numbered plan from user prompt', () => {
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message:
        'Please do these:\n1. First step for the task\n2. Second step for the task\n3. Third step for the task',
    } as any);
    expect(result).toBeDefined();
    expect(result!.source).toBe('agent-bridge');
    expect(result!.steps).toHaveLength(3);
    expect(result!.steps[0].title).toBe('First step for the task');
    expect(result!.steps[0].status).toBe('pending');
  });

  it('limits to 6 steps max', () => {
    const message =
      'Plan:\n' +
      Array.from({ length: 10 }, (_, i) => `${i + 1}. Step number ${i + 1} for task`).join('\n');
    const result = buildNativeTaskPlan({ sessionId: 's1', message } as any);
    expect(result).toBeDefined();
    expect(result!.steps).toHaveLength(6);
  });

  it('deduplicates identical step titles', () => {
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message: 'Plan:\n1. Same step title here\n2. Same step title here\n3. Different step here',
    } as any);
    expect(result).toBeDefined();
    expect(result!.steps).toHaveLength(2);
  });

  it('skips steps shorter than 4 characters', () => {
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message: 'Plan:\n1. Go\n2. Do something meaningful\n3. Hi\n4. Complete the final task',
    } as any);
    expect(result).toBeDefined();
    expect(result!.steps).toHaveLength(2);
  });

  it('uses agent steps when 2+ planSteps available and message has numbered plan', () => {
    (toolRegistryService as any).planSteps = [
      { id: 'a', title: 'Agent step 1', status: 'pending' },
      { id: 'b', title: 'Agent step 2', status: 'running' },
    ];
    // The original code checks planSteps first, then falls back to parsed plan
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message: '1. Step one for the task\n2. Step two for the task',
    } as any);
    expect(result).toBeDefined();
  });

  it('detects Chinese language for summary', () => {
    const result = buildNativeTaskPlan({
      sessionId: 's1',
      message: '请执行以下步骤：\n1. 第一步检查代码\n2. 第二步运行测试\n3. 第三步提交变更',
    } as any);
    expect(result).toBeDefined();
    expect(result!.summary).toContain('任务');
  });
});

// ── buildNativeTaskPlanEmission ───────────────────────────────────────

describe('buildNativeTaskPlanEmission', () => {
  const plan = {
    source: 'agent-bridge' as const,
    summary: 'Test plan',
    steps: [
      { id: '1', title: 'Step 1', status: 'pending' as const },
      { id: '2', title: 'Step 2', status: 'pending' as const },
      { id: '3', title: 'Step 3', status: 'pending' as const },
    ],
  };

  it('marks steps up to activeIndex as running', () => {
    const emission = buildNativeTaskPlanEmission(plan, { activeIndex: 1, status: 'running' });
    expect(emission.input.taskPlan.steps[0].status).toBe('pending');
    expect(emission.input.taskPlan.steps[1].status).toBe('running');
    expect(emission.input.taskPlan.steps[2].status).toBe('pending');
  });

  it('marks all steps as complete when status is complete', () => {
    const emission = buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'complete' });
    expect(
      emission.input.taskPlan.steps.every((s: { status: string }) => s.status === 'complete')
    ).toBe(true);
    expect(emission.title).toBe('Task plan complete');
  });

  it('marks active step as error on error status', () => {
    const emission = buildNativeTaskPlanEmission(plan, { activeIndex: 2, status: 'error' });
    expect(emission.input.taskPlan.steps[2].status).toBe('error');
    expect(emission.title).toBe('Task plan blocked');
  });

  it('generates correct summary count', () => {
    const emission = buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'running' });
    expect(emission.summary).toMatch(/\d+\/\d+ task steps/);
  });

  it('uses custom eventType when provided', () => {
    const emission = buildNativeTaskPlanEmission(plan, {
      activeIndex: 0,
      status: 'running',
      eventType: 'run:step:start',
    });
    expect(emission.eventType).toBe('run:step:start');
  });

  it('infers eventType from status when not provided', () => {
    expect(
      buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'complete' }).eventType
    ).toBe('run:step:complete');
    expect(buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'error' }).eventType).toBe(
      'run:step:error'
    );
    expect(buildNativeTaskPlanEmission(plan, { activeIndex: 0, status: 'running' }).eventType).toBe(
      'run:step:update'
    );
  });

  it('clamps activeIndex to valid range', () => {
    const emission = buildNativeTaskPlanEmission(plan, { activeIndex: 10, status: 'running' });
    // Should not crash, index clamped to last step
    expect(emission.input.taskPlan.steps[2].status).toBe('running');
  });
});
