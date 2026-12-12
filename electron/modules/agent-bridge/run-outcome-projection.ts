export interface RunOutcomeProjection {
  executionStatus: 'completed' | 'interrupted' | 'failed';
  outcomeStatus:
    'satisfied' | 'partial' | 'waiting' | 'blocked' | 'budget_limited' | 'not_evaluated';
  research?: {
    depth?: string;
    receiptCount?: number;
    validationReady?: boolean;
    correctiveAttempts?: number;
    issues?: string[];
  };
}

export function readRunOutcomeProjection(metadata?: Record<string, unknown>): RunOutcomeProjection {
  const executionStatus = ['completed', 'interrupted', 'failed'].includes(
    String(metadata?.executionStatus)
  )
    ? (metadata?.executionStatus as RunOutcomeProjection['executionStatus'])
    : 'completed';
  const outcomeStatus = [
    'satisfied',
    'partial',
    'waiting',
    'blocked',
    'budget_limited',
    'not_evaluated',
  ].includes(String(metadata?.outcomeStatus))
    ? (metadata?.outcomeStatus as RunOutcomeProjection['outcomeStatus'])
    : 'not_evaluated';
  const rawResearch = metadata?.research;
  const research =
    rawResearch && typeof rawResearch === 'object' && !Array.isArray(rawResearch)
      ? (rawResearch as RunOutcomeProjection['research'])
      : undefined;
  return { executionStatus, outcomeStatus, research };
}
