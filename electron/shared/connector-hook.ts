export const CONNECTOR_HOOK_SCOPES = ['connector.status.read', 'ui.notice.write'] as const;
export type ConnectorHookScope = (typeof CONNECTOR_HOOK_SCOPES)[number];
export type ConnectorHookAuditStage = 'decision' | 'dispatch' | 'result';
export type ConnectorHookAuditDecision = 'allowed' | 'denied';
export type ConnectorHookAuditResult = 'pending' | 'denied' | 'dispatched' | 'failed';

export interface ConnectorHookConsentResult {
  granted: boolean;
  scopes: readonly ConnectorHookScope[];
}

export interface ConnectorHookRevokeResult {
  revoked: boolean;
}

export interface ConnectorHookAuditRecord {
  sequence: number;
  cursor: string;
  correlationId: string;
  timestamp: string;
  stage: ConnectorHookAuditStage;
  durationMs: number;
  decision: ConnectorHookAuditDecision;
  result: ConnectorHookAuditResult;
}

export interface ConnectorHookAuditPage {
  records: readonly ConnectorHookAuditRecord[];
  nextCursor?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCOPE_SET = new Set<string>(CONNECTOR_HOOK_SCOPES);
const STAGE_SET = new Set(['decision', 'dispatch', 'result']);
const DECISION_SET = new Set(['allowed', 'denied']);
const RESULT_SET = new Set(['pending', 'denied', 'dispatched', 'failed']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

export function serializeConnectorHookConsentResult(value: unknown): ConnectorHookConsentResult {
  if (
    !isRecord(value) ||
    !exactKeys(value, ['granted', 'scopes']) ||
    typeof value.granted !== 'boolean' ||
    !Array.isArray(value.scopes) ||
    value.scopes.some((scope) => typeof scope !== 'string' || !SCOPE_SET.has(scope))
  ) {
    throw new TypeError('Connector Hook consent response is invalid.');
  }
  const scopes = [...new Set(value.scopes as ConnectorHookScope[])].sort();
  return Object.freeze({ granted: value.granted, scopes: Object.freeze(scopes) });
}

export function serializeConnectorHookRevokeResult(value: unknown): ConnectorHookRevokeResult {
  if (!isRecord(value) || !exactKeys(value, ['revoked']) || typeof value.revoked !== 'boolean') {
    throw new TypeError('Connector Hook revoke response is invalid.');
  }
  return Object.freeze({ revoked: value.revoked });
}

function serializeRecord(value: unknown): ConnectorHookAuditRecord {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      'sequence',
      'cursor',
      'correlationId',
      'timestamp',
      'stage',
      'durationMs',
      'decision',
      'result',
    ]) ||
    !Number.isSafeInteger(value.sequence) ||
    Number(value.sequence) <= 0 ||
    typeof value.cursor !== 'string' ||
    !UUID_PATTERN.test(value.cursor) ||
    typeof value.correlationId !== 'string' ||
    !UUID_PATTERN.test(value.correlationId) ||
    typeof value.timestamp !== 'string' ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    typeof value.stage !== 'string' ||
    !STAGE_SET.has(value.stage) ||
    !Number.isSafeInteger(value.durationMs) ||
    Number(value.durationMs) < 0 ||
    Number(value.durationMs) > 60_000 ||
    typeof value.decision !== 'string' ||
    !DECISION_SET.has(value.decision) ||
    typeof value.result !== 'string' ||
    !RESULT_SET.has(value.result)
  ) {
    throw new TypeError('Connector Hook audit record is invalid.');
  }
  return Object.freeze({
    sequence: Number(value.sequence),
    cursor: value.cursor,
    correlationId: value.correlationId,
    timestamp: value.timestamp,
    stage: value.stage as ConnectorHookAuditStage,
    durationMs: Number(value.durationMs),
    decision: value.decision as ConnectorHookAuditDecision,
    result: value.result as ConnectorHookAuditResult,
  });
}

export function serializeConnectorHookAuditPage(value: unknown): ConnectorHookAuditPage {
  if (
    !isRecord(value) ||
    !exactKeys(value, value.nextCursor === undefined ? ['records'] : ['records', 'nextCursor']) ||
    !Array.isArray(value.records) ||
    value.records.length > 100 ||
    (value.nextCursor !== undefined &&
      (typeof value.nextCursor !== 'string' || !UUID_PATTERN.test(value.nextCursor)))
  ) {
    throw new TypeError('Connector Hook audit page is invalid.');
  }
  const records = value.records.map(serializeRecord);
  return Object.freeze({
    records: Object.freeze(records),
    ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
  });
}
