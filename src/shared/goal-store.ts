/**
 * Minimal reactive store for the current goal, shared between the composer
 * bridge (which sets it via /goal command) and InputArea (which displays it).
 *
 * Uses a subscriber pattern so InputArea can re-render when the goal changes.
 */

export interface GoalData {
  threadId: string;
  objective: string;
  status: string;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
  /** Number of evaluation turns completed. */
  turnsEvaluated?: number;
  /** Most recent evaluator feedback. */
  lastFeedback?: string;
}

type Listener = () => void;

let currentGoal: GoalData | null = null;
const listeners = new Set<Listener>();

export function getGoal(): GoalData | null {
  return currentGoal;
}

export function setGoal(goal: GoalData | null): void {
  currentGoal = goal;
  for (const fn of listeners) fn();
}

/** Update stats on the current goal without replacing it entirely. */
export function updateGoalStats(
  stats: Partial<
    Pick<GoalData, 'turnsEvaluated' | 'lastFeedback' | 'tokensUsed' | 'timeUsedSeconds' | 'status'>
  >
): void {
  if (!currentGoal) return;
  Object.assign(currentGoal, stats);
  currentGoal.updatedAt = Date.now();
  for (const fn of listeners) fn();
}

export function subscribeGoal(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Human-readable elapsed time since goal creation. */
export function formatGoalDuration(goal: GoalData): string {
  const seconds = Math.floor((Date.now() - goal.createdAt) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}
