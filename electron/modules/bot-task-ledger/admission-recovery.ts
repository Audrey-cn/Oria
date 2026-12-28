/**
 * Wave 22: Native admissionId & prompt.receipt recovery verification policy.
 * Ensures that after bridge disconnects or hard app restarts, tasks with a recorded
 * native admissionId verify execution state BEFORE deciding to adopt, settle, or pause
 * instead of blindly spawning a duplicate side-effect execution.
 */
export interface PersistedAttemptIdentity {
  taskId: string;
  attemptIndex: number;
  sessionId?: string;
  admissionId?: string;
  hasSideEffects?: boolean;
}

export interface NativeAdmissionReceipt {
  submissionId?: string;
  admissionId: string;
  status: 'running' | 'completed' | 'failed' | 'unknown' | 'not_found';
  outputSummary?: string;
  error?: string;
}

/** Only the authenticated, input-specific negative from Core authorizes a retry. */
export type AdmissionProbeResult =
  NativeAdmissionReceipt | { status: 'absent'; submissionId: string } | null;

export type AttemptRecoveryDecision =
  | { action: 'adopt'; reason: string }
  | { action: 'settle'; reason: string; outputSummary?: string }
  | { action: 'retry'; reason: string }
  | { action: 'pause-unknown'; reason: string };

export function evaluateAttemptRecovery(
  attempt: PersistedAttemptIdentity,
  receipt: NativeAdmissionReceipt | null
): AttemptRecoveryDecision {
  if (!attempt.admissionId) {
    if (attempt.hasSideEffects) {
      return {
        action: 'pause-unknown',
        reason: 'Missing admissionId for a side-effecting attempt; require manual verification.',
      };
    }
    return {
      action: 'retry',
      reason: 'Read-only attempt has no native admissionId; safe to re-dispatch.',
    };
  }

  if (!receipt || receipt.admissionId !== attempt.admissionId) {
    return {
      action: 'pause-unknown',
      reason:
        'Could not verify native receipt for recorded admissionId; pausing to prevent duplicate execution.',
    };
  }

  switch (receipt.status) {
    case 'running':
      return { action: 'adopt', reason: 'Native execution is still active; adopt live stream.' };
    case 'completed':
      return {
        action: 'settle',
        reason: 'Native execution already completed; collect existing result without re-running.',
        outputSummary: receipt.outputSummary,
      };
    case 'not_found':
      return attempt.hasSideEffects
        ? {
            action: 'pause-unknown',
            reason: 'Side-effecting admission not found after restart; pausing for verification.',
          }
        : {
            action: 'retry',
            reason: 'Read-only admission not found after restart; safe to retry.',
          };
    case 'failed':
      return attempt.hasSideEffects
        ? {
            action: 'pause-unknown',
            reason: receipt.error || 'Side-effecting attempt failed; pausing before retry.',
          }
        : {
            action: 'retry',
            reason: receipt.error || 'Read-only attempt failed; eligible for retry.',
          };
    case 'unknown':
    default:
      return {
        action: 'pause-unknown',
        reason:
          'Native receipt status is unknown; pausing to protect against duplicate side effects.',
      };
  }
}
