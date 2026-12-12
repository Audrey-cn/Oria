/** Durable group goal contract shared by the main process and renderer. */
export type GroupGoalStageStatus = 'pending' | 'in_progress' | 'done' | 'blocked';
export type GroupGoalStatus = 'aligning' | 'active' | 'stagnated' | 'completed';

export interface GroupStagnationReason {
  code: 'attempts_without_progress';
  params: { count: number; latestResult?: string };
}

export interface GroupGoalLogProgress {
  goalBoundarySeq: number;
  lastConsumedSeq: number;
  lastAttemptId?: string;
  stageRevision: number;
  consumedStageRevision: number;
  attemptStageRevisions?: Record<string, number>;
}

export interface GroupGoalStage {
  id: string;
  title: string;
  ownerBot?: string | null;
  status: GroupGoalStageStatus;
  note?: string;
  updatedAt: number;
}

export interface GroupGoalRecord {
  version: number;
  goalId: string;
  roomId: string;
  title: string;
  criteria: string[];
  stages: GroupGoalStage[];
  status: GroupGoalStatus;
  stagnationCount: number;
  lastProgressAt: number;
  stagnationReason?: GroupStagnationReason;
  logProgress?: GroupGoalLogProgress;
  updatedAt: number;
}

export type BotGoalSaveResult =
  | { ok: true; goal: GroupGoalRecord }
  | { ok: false; conflict: true; current: GroupGoalRecord | undefined };

export interface BotGoalsApi {
  list(): Promise<GroupGoalRecord[]>;
  save(roomId: string, goal: GroupGoalRecord, expectedVersion?: number): Promise<BotGoalSaveResult>;
  remove(roomId: string): Promise<void>;
}
