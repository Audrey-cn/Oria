import type { GoalStore, ThreadGoal, ThreadGoalStatus } from '@oria/agent-core';
import { databaseService } from '../../services/database';

function toGoal(
  session: Awaited<ReturnType<typeof databaseService.getSessionById>>
): ThreadGoal | null {
  if (!session?.goal_objective || !session.goal_status || !session.goal_created_at) return null;
  return {
    threadId: session.id,
    objective: session.goal_objective,
    status: session.goal_status,
    tokenBudget: session.goal_token_budget ?? null,
    tokensUsed: session.goal_tokens_used ?? 0,
    timeUsedSeconds: session.goal_time_used_seconds ?? 0,
    createdAt: Date.parse(session.goal_created_at),
    updatedAt: Date.parse(session.goal_updated_at ?? session.goal_created_at),
  };
}

export class DbGoalStore implements GoalStore {
  async get(threadId: string): Promise<ThreadGoal | null> {
    return toGoal(await databaseService.getSessionById(threadId));
  }

  async set(
    threadId: string,
    patch: Partial<Pick<ThreadGoal, 'objective' | 'status' | 'tokenBudget'>>
  ): Promise<ThreadGoal> {
    const existing = await databaseService.getSessionById(threadId);
    if (!existing) throw new Error(`Unknown thread: ${threadId}`);
    const row = await databaseService.setSessionGoal(threadId, {
      ...(patch.objective !== undefined ? { goal_objective: patch.objective } : {}),
      ...(patch.status !== undefined ? { goal_status: patch.status as ThreadGoalStatus } : {}),
      ...(patch.tokenBudget !== undefined ? { goal_token_budget: patch.tokenBudget } : {}),
      ...(patch.status === undefined && !existing.goal_status ? { goal_status: 'active' } : {}),
    });
    const goal = toGoal(row);
    if (!goal) throw new Error('Goal objective is required.');
    return goal;
  }

  async clear(threadId: string): Promise<boolean> {
    return databaseService.clearSessionGoal(threadId);
  }

  async recordUsage(
    threadId: string,
    inputTokens: number,
    outputTokens: number,
    elapsedMs: number
  ): Promise<ThreadGoal | null> {
    return toGoal(
      await databaseService.recordSessionGoalUsage(threadId, inputTokens, outputTokens, elapsedMs)
    );
  }
}
