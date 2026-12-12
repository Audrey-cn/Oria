import { createHash, randomUUID } from 'crypto';
import type { PermissionDecision, PermissionRequest } from './types';

export interface PermissionDecisionAudit {
  id: string;
  requestId: string;
  sessionId: string;
  runId: string;
  toolCallId: string;
  surface: string;
  action: string;
  targetSummaryJson: string;
  runMode: string;
  source: string;
  ruleId: string;
  risk: string;
  decision: string;
  decisionSource: string;
  grantId?: string;
  reviewerOutcomeJson?: string;
  createdAt: string;
}
export interface PermissionAuditStore {
  recordDecision(audit: PermissionDecisionAudit): Promise<PermissionDecisionAudit>;
}
export interface RecordDecisionInput {
  request: PermissionRequest;
  decision: PermissionDecision;
  grantId?: string;
  reviewerOutcome?: unknown;
  id?: string;
  createdAt?: string;
}
const MAX_AUDIT_JSON = 16_384;

/** Best-effort only: no audit construction, serialization, storage, or logger error may escape. */
export async function recordDecision(
  store: PermissionAuditStore,
  input: RecordDecisionInput,
  onOperationalError: (error: Error) => void = (error) =>
    console.warn('[permission-audit]', error.message)
): Promise<PermissionDecisionAudit | null> {
  try {
    const audit: PermissionDecisionAudit = {
      id: input.id ?? randomUUID(),
      requestId: input.request.requestId,
      sessionId: input.request.sessionId,
      runId: input.request.runId,
      toolCallId: input.request.toolCallId,
      surface: input.request.surface,
      action: input.request.action,
      targetSummaryJson: safeSerialize(redactedTargets(input.request.targets)),
      runMode: input.request.runMode,
      source: input.request.source,
      ruleId: input.decision.ruleId,
      risk: input.decision.risk,
      decision: input.decision.decision,
      decisionSource: input.decision.decisionSource,
      grantId: input.grantId,
      reviewerOutcomeJson:
        input.reviewerOutcome === undefined
          ? undefined
          : safeSerialize(input.reviewerOutcome, true),
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    return await store.recordDecision(audit);
  } catch (error) {
    try {
      onOperationalError(error instanceof Error ? error : new Error(String(error)));
    } catch {
      /* best effort */
    }
    return null;
  }
}

function redactedTargets(targets: readonly PermissionRequest['targets'][number][]) {
  return targets.map((target) => ({
    kind: target.kind,
    normalizedValue: target.normalizedValue,
    ...(target.access ? { access: target.access } : {}),
    valueHash: hash(target.value),
  }));
}
function hash(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}
function safeSerialize(value: unknown, redactStrings = false): string {
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(value, (_key, item) => {
      if (typeof item === 'string') return redactStrings ? hash(item) : item;
      if (typeof item === 'bigint') return `[bigint:${item.toString()}]`;
      if (typeof item === 'function' || typeof item === 'symbol') return `[${typeof item}]`;
      if (item && typeof item === 'object') {
        if (seen.has(item)) return '[circular]';
        seen.add(item);
      }
      return item;
    });
    return json && json.length <= MAX_AUDIT_JSON ? json : JSON.stringify({ redacted: 'truncated' });
  } catch {
    return JSON.stringify({ redacted: 'unserializable' });
  }
}
