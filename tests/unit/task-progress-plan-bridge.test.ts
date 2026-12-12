import { describe, it, expect } from 'vitest';
import {
  normalizePlanInput,
  resolvePlanRunState,
} from '@electron/modules/agent-bridge/plan-tracker';
import {
  buildTaskProgressFromRunState,
  buildTaskProgressFromThreadTodos,
  resolveTaskProgressForConversation,
} from '@/features/run-activity/model/taskProgress';
import type { RunState, RunStep } from '@/entities/run';

/**
 * Contract test for the update_plan → progress-panel bridge. The agent-bridge emits
 * the model's plan as a `kind: 'plan'` run event whose `input` is shaped
 * `{ taskPlan: { steps }, steps }`; the renderer's task-progress reader must turn
 * that step back into the decomposed checklist (instead of the panel being stuck on
 * "Preparing task progress"). This pins the exact shape the service produces.
 */
function planRunStep(input: Record<string, unknown>): RunStep {
  return { id: 'plan-step', type: 'plan', status: 'running', title: 'Task plan', input };
}

function runStateWith(step: RunStep): RunState {
  return {
    id: 'run-1',
    status: 'running',
    steps: [step],
    completedCount: 0,
    failedCount: 0,
    totalCount: 1,
  };
}

describe('update_plan → task-progress bridge', () => {
  it('projects the persisted thread todo list as the human-readable task plan', () => {
    const progress = buildTaskProgressFromThreadTodos({
      threadId: 'session-1',
      updatedAt: '2026-07-28T00:00:00.000Z',
      items: [
        {
          id: 'inspect',
          content: 'Inspect the summary data flow',
          status: 'completed',
          createdAt: '2026-07-28T00:00:00.000Z',
          updatedAt: '2026-07-28T00:00:01.000Z',
        },
        {
          id: 'implement',
          content: 'Connect the plan to the summary panel',
          status: 'in_progress',
          createdAt: '2026-07-28T00:00:00.000Z',
          updatedAt: '2026-07-28T00:00:02.000Z',
        },
        {
          id: 'verify',
          content: 'Verify the Electron interaction',
          status: 'pending',
          createdAt: '2026-07-28T00:00:00.000Z',
          updatedAt: '2026-07-28T00:00:00.000Z',
        },
      ],
    });

    expect(progress?.steps).toEqual([
      { id: 'inspect', title: 'Inspect the summary data flow', status: 'complete' },
      { id: 'implement', title: 'Connect the plan to the summary panel', status: 'running' },
      { id: 'verify', title: 'Verify the Electron interaction', status: 'pending' },
    ]);
    expect(progress).toMatchObject({
      id: 'thread-todos:session-1',
      completedCount: 1,
      totalCount: 3,
      status: 'running',
    });
  });

  it('presents every persisted todo as done after the owning run completes', () => {
    const progress = buildTaskProgressFromThreadTodos(
      {
        threadId: 'session-complete',
        updatedAt: '2026-07-28T00:00:00.000Z',
        items: [
          {
            id: 'implement',
            content: 'Implement the summary panel',
            status: 'in_progress',
            createdAt: '2026-07-28T00:00:00.000Z',
            updatedAt: '2026-07-28T00:00:00.000Z',
          },
          {
            id: 'verify',
            content: 'Verify the result',
            status: 'pending',
            createdAt: '2026-07-28T00:00:00.000Z',
            updatedAt: '2026-07-28T00:00:00.000Z',
          },
        ],
      },
      { runStatus: 'complete' }
    );

    expect(progress?.status).toBe('complete');
    expect(progress?.steps.every((step) => step.status === 'complete')).toBe(true);
  });

  it('derives terminal plan card states from normalized steps', () => {
    expect(
      resolvePlanRunState({
        steps: [
          { id: 'step-1', title: 'Inspect', status: 'complete' },
          { id: 'step-2', title: 'Verify', status: 'complete' },
        ],
      })
    ).toEqual({ eventType: 'run:step:complete', status: 'complete' });
    expect(
      resolvePlanRunState({
        steps: [{ id: 'step-1', title: 'Inspect', status: 'error' }],
      })
    ).toEqual({ eventType: 'run:step:error', status: 'error' });
  });
  it('keeps at most one step running when a model marks multiple steps in progress', () => {
    const plan = normalizePlanInput({
      steps: [
        { title: 'Inspect files', status: 'in_progress' },
        { title: 'Apply patch', status: 'running' },
        { title: 'Run checks', status: 'pending' },
      ],
    });

    expect(plan?.steps.map((step) => step.status)).toEqual(['running', 'pending', 'pending']);
  });

  it('renders the model plan as decomposed steps with live statuses', () => {
    // What the model sends to update_plan (Codex-style statuses).
    const plan = normalizePlanInput({
      summary: 'Ship the fix',
      steps: [
        { title: 'Scan the repo', status: 'in_progress' },
        { title: 'Apply the patch', status: 'pending' },
        { title: 'Run the gate', status: 'pending' },
      ],
    });
    expect(plan).not.toBeNull();

    // Exactly the `input` shape emitPlanFromToolInput builds in service.ts.
    const input = {
      taskPlan: { source: 'agent-bridge', summary: plan!.summary ?? '', steps: plan!.steps },
      steps: plan!.steps,
    };

    const progress = buildTaskProgressFromRunState(runStateWith(planRunStep(input)));
    expect(progress).toBeDefined();
    expect(progress!.steps.map((s) => s.title)).toEqual([
      'Scan the repo',
      'Apply the patch',
      'Run the gate',
    ]);
    // The in_progress step stays running; the rest are pending. Not stuck pending-all.
    expect(progress!.steps.map((s) => s.status)).toEqual(['running', 'pending', 'pending']);
    expect(progress!.totalCount).toBe(3);
    expect(progress!.status).toBe('running');
  });

  it('marks every step complete when the run finished', () => {
    const plan = normalizePlanInput({
      steps: [
        { title: 'Step one', status: 'done' },
        { title: 'Step two', status: 'done' },
      ],
    });
    const input = {
      taskPlan: { source: 'agent-bridge', summary: '', steps: plan!.steps },
      steps: plan!.steps,
    };
    const step = { ...planRunStep(input), status: 'complete' as const };
    const progress = buildTaskProgressFromRunState({
      ...runStateWith(step),
      status: 'complete',
    });
    expect(progress!.status).toBe('complete');
    expect(progress!.steps.every((s) => s.status === 'complete')).toBe(true);
  });

  it('prefers the live update_plan checklist over static approved steps and stale todos', () => {
    const input = {
      taskPlan: {
        source: 'agent-bridge',
        summary: 'Live implementation plan',
        steps: [
          { id: 'inspect', title: 'Inspect the current implementation', status: 'complete' },
          { id: 'polish', title: 'Polish the summary panel', status: 'running' },
          { id: 'verify', title: 'Verify in Electron', status: 'pending' },
        ],
      },
    };
    const progress = resolveTaskProgressForConversation(
      [
        {
          id: 'approved-plan',
          role: 'assistant',
          content: 'Static approved plan',
          planSteps: [
            {
              id: 'static-step',
              description: 'Static approved step',
              completed: false,
            },
          ],
        },
        {
          id: 'execute-plan',
          role: 'user',
          content: 'Execute approved plan: Static approved plan',
        },
      ],
      runStateWith(planRunStep(input)),
      {
        threadId: 'session-1',
        updatedAt: '2026-07-27T00:00:00.000Z',
        items: [
          {
            id: 'stale',
            content: 'Old persisted todo',
            status: 'in_progress',
            createdAt: '2026-07-27T00:00:00.000Z',
            updatedAt: '2026-07-27T00:00:00.000Z',
          },
        ],
      }
    );

    expect(progress?.steps.map((step) => step.title)).toEqual([
      'Inspect the current implementation',
      'Polish the summary panel',
      'Verify in Electron',
    ]);
    expect(progress?.steps.map((step) => step.status)).toEqual(['complete', 'running', 'pending']);
  });
});
