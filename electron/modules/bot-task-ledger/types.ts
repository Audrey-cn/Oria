/**
 * Bot task ledger contracts.
 *
 * Everything here is plain JSON: records are persisted verbatim and will later
 * cross the preload boundary unchanged. All timestamps are epoch milliseconds.
 */

export type BotTaskTier = 'short' | 'long' | 'long-running' | 'overnight';

export type BotBackendMode = 'oriaCore' | 'codex-cli' | 'claude-code' | 'worktree';

export type BotTaskStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'paused'
  | 'retrying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const BOT_TASK_TIERS: readonly BotTaskTier[] = [
  'short',
  'long',
  'long-running',
  'overnight',
];

export const BOT_BACKEND_MODES: readonly BotBackendMode[] = [
  'oriaCore',
  'codex-cli',
  'claude-code',
  'worktree',
];

export const BOT_TASK_STATUSES: readonly BotTaskStatus[] = [
  'queued',
  'running',
  'awaiting_approval',
  'paused',
  'retrying',
  'completed',
  'failed',
  'cancelled',
];

export const TERMINAL_BOT_TASK_STATUSES: readonly BotTaskStatus[] = [
  'completed',
  'failed',
  'cancelled',
];

/** Why a task is not simply running, and what a resumer should know. */
export type BotTaskResumeReason =
  | 'interrupted_by_restart'
  | 'rate_limited'
  | 'transient_error'
  | 'attachment_unavailable'
  | 'cli_unconfirmed'
  | 'approval_required'
  | 'duration_exceeded'
  | 'budget_exceeded'
  | 'user_paused';

export interface BotTaskToolPointer {
  name: string;
  /** Backend-specific call id, when one exists. */
  callId?: string;
  summary?: string;
}

export interface BotTaskCheckpoint {
  /** Monotonic stage number chosen by the executor. */
  phase: number;
  summary: string;
  /** Approaches already tried, so a resumed run does not repeat them. */
  attemptedPaths: string[];
  lastTool?: BotTaskToolPointer;
  /** Path of the most recent artifact produced. */
  lastArtifact?: string;
  updatedAt: number;
  resumeReason?: BotTaskResumeReason;
}

export type BotTaskCheckpointInput = Omit<BotTaskCheckpoint, 'updatedAt' | 'attemptedPaths'> & {
  attemptedPaths?: string[];
};

export type BotTaskApprovalDecision = 'approved' | 'rejected';

export interface BotTaskApproval {
  id: string;
  /** Free-form category such as `command`, `file-delete`, `network`. */
  kind: string;
  summary: string;
  /** The exact operation awaiting a decision, when there is one. */
  operation?: string;
  risk: 'normal' | 'high';
  requestedAt: number;
  resolvedAt?: number;
  decision?: BotTaskApprovalDecision;
  note?: string;
}

export interface BotTaskApprovalInput {
  id?: string;
  kind?: string;
  summary: string;
  operation?: string;
  risk?: 'normal' | 'high';
}

export interface BotTaskTokenUsage {
  input: number;
  output: number;
  total: number;
}

export interface BotTaskDiffStats {
  additions: number;
  deletions: number;
  filesChanged?: number;
  branch?: string;
}

/** Bound only by the native executor after session creation. Tool ids are
 * discovery hints until independently re-read under the corresponding owner. */
export interface BotTaskRpeSession {
  sessionId: string;
  profile: string | null;
  workspace: string;
  operationHints: string[];
}

export interface BotTaskOracleCheck {
  state: 'not_applicable' | 'unavailable' | 'pending' | 'checked';
  attempts: number;
  nextRetryAt?: number;
  session?: BotTaskRpeSession;
  receipts?: BotTaskOracleReceipt[];
}

/** Authoritative facts read from RPE Host, independent of executor self-report. */
export interface BotTaskOracleReceipt {
  /** Original background proposal when the verified operation is a claimed child. */
  sourceOperationId?: string;
  /** Older Bot proposals only captured the digest. */
  generation?: number;
  operationId: string;
  proposalId: string | null;
  digest: string | null;
  runId: string | null;
  status: string;
  verifiedAt: number;
  summary?: string;
  artifact?: unknown;
}

/** Structured result card shown when the user comes back to a finished task. */
export interface BotTaskDeliveryBriefing {
  summary: string;
  /** Changed files and produced artifact paths. */
  artifacts: string[];
  diffStats?: BotTaskDiffStats;
  oracleReceipt?: BotTaskOracleReceipt;
  oracleCheck?: BotTaskOracleCheck;
  /** Approvals that were still undecided at delivery time. */
  pendingApprovals: BotTaskApproval[];
  durationMs: number;
  tokenUsage: BotTaskTokenUsage;
  deliveredAt: number;
  /** `null` until the user acknowledges the result. */
  acknowledgedAt: number | null;
}

export interface BotTaskDeliveryInput {
  summary: string;
  artifacts?: string[];
  diffStats?: BotTaskDiffStats;
  oracleReceipt?: BotTaskOracleReceipt;
  oracleCheck?: BotTaskOracleCheck;
  pendingApprovals?: BotTaskApproval[];
  durationMs?: number;
  tokenUsage?: BotTaskTokenUsage;
}

export interface BotTaskBudget {
  /** Wall-clock limit measured from the first `running` transition. */
  maxDurationMs: number;
  /** Automatic retries allowed for transient failures. */
  maxRetries: number;
  /** Soft heartbeat: a checkpoint is due after this much silence. */
  checkpointIntervalMs: number;
  /** Total token ceiling; absent means unlimited. */
  maxTokens?: number;
}

export interface BotTaskErrorInfo {
  message: string;
  /** Reason from `classifyRetryableError`. */
  reason: string;
  retryable: boolean;
  at: number;
}

/** Where a task's terminal and file tools ran. Alias only: never a user, IP or key path. */
export interface BotTaskExecutionTarget {
  /** Terminal backend id, e.g. `local`, `ssh`, `docker`. */
  backend: string;
  /** Friendly SSH host alias when `backend` is `ssh`. */
  hostAlias?: string;
}

/** Independent of metadata.submissionId, which deduplicates creation of the entire task. */
export interface BotNativeInput {
  submissionId: string;
  sessionId: string;
  text: string;
  attachmentIds: string[];
  steerIds: string[];
}

export type BotNativePrompt =
  | { state: 'ready'; includeAttachments: boolean }
  | ({ state: 'pending' | 'absent' } & BotNativeInput)
  | { state: 'accepted'; submissionId: string; sessionId: string };

export interface BotTaskRecord {
  id: string;
  botId: string;
  groupId?: string;
  /** Backend conversation the task runs in, once one exists. */
  sessionId?: string;
  /** Optional project directory; absent means the backend's projectless mode. */
  cwd?: string;
  title: string;
  prompt: string;
  tier: BotTaskTier;
  backend: BotBackendMode;
  status: BotTaskStatus;
  budget: BotTaskBudget;
  createdAt: number;
  updatedAt: number;
  /** First time the task entered `running`. */
  startedAt?: number;
  /** Set when the task reaches a terminal status. */
  finishedAt?: number;
  retryCount: number;
  /** Earliest time a `retrying` task should be picked up again. */
  nextRetryAt?: number;
  resumeReason?: BotTaskResumeReason;
  /** Human-readable note for whoever resumes the task. */
  resumeHint?: string;
  /** Missing on legacy ledgers, where absence alone cannot prove a prompt was never sent. */
  nativePrompt?: BotNativePrompt;
  /** null proves the CLI has not been handed this input. Old ledgers lack this marker. */
  cliDispatch?: { id: string; steerIds: string[] } | null;
  /** Only explicit delivery consumes a note. Status transitions never consume it. */
  pendingSteers?: { id: string; text: string }[];
  /**
   * The process that was executing this task is gone. Set by startup recovery
   * for tasks that could not be moved right away (awaiting approval).
   */
  interruptedByRestart?: boolean;
  lastError?: BotTaskErrorInfo;
  /** Captured when the task starts running; absent on tasks created before this field existed. */
  executionTarget?: BotTaskExecutionTarget;
  checkpoint?: BotTaskCheckpoint;
  approvals: BotTaskApproval[];
  tokenUsage: BotTaskTokenUsage;
  delivery?: BotTaskDeliveryBriefing;
  /** Number of events appended to this task's log; also the last sequence. */
  eventSeq: number;
  metadata?: Record<string, unknown>;
}

export type BotTaskEventType =
  | 'task.created'
  | 'task.session_bound'
  | 'task.transitioned'
  | 'task.checkpoint'
  | 'task.steered'
  | 'task.usage'
  | 'task.approval_requested'
  | 'task.approval_resolved'
  | 'task.retry_scheduled'
  | 'task.guardrail'
  | 'task.recovered'
  | 'task.delivered'
  | 'task.oracle_checked'
  | 'task.acknowledged';

export interface BotTaskEvent {
  /** Per-task sequence starting at 1. */
  seq: number;
  taskId: string;
  type: BotTaskEventType;
  at: number;
  /** Status after the event was applied. */
  status: BotTaskStatus;
  fromStatus?: BotTaskStatus;
  data?: Record<string, unknown>;
}

/** An event before the store assigns its sequence, task id and status. */
export interface BotTaskEventDraft {
  type: BotTaskEventType;
  at: number;
  fromStatus?: BotTaskStatus;
  data?: Record<string, unknown>;
}

export interface BotTaskListFilter {
  botId?: string;
  groupId?: string;
  status?: BotTaskStatus | readonly BotTaskStatus[];
  tier?: BotTaskTier | readonly BotTaskTier[];
  /** Only tasks with a delivered result the user has not acknowledged. */
  unacknowledgedOnly?: boolean;
}

export interface CreateBotTaskInput {
  botId: string;
  backend: BotBackendMode;
  prompt: string;
  title?: string;
  groupId?: string;
  sessionId?: string;
  cwd?: string;
  /** Explicit tier; when absent it is derived from the hints below. */
  tier?: BotTaskTier;
  /** The user asked for unattended overnight execution. */
  overnight?: boolean;
  expectedDurationMs?: number;
  budget?: Partial<BotTaskBudget>;
  /** Per-submission receipt id (`metadata.submissionId`). A non-empty id makes the
   *  submission idempotent: any existing task with the same id is reopened instead of
   *  executed again, whatever its status. */
  metadata?: Record<string, unknown> & { submissionId?: string };
}

export interface BotTaskTransitionMeta {
  /** Free-form note stored in the event log. */
  reason?: string;
  resumeReason?: BotTaskResumeReason;
  resumeHint?: string;
  error?: unknown;
  /** For `retrying`: when the task should run again. */
  nextRetryAt?: number;
  /** For `running`: where the task's terminal and file tools execute. */
  executionTarget?: BotTaskExecutionTarget;
}

/** Published to subscribers after every committed change. */
export interface BotTaskLedgerChange {
  event: BotTaskEvent;
  /** Snapshot after the event; safe to forward over IPC. */
  task: BotTaskRecord;
}

export type BotTaskLedgerListener = (change: BotTaskLedgerChange) => void;

export type BotTaskLedgerErrorCode =
  | 'INVALID_INPUT'
  | 'TASK_NOT_FOUND'
  | 'TASK_EXISTS'
  | 'INVALID_TRANSITION'
  | 'APPROVAL_NOT_FOUND'
  | 'APPROVAL_ALREADY_RESOLVED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_PENDING'
  | 'DELIVERY_NOT_RECORDED'
  | 'DELIVERY_ACKNOWLEDGED';

export class BotTaskLedgerError extends Error {
  readonly code: BotTaskLedgerErrorCode;

  constructor(code: BotTaskLedgerErrorCode, message: string) {
    super(message);
    this.name = 'BotTaskLedgerError';
    this.code = code;
  }
}

export function isTerminalBotTaskStatus(status: BotTaskStatus): boolean {
  return TERMINAL_BOT_TASK_STATUSES.includes(status);
}
