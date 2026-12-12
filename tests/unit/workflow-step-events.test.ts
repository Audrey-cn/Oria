import { describe, it, expect } from 'vitest';
import { WorkflowEngine, type WorkflowNode, type WorkflowStepEvent } from '@oria/agent-core';

describe('WorkflowEngine live step events', () => {
  it('emits started -> completed / failed in exact lifecycle order with phase metadata', async () => {
    const events: WorkflowStepEvent[] = [];
    const engine = new WorkflowEngine({
      onStepEvent: (event) => events.push(event),
      executor: async ({ stepId }) =>
        stepId === 'broken' ? { output: '', error: 'boom' } : { output: `ok:${stepId}` },
    });

    const root: WorkflowNode = {
      kind: 'phase',
      id: 'wf-root',
      name: 'Build Phase',
      node: {
        kind: 'pipeline',
        id: 'pipe',
        nodes: [
          { kind: 'step', id: 'one', subagentType: 'research', prompt: 'a' },
          { kind: 'step', id: 'broken', subagentType: 'research', prompt: 'b', retries: 0 },
          { kind: 'step', id: 'never', subagentType: 'research', prompt: 'c' },
        ],
      },
    };

    const report = await engine.run(root);

    expect(report.status).toBe('partial');
    expect(events.map((event) => `${event.stepId}:${event.status}`)).toEqual([
      'one:started',
      'one:completed',
      'broken:started',
      'broken:failed',
    ]);
    expect(events.every((event) => event.workflowId === 'wf-root')).toBe(true);
    expect(events.every((event) => event.phase === 'Build Phase')).toBe(true);
    expect(events[0].durationMs).toBe(0);
    expect(events[1].durationMs).toBeGreaterThanOrEqual(0);
    expect(events[1].summary).toBe('ok:one');
    expect(events[3].error).toBe('boom');
  });

  it('defaults workflowId to the root node id and survives a throwing listener', async () => {
    const events: WorkflowStepEvent[] = [];
    let throwOnce = true;
    const engine = new WorkflowEngine({
      onStepEvent: (event) => {
        events.push(event);
        if (throwOnce) {
          throwOnce = false;
          throw new Error('listener failure');
        }
      },
      executor: async () => ({ output: 'ok' }),
    });

    const report = await engine.run({
      kind: 'step',
      id: 'solo',
      subagentType: 'research',
      prompt: 'do it',
    });

    expect(report.status).toBe('complete');
    expect(events.map((event) => event.status)).toEqual(['started', 'completed']);
    expect(events.every((event) => event.workflowId === 'solo')).toBe(true);
  });
});
