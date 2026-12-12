import { DbGoalStore } from '../../core/adapters/db-goal-store';

const VALID_STATUSES = [
  'active',
  'paused',
  'blocked',
  'usageLimited',
  'budgetLimited',
  'complete',
] as const;

export type GoalStatus = (typeof VALID_STATUSES)[number];

export interface GoalPatch {
  objective?: string;
  status?: GoalStatus;
  tokenBudget?: number | null;
}

export class GoalService {
  private readonly store = new DbGoalStore();

  async getGoal(sessionId: string): Promise<import('@oria/agent-core').ThreadGoal | null> {
    return this.store.get(sessionId);
  }

  async setGoal(
    sessionId: string,
    patch: GoalPatch
  ): Promise<import('@oria/agent-core').ThreadGoal> {
    const next: GoalPatch = {};
    if (patch.objective !== undefined) {
      if (typeof patch.objective !== 'string' || !patch.objective.trim()) {
        throw new Error('Goal objective is required.');
      }
      next.objective = patch.objective.trim();
    }
    if (patch.status !== undefined) {
      if (!VALID_STATUSES.includes(patch.status)) {
        throw new Error('Invalid goal status.');
      }
      next.status = patch.status;
    }
    if (patch.tokenBudget !== undefined) {
      if (
        patch.tokenBudget !== null &&
        (!Number.isFinite(patch.tokenBudget) || Number(patch.tokenBudget) <= 0)
      ) {
        throw new Error('Token budget must be positive.');
      }
      next.tokenBudget = patch.tokenBudget === null ? null : Math.floor(Number(patch.tokenBudget));
    }
    return this.store.set(sessionId, next);
  }

  async clearGoal(sessionId: string): Promise<{ cleared: boolean }> {
    return { cleared: await this.store.clear(sessionId) };
  }
}
