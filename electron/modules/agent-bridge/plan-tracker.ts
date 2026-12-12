/**
 * Agent-driven planning loop (P1 harness). Unlike `taskPlan.ts` — which PASSIVELY
 * infers a one-shot plan from the user's opening message — this tracks a plan the
 * AGENT actively creates and updates via the `update_plan` tool as it works
 * (plan → execute → check off), the way Claude Code's TodoWrite keeps a model on
 * track through multi-step tasks. Structuring the work this way makes every model
 * (especially weak local ones) markedly more reliable on long tasks.
 *
 * This module is the PURE core: a lenient parser (small models emit wildly varied
 * shapes), a renderer, progress, and a per-workspace store. Status vocabulary is
 * aligned with `NativeTaskPlanStep` so the plan can later be emitted as a run event
 * for the existing plan UI without translation.
 */

import type { NativeTaskPlanStep, NativeTaskPlanStepStatus } from './taskPlan';

export type AgentPlanStep = NativeTaskPlanStep;

export interface AgentPlan {
  summary?: string;
  steps: AgentPlanStep[];
  /** Epoch ms of the last update; stamped by the store, not the pure parser. */
  updatedAt?: number;
}

/** Lenient status aliases — small models say "todo"/"doing"/"finished"/etc. */
const STATUS_ALIASES: Record<string, NativeTaskPlanStepStatus> = {
  '': 'pending',
  pending: 'pending',
  todo: 'pending',
  'to-do': 'pending',
  'not-started': 'pending',
  not_started: 'pending',
  notstarted: 'pending',
  waiting: 'pending',
  queued: 'pending',
  running: 'running',
  'in-progress': 'running',
  in_progress: 'running',
  inprogress: 'running',
  progress: 'running',
  active: 'running',
  doing: 'running',
  current: 'running',
  started: 'running',
  complete: 'complete',
  completed: 'complete',
  done: 'complete',
  finished: 'complete',
  closed: 'complete',
  resolved: 'complete',
  error: 'error',
  failed: 'error',
  fail: 'error',
  blocked: 'error',
  skipped: 'error',
};

export function normalizeStatus(raw: unknown): NativeTaskPlanStepStatus {
  if (typeof raw === 'boolean') return raw ? 'complete' : 'pending';
  const key = String(raw ?? '')
    .trim()
    .toLowerCase();
  return STATUS_ALIASES[key] ?? 'pending';
}

const TITLE_KEYS = ['title', 'step', 'name', 'task', 'text', 'description', 'label', 'content'];
const STATUS_KEYS = ['status', 'state', 'done', 'completed'];

function extractTitle(record: Record<string, unknown>): string {
  for (const key of TITLE_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function extractStatus(record: Record<string, unknown>): NativeTaskPlanStepStatus {
  for (const key of STATUS_KEYS) {
    if (key in record) return normalizeStatus(record[key]);
  }
  return 'pending';
}

/** Pull the step array out of the many shapes a model might send. */
function extractStepArray(input: unknown): unknown[] | null {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of ['steps', 'plan', 'todos', 'todo', 'items', 'tasks', 'list']) {
      const value = record[key];
      if (Array.isArray(value)) return value;
    }
  }
  return null;
}

function extractSummary(input: unknown): string | undefined {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const value = (input as Record<string, unknown>).summary;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * Parse a model's plan update into a normalized {@link AgentPlan}, or `null` if no
 * usable step is present. Accepts: `{steps:[...]}` / `{plan|todos|items|tasks:[...]}`
 * / a bare array; each step as a string or an object keyed by any of several common
 * aliases. Ids are deterministic (`step-N`) so tests and renders are stable.
 */
export function normalizePlanInput(input: unknown): AgentPlan | null {
  const rawSteps = extractStepArray(input);
  if (!rawSteps) return null;

  const steps: AgentPlanStep[] = [];
  let hasRunningStep = false;
  for (const raw of rawSteps) {
    let title = '';
    let status: NativeTaskPlanStepStatus = 'pending';
    if (typeof raw === 'string') {
      title = raw.trim();
    } else if (raw && typeof raw === 'object') {
      const record = raw as Record<string, unknown>;
      title = extractTitle(record);
      status = extractStatus(record);
    }
    if (!title) continue;
    if (status === 'running') {
      if (hasRunningStep) status = 'pending';
      else hasRunningStep = true;
    }
    steps.push({ id: `step-${steps.length + 1}`, title, status });
  }

  if (steps.length === 0) return null;
  const summary = extractSummary(input);
  return summary ? { summary, steps } : { steps };
}

const STATUS_MARK: Record<NativeTaskPlanStepStatus, string> = {
  pending: '[ ]',
  running: '[~]',
  complete: '[x]',
  error: '[!]',
};

/** Render a plan as a compact checkbox list for the tool result / model context. */
export function renderPlan(plan: AgentPlan): string {
  const lines = plan.steps.map(
    (step, index) => `${STATUS_MARK[step.status]} ${index + 1}. ${step.title}`
  );
  const { complete, total } = planProgress(plan);
  const header = `Plan (${complete}/${total} done)` + (plan.summary ? ` — ${plan.summary}` : '');
  return [header, ...lines].join('\n');
}

export function planProgress(plan: AgentPlan): { complete: number; total: number } {
  const total = plan.steps.length;
  const complete = plan.steps.filter((step) => step.status === 'complete').length;
  return { complete, total };
}

export function resolvePlanRunState(plan: AgentPlan): {
  eventType: 'run:step:update' | 'run:step:complete' | 'run:step:error';
  status: 'running' | 'complete' | 'error';
} {
  if (plan.steps.some((step) => step.status === 'error')) {
    return { eventType: 'run:step:error', status: 'error' };
  }
  if (plan.steps.every((step) => step.status === 'complete')) {
    return { eventType: 'run:step:complete', status: 'complete' };
  }
  return { eventType: 'run:step:update', status: 'running' };
}

// ── Per-workspace store ───────────────────────────────────────────────────────
// The plan also lives in the conversation (the tool returns it), but a store lets
// the host query the current plan (e.g. to emit a run event for the plan UI later).

const plans = new Map<string, AgentPlan>();

export function setPlan(workspaceKey: string, plan: AgentPlan, updatedAt = Date.now()): AgentPlan {
  const stored: AgentPlan = { ...plan, updatedAt };
  plans.set(workspaceKey, stored);
  return stored;
}

export function getPlan(workspaceKey: string): AgentPlan | undefined {
  return plans.get(workspaceKey);
}

export function clearPlan(workspaceKey: string): void {
  plans.delete(workspaceKey);
}

/** Test-only: reset the whole store. */
export function __resetPlans(): void {
  plans.clear();
}
