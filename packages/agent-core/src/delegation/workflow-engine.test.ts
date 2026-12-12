import { describe, it, expect, vi } from 'vitest';
import { SubagentDefinitionRegistry } from './subagent-registry';
import { WorkflowEngine, type WorkflowNode } from './workflow-engine';

describe('WorkflowEngine deterministic orchestrator', () => {
  it('executes nested phase + parallel (bounded concurrency) + pipeline with previousOutput interpolation', async () => {
    const registry = new SubagentDefinitionRegistry();
    registry.define({
      name: 'summarizer',
      description: 'Synthesizes findings',
      systemPrompt: 'Summarize.',
    });

    let inflight = 0;
    let peakInflight = 0;
    const acquiredWorktrees: string[] = [];
    const releasedWorktrees: string[] = [];

    const engine = new WorkflowEngine({
      registry,
      workspaceLifecycle: {
        async acquire(stepId) {
          const wt = `/tmp/wt-${stepId}`;
          acquiredWorktrees.push(wt);
          return wt;
        },
        async release(_stepId, wt) {
          releasedWorktrees.push(wt);
        },
      },
      executor: async ({ stepId, prompt, workspacePath }) => {
        inflight += 1;
        peakInflight = Math.max(peakInflight, inflight);
        await new Promise((r) => setTimeout(r, 10));
        inflight -= 1;
        return {
          output: `[${stepId}${workspacePath ? `@${workspacePath}` : ''}] ${prompt}`,
        };
      },
    });

    const dag: WorkflowNode = {
      kind: 'pipeline',
      id: 'root-pipeline',
      nodes: [
        {
          kind: 'phase',
          id: 'phase-audit',
          name: 'Parallel Audit',
          node: {
            kind: 'parallel',
            id: 'par-1',
            maxConcurrency: 2,
            nodes: [
              { kind: 'step', id: 's1', subagentType: 'research', prompt: 'audit-a' },
              {
                kind: 'step',
                id: 's2',
                subagentType: 'worker',
                prompt: 'patch-b',
                workspaceMode: 'worktree',
              },
              { kind: 'step', id: 's3', subagentType: 'reviewer', prompt: 'review-c' },
            ],
          },
        },
        {
          kind: 'phase',
          id: 'phase-synth',
          name: 'Synthesis',
          node: {
            kind: 'step',
            id: 's4',
            subagentType: 'summarizer',
            prompt: 'SYNTH::{{previousOutput}}',
          },
        },
      ],
    };

    const report = await engine.run(dag);

    expect(report.status).toBe('complete');
    expect(report.totalSteps).toBe(4);
    expect(report.succeededSteps).toBe(4);
    expect(report.failedSteps).toBe(0);
    expect(peakInflight).toBeLessThanOrEqual(2);
    expect(report.phases.map((p) => p.phaseName)).toEqual(['Parallel Audit', 'Synthesis']);
    expect(report.finalOutput).toContain('SYNTH::');
    expect(report.finalOutput).toContain('[s2@/tmp/wt-s2]');
    // Worktree must always be cleaned up after step exits
    expect(acquiredWorktrees).toEqual(['/tmp/wt-s2']);
    expect(releasedWorktrees).toEqual(['/tmp/wt-s2']);
  });

  it('retries transient step failures up to maxRetries and isolates partial parallel failures', async () => {
    const attemptsByStep = new Map<string, number>();
    const engine = new WorkflowEngine({
      executor: async ({ stepId, attempt }) => {
        attemptsByStep.set(stepId, attempt);
        if (stepId === 'flaky' && attempt === 1) {
          return { output: '', error: 'transient timeout' };
        }
        if (stepId === 'broken') {
          throw new Error('permanent failure');
        }
        return { output: `ok:${stepId}` };
      },
    });

    const report = await engine.run({
      kind: 'parallel',
      id: 'par-mixed',
      nodes: [
        { kind: 'step', id: 'flaky', subagentType: 'research', prompt: 'try', retries: 1 },
        { kind: 'step', id: 'broken', subagentType: 'research', prompt: 'fail', retries: 0 },
      ],
    });

    expect(report.status).toBe('partial');
    expect(report.succeededSteps).toBe(1);
    expect(report.failedSteps).toBe(1);
    expect(attemptsByStep.get('flaky')).toBe(2);
    expect(attemptsByStep.get('broken')).toBe(1);
  });

  it('rejects unknown subagent types, duplicate node IDs, and excessive nesting depth before execution', async () => {
    const executor = vi.fn(async () => ({ output: 'never' }));
    const engine = new WorkflowEngine({ executor, maxNestingDepth: 1 });

    await expect(
      engine.run({ kind: 'step', id: 'x', subagentType: 'nonexistent', prompt: 'hi' })
    ).rejects.toThrow(/unknown subagentType/);

    await expect(
      engine.run({
        kind: 'pipeline',
        id: 'dup',
        nodes: [
          { kind: 'step', id: 'same', subagentType: 'research', prompt: 'a' },
          { kind: 'step', id: 'same', subagentType: 'research', prompt: 'b' },
        ],
      })
    ).rejects.toThrow(/Duplicate workflow node id/);

    await expect(
      engine.run({
        kind: 'phase',
        id: 'p1',
        name: 'P1',
        node: {
          kind: 'phase',
          id: 'p2',
          name: 'P2',
          node: { kind: 'step', id: 'deep', subagentType: 'research', prompt: 'too deep' },
        },
      })
    ).rejects.toThrow(/nesting depth/);

    expect(executor).not.toHaveBeenCalled();
  });
});
