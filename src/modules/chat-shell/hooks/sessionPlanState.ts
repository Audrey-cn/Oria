import type { PlanStep } from '../../../entities/run';

export function markPlanStepsComplete(steps: PlanStep[]): PlanStep[] {
  return steps.map((step) => ({
    ...step,
    completed: true,
    failed: false,
    inProgress: false,
  }));
}

export function markPlanStepsFailed(steps: PlanStep[]): PlanStep[] {
  const activeIndex = Math.max(
    0,
    steps.findIndex((step) => step.inProgress)
  );

  return steps.map((step, index) => ({
    ...step,
    failed: index === activeIndex && !step.completed,
    inProgress: false,
  }));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown AgentBridge error';
}
