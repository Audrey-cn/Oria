import type { PlanStep, RunBlock } from './types';

export interface WorkbenchStep extends PlanStep {
  skipped?: boolean;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function todoSteps(value: unknown): WorkbenchStep[] | undefined {
  if (typeof value === 'string') {
    try {
      return todoSteps(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  const data = record(value);
  const entries = Array.isArray(value) ? value : (data?.todos ?? data?.steps ?? data?.plan);
  if (!Array.isArray(entries)) return undefined;
  return entries.flatMap((entry, index) => {
    const step = record(entry);
    const description = step?.description ?? step?.content ?? step?.title ?? step?.text;
    if (typeof description !== 'string' || !description.trim()) return [];
    const status = String(step?.status ?? '')
      .toLowerCase()
      .replaceAll('-', '_');
    return [
      {
        id: String(step?.id ?? `todo-${index}`),
        description,
        completed: step?.completed === true || /^(?:complete|completed|done)$/.test(status),
        inProgress: step?.inProgress === true || /^(?:in_progress|running|active)$/.test(status),
        failed: step?.failed === true || /^(?:failed|error)$/.test(status),
        skipped: step?.skipped === true || /^(?:skipped|cancelled|canceled)$/.test(status),
      },
    ];
  });
}

/** Reconstruct the latest checklist snapshot from both live and stored tool blocks. */
export function resolveWorkbenchSteps(
  planSteps: readonly WorkbenchStep[] | undefined,
  blocks: readonly RunBlock[]
): readonly WorkbenchStep[] {
  let latest = planSteps ?? [];
  for (const block of blocks) {
    if (block.steps) latest = block.steps;
    else if (
      /^(?:todo(?:_?write|s)?|update_plan|write_todos)$/i.test(block.toolName ?? block.title)
    ) {
      // A rejected tool call must not advance a durable checklist.
      if (block.status === 'error' || block.error) continue;
      const steps = todoSteps(block.result) ?? todoSteps(block.input);
      if (steps) latest = steps;
    }
  }
  return latest;
}
