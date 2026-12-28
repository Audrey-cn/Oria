import type { BotTaskRecord, BotTaskResumeReason, BotTaskStatus, BotTaskTier } from './types';

// ---------------------------------------------------------------------------
// Power-save lock
// ---------------------------------------------------------------------------

/**
 * The slice of Electron's `powerSaveBlocker` the ledger needs. The main process
 * injects the real binding; tests inject a mock.
 */
export interface PowerSaveAdapter {
  start(): number;
  stop(id: number): void;
}

const POWER_SAVE_TIERS: readonly BotTaskTier[] = ['long-running', 'overnight'];
const POWER_SAVE_STATUSES: readonly BotTaskStatus[] = ['running', 'retrying'];

/**
 * A task keeps the machine awake only while it is making progress on its own:
 * running, or waiting for an automatic retry. Paused tasks and tasks waiting
 * for a human decision let the machine sleep.
 */
export function taskNeedsPowerSave(task: Pick<BotTaskRecord, 'tier' | 'status'>): boolean {
  return POWER_SAVE_TIERS.includes(task.tier) && POWER_SAVE_STATUSES.includes(task.status);
}

/**
 * Reference-counted owner of a single power-save lock: acquired when the first
 * task needs it, released when the last one stops needing it.
 */
export class PowerSaveGuard {
  private readonly holders = new Set<string>();
  private blockerId: number | null = null;

  constructor(private readonly adapter?: PowerSaveAdapter) {}

  /** Record whether one task needs the lock. Returns whether the lock is held. */
  set(taskId: string, needed: boolean): boolean {
    if (needed) this.holders.add(taskId);
    else this.holders.delete(taskId);
    return this.apply();
  }

  /** Replace the whole holder set, e.g. after startup recovery. */
  sync(tasks: Iterable<Pick<BotTaskRecord, 'id' | 'tier' | 'status'>>): boolean {
    this.holders.clear();
    for (const task of tasks) if (taskNeedsPowerSave(task)) this.holders.add(task.id);
    return this.apply();
  }

  /** Drop every holder and release the lock (application shutdown). */
  dispose(): void {
    this.holders.clear();
    this.apply();
  }

  get holderCount(): number {
    return this.holders.size;
  }

  get isHeld(): boolean {
    return this.blockerId !== null;
  }

  private apply(): boolean {
    if (!this.adapter) return false;
    if (this.holders.size > 0 && this.blockerId === null) {
      try {
        this.blockerId = this.adapter.start();
      } catch {
        // Electron rejects blockers before the app is ready. The next change
        // retries; bookkeeping must not fail a ledger write.
        this.blockerId = null;
      }
    } else if (this.holders.size === 0 && this.blockerId !== null) {
      const id = this.blockerId;
      this.blockerId = null;
      try {
        this.adapter.stop(id);
      } catch {
        /* The blocker is already gone. */
      }
    }
    return this.blockerId !== null;
  }
}

// ---------------------------------------------------------------------------
// Error classification and backoff
// ---------------------------------------------------------------------------

export type BotTaskErrorReason =
  | 'network'
  | 'timeout'
  | 'rate_limited'
  | 'upstream_unavailable'
  | 'auth'
  | 'permission'
  | 'invalid_request'
  | 'not_found'
  | 'cancelled'
  | 'unknown';

export interface BotTaskErrorClassification {
  retryable: boolean;
  /** Credentials or quota require intervention rather than automatic retries. */
  hardBreaker?: boolean;
  reason: BotTaskErrorReason;
  message: string;
  /** HTTP-like status when one could be found. */
  status?: number;
  /** Server-provided wait (`Retry-After`), in milliseconds. */
  retryAfterMs?: number;
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT']);
const PERMISSION_CODES = new Set(['EACCES', 'EPERM']);

// Fatal patterns are tested first: "401 … please retry" must not be retried.
const MESSAGE_RULES: readonly [RegExp, BotTaskErrorReason, boolean][] = [
  [
    /\b(unauthori[sz]ed|unauthenticated|invalid api key|invalid[_ ]token|token (has )?expired|not logged in|login required|authentication (failed|required))\b/i,
    'auth',
    false,
  ],
  [/\b(forbidden|permission denied|access denied|not permitted)\b/i, 'permission', false],
  [
    /\b(bad request|invalid (request|argument|parameter)|malformed|validation failed|unprocessable)\b/i,
    'invalid_request',
    false,
  ],
  [/\b(rate.?limit(ed)?|too many requests|overloaded)\b/i, 'rate_limited', true],
  [
    /\b(timed? ?out|timeout|deadline exceeded|etimedout|esockettimedout|und_err_headers_timeout)\b/i,
    'timeout',
    true,
  ],
  [
    /\b(network (error|is unreachable)|socket hang up|connection (reset|refused|closed|lost)|fetch failed|disconnected|offline|econnreset|econnrefused|econnaborted|enotfound|eai_again|enetunreach|ehostunreach|epipe)\b/i,
    'network',
    true,
  ],
  [
    /\b(bad gateway|service unavailable|gateway time-?out|internal server error|upstream)\b/i,
    'upstream_unavailable',
    true,
  ],
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  const record = asRecord(error);
  if (record && typeof record.message === 'string') return record.message;
  return String(error);
}

function numericStatus(
  record: Record<string, unknown> | null,
  message: string
): number | undefined {
  for (const source of [record, asRecord(record?.response), asRecord(record?.cause)]) {
    for (const key of ['status', 'statusCode', 'httpStatus']) {
      const value = source?.[key];
      if (typeof value === 'number' && value >= 100 && value <= 599) return value;
    }
  }
  const match =
    /\b(?:status|http|code)[ :=]*([1-5]\d\d)\b/i.exec(message) ?? /\b(401|403)\b/.exec(message);
  return match ? Number(match[1]) : undefined;
}

// Stay within Node's supported timer range even for a corrupt server header.
const MAX_RETRY_AFTER_MS = 2_147_483_647;

function retryAfter(record: Record<string, unknown> | null): number | undefined {
  const direct = record?.retryAfterMs;
  if (typeof direct === 'number' && Number.isFinite(direct) && direct >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, direct);
  }
  const headers = asRecord(record?.headers) ?? asRecord(asRecord(record?.response)?.headers);
  const header =
    record?.retryAfter ??
    (typeof headers?.get === 'function' ? headers.get('retry-after') : undefined) ??
    headers?.['retry-after'] ??
    headers?.['Retry-After'];
  if (typeof header === 'number') {
    return Number.isFinite(header) && Number.isInteger(header) && header >= 0
      ? Math.min(MAX_RETRY_AFTER_MS, header * 1000)
      : undefined;
  }
  if (typeof header !== 'string') return undefined;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Math.min(MAX_RETRY_AFTER_MS, Number(value) * 1000);
  // Date.parse also accepts numeric strings such as "1.5"; those are neither
  // integer delta-seconds nor HTTP dates.
  if (!/^[A-Za-z]{3}/.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.min(MAX_RETRY_AFTER_MS, Math.max(0, date - Date.now()))
    : undefined;
}

function fromStatus(status: number): [BotTaskErrorReason, boolean] | null {
  if (status === 401) return ['auth', false];
  if (status === 403) return ['permission', false];
  if (status === 404) return ['not_found', false];
  if (status === 408) return ['timeout', true];
  if (status === 429) return ['rate_limited', true];
  if (status >= 500) return ['upstream_unavailable', true];
  if (status >= 400) return ['invalid_request', false];
  return null;
}

/**
 * Decide whether a failure is worth retrying.
 *
 * Transient: dropped connections, timeouts, 429 rate limits, 5xx upstream
 * trouble. Not recoverable: expired or missing credentials, denied
 * permissions, malformed requests. Anything unrecognised is treated as not
 * retryable, so an unattended task cannot burn its budget on an error nobody
 * understands.
 */
export function classifyRetryableError(error: unknown): BotTaskErrorClassification {
  const record = asRecord(error);
  const message = errorText(error);
  const status = numericStatus(record, message);
  const retryAfterMs = retryAfter(record);
  const build = (
    reason: BotTaskErrorReason,
    retryable: boolean,
    hardBreaker = false
  ): BotTaskErrorClassification => ({
    retryable,
    ...(hardBreaker ? { hardBreaker: true } : {}),
    reason,
    message,
    ...(status !== undefined ? { status } : {}),
    ...(retryable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
  });

  if (record?.name === 'AbortError' || record?.code === 'ABORT_ERR') {
    return build('cancelled', false);
  }
  if (status === 401) return build('auth', false, true);
  if (status === 403) return build('permission', false, true);
  const nativeError = asRecord(record?.error);
  const hardText = [message, record?.code, nativeError?.code, nativeError?.message].join(' ');
  // Providers sometimes report exhausted credit as HTTP 429. The hard stop
  // must win over the transient classification derived from the status.
  if (
    record?.hardBreaker === true ||
    /\b(quota[ _-]exceeded|insufficient[ _-]quota|billing)\b/i.test(hardText)
  ) {
    return build('invalid_request', false, true);
  }
  const byStatus = status === undefined ? null : fromStatus(status);
  if (byStatus) return build(byStatus[0], byStatus[1]);

  const code = typeof record?.code === 'string' ? record.code : asRecord(record?.cause)?.code;
  if (typeof code === 'string') {
    if (code === 'ORIA_CORE_CONFIRMED_ABSENT') return build('upstream_unavailable', true);
    if (TRANSIENT_NETWORK_CODES.has(code)) return build('network', true);
    if (TIMEOUT_CODES.has(code)) return build('timeout', true);
    if (PERMISSION_CODES.has(code)) return build('permission', false);
  }
  for (const [pattern, reason, retryable] of MESSAGE_RULES) {
    if (pattern.test(message)) return build(reason, retryable);
  }
  return build('unknown', false);
}

export interface BackoffOptions {
  /** Delay before the first retry. Default 2 s. */
  baseMs?: number;
  /** Ceiling for the exponential part. Default 5 min. */
  maxMs?: number;
  /** Growth per attempt. Default 2. */
  factor?: number;
  /** Fraction of the delay randomised in both directions, 0–1. Default 0.2. */
  jitter?: number;
  /** Server-provided minimum wait; never undercut. */
  retryAfterMs?: number;
  /** Source of randomness in [0, 1); injectable for tests. */
  random?: () => number;
}

/**
 * Delay before retry number `attempt` (1-based): `baseMs * factor^(attempt-1)`
 * capped at `maxMs`, spread by ±`jitter`, and never shorter than `retryAfterMs`.
 */
export function computeBackoffMs(attempt: number, options: BackoffOptions = {}): number {
  const baseMs = Math.max(0, options.baseMs ?? 2_000);
  const maxMs = Math.max(baseMs, options.maxMs ?? 5 * 60_000);
  const factor = Math.max(1, options.factor ?? 2);
  const jitter = Math.min(1, Math.max(0, options.jitter ?? 0.2));
  const random = options.random ?? Math.random;
  const exponent = Math.max(0, Math.floor(attempt) - 1);
  const capped = Math.min(maxMs, baseMs * factor ** exponent);
  const spread = capped * jitter * (random() * 2 - 1);
  const delay = Math.min(maxMs, Math.max(0, Math.round(capped + spread)));
  return Math.max(delay, Math.round(options.retryAfterMs ?? 0));
}

export type RetryDecision =
  | {
      action: 'retry';
      delayMs: number;
      attempt: number;
      classification: BotTaskErrorClassification;
    }
  | {
      action: 'fail';
      cause: 'not_retryable' | 'retries_exhausted';
      classification: BotTaskErrorClassification;
    };

/** Combine classification, the retry ceiling and backoff into one decision. */
export function decideRetry(input: {
  error: unknown;
  /** Retries already used. */
  retryCount: number;
  maxRetries: number;
  backoff?: BackoffOptions;
}): RetryDecision {
  const classification = classifyRetryableError(input.error);
  if (!classification.retryable) return { action: 'fail', cause: 'not_retryable', classification };
  if (input.retryCount >= input.maxRetries) {
    return { action: 'fail', cause: 'retries_exhausted', classification };
  }
  const attempt = input.retryCount + 1;
  return {
    action: 'retry',
    attempt,
    classification,
    delayMs: computeBackoffMs(attempt, {
      ...input.backoff,
      retryAfterMs: classification.retryAfterMs ?? input.backoff?.retryAfterMs,
    }),
  };
}

export function resumeReasonForError(reason: BotTaskErrorReason): BotTaskResumeReason {
  return reason === 'rate_limited' ? 'rate_limited' : 'transient_error';
}

// ---------------------------------------------------------------------------
// Overnight guardrails
// ---------------------------------------------------------------------------

export const DEFAULT_CHECKPOINT_INTERVAL_MS = 15 * 60_000;

type CheckpointClock = Pick<
  BotTaskRecord,
  'status' | 'budget' | 'checkpoint' | 'startedAt' | 'createdAt'
>;

/** Soft heartbeat: has a running task gone a full interval without a checkpoint? */
export function isCheckpointDue(
  task: CheckpointClock,
  now: number,
  intervalMs: number = task.budget.checkpointIntervalMs
): boolean {
  if (task.status !== 'running') return false;
  const last = Math.max(task.checkpoint?.updatedAt ?? 0, task.startedAt ?? task.createdAt);
  return now - last >= intervalMs;
}

export type BotTaskLimitViolation = {
  reason: Extract<BotTaskResumeReason, 'duration_exceeded' | 'budget_exceeded'>;
  limit: number;
  actual: number;
};

/** Check the wall-clock and token ceilings. `null` means within limits. */
export function checkTaskLimits(
  task: Pick<BotTaskRecord, 'budget' | 'startedAt' | 'tokenUsage'>,
  now: number
): BotTaskLimitViolation | null {
  const { maxTokens, maxDurationMs } = task.budget;
  if (maxTokens !== undefined && task.tokenUsage.total >= maxTokens) {
    return { reason: 'budget_exceeded', limit: maxTokens, actual: task.tokenUsage.total };
  }
  if (task.startedAt !== undefined && now - task.startedAt >= maxDurationMs) {
    return { reason: 'duration_exceeded', limit: maxDurationMs, actual: now - task.startedAt };
  }
  return null;
}

export interface HighRiskAssessment {
  highRisk: boolean;
  /** Short label of the matched rule, for the approval card. */
  rule?: string;
}

const HIGH_RISK_RULES: readonly [string, RegExp][] = [
  ['recursive-delete', /\brm\s+(-\S+\s+)*(-[a-z]*r[a-z]*|--recursive)\b/i],
  ['force-push', /\bgit\s+push\b.*(--force\b|--force-with-lease\b|\s-f\b|\s\+\S+)/i],
  ['history-rewrite', /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|filter-branch|branch\s+-D)\b/i],
  ['privilege-escalation', /(^|[\s;&|])(sudo|doas|su)\s/i],
  ['disk-format', /\b(mkfs(\.\w+)?|fdisk|diskutil\s+erase\w*|format\s+[a-z]:)/i],
  ['raw-disk-write', /\bdd\b.*\bof=\/dev\//i],
  ['pipe-to-shell', /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|k)?sh\b/i],
  ['database-drop', /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i],
  ['unscoped-delete', /\bdelete\s+from\s+\S+\s*(;|$)/i],
  ['publish', /\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b/i],
  ['permission-wide-open', /\bchmod\s+(-[a-z]+\s+)*(777|a\+rwx)\b/i],
  ['system-power', /(^|[;&|]\s*|sudo\s+)(shutdown|reboot|halt|poweroff)\b/i],
  ['process-kill-all', /\b(killall|pkill)\s+-9\b|\bkill\s+-9\s+-1\b/i],
];

/**
 * Flag operations an unattended task must not perform on its own. A match does
 * not stop the task: the caller parks it in `awaiting_approval` and the rest of
 * the pipeline resumes once the user decides.
 */
export function assessOperationRisk(operation: string): HighRiskAssessment {
  for (const [rule, pattern] of HIGH_RISK_RULES) {
    if (pattern.test(operation)) return { highRisk: true, rule };
  }
  return { highRisk: false };
}
