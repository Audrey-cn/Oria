export type ThreadGoalStatus =
  | 'active'
  | 'paused'
  | 'blocked'
  | 'usageLimited'
  | 'budgetLimited'
  | 'complete';

export interface ThreadGoal {
  threadId: string;
  objective: string;
  status: ThreadGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface GoalStore {
  get(threadId: string): Promise<ThreadGoal | null>;
  set(
    threadId: string,
    patch: Partial<Pick<ThreadGoal, 'objective' | 'status' | 'tokenBudget'>>
  ): Promise<ThreadGoal>;
  clear(threadId: string): Promise<boolean>;
  recordUsage(
    threadId: string,
    inputTokens: number,
    outputTokens: number,
    elapsedMs: number
  ): Promise<ThreadGoal | null>;
}
