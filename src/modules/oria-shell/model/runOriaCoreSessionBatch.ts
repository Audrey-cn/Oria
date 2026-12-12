import type { OriaCoreSemanticArchiveOperationView } from './types';

export interface OriaCoreSessionBatchResult {
  succeededIds: string[];
  failedIds: string[];
  errors: string[];
  refreshError?: string;
}

export function projectOriaCoreSemanticArchiveProgress(
  current: OriaCoreSemanticArchiveOperationView,
  progress: {
    operationId: string;
    status: NonNullable<OriaCoreSemanticArchiveOperationView['progress']>;
  }
): OriaCoreSemanticArchiveOperationView {
  if (current.phase !== 'generating') return current;
  if (current.operationId && current.operationId !== progress.operationId) return current;
  return {
    ...current,
    operationId: current.operationId ?? progress.operationId,
    progress: progress.status,
  };
}

export function shouldPreserveActiveOriaCoreSession(
  activeSessionId: string | null,
  requestedSessionIds: readonly string[],
  remainingSessionIds: readonly string[]
): boolean {
  if (!activeSessionId) return false;
  return (
    !requestedSessionIds.includes(activeSessionId) && remainingSessionIds.includes(activeSessionId)
  );
}

export async function runOriaCoreSessionBatch(
  sessionIds: readonly string[],
  mutate: (sessionId: string) => Promise<void>
): Promise<OriaCoreSessionBatchResult> {
  const succeededIds: string[] = [];
  const failedIds: string[] = [];
  const errors: string[] = [];

  for (const sessionId of new Set(sessionIds)) {
    try {
      await mutate(sessionId);
      succeededIds.push(sessionId);
    } catch (cause) {
      failedIds.push(sessionId);
      errors.push(`${sessionId}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  return { succeededIds, failedIds, errors };
}
