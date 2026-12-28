import { submissionFingerprintOf } from './submission';
import { randomUUID } from 'node:crypto';
import { evaluateAttemptRecovery, type AdmissionProbeResult } from './admission-recovery';
import {
  assessOperationRisk,
  checkTaskLimits,
  decideRetry,
  DEFAULT_CHECKPOINT_INTERVAL_MS,
  isCheckpointDue,
  PowerSaveGuard,
  resumeReasonForError,
  taskNeedsPowerSave,
  classifyRetryableError,
  type BackoffOptions,
  type BotTaskLimitViolation,
  type PowerSaveAdapter,
  type RetryDecision,
} from './overnight-guard';
import { BotTaskLedgerStore, type BotTaskCommit, type BotTaskMutation } from './store';
import {
  BOT_BACKEND_MODES,
  BOT_TASK_STATUSES,
  BOT_TASK_TIERS,
  BotTaskLedgerError,
  isTerminalBotTaskStatus,
  type BotBackendMode,
  type BotNativeInput,
  type BotTaskApproval,
  type BotTaskApprovalDecision,
  type BotTaskApprovalInput,
  type BotTaskBudget,
  type BotTaskCheckpointInput,
  type BotTaskDeliveryInput,
  type BotTaskEvent,
  type BotTaskEventDraft,
  type BotTaskLedgerChange,
  type BotTaskLedgerListener,
  type BotTaskListFilter,
  type BotTaskRecord,
  type BotTaskOracleCheck,
  type BotTaskOracleReceipt,
  type BotTaskStatus,
  type BotTaskTier,
  type BotTaskTokenUsage,
  type BotTaskTransitionMeta,
  type CreateBotTaskInput,
} from './types';

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

/** Legal status changes. Terminal statuses have no way out. */
export const BOT_TASK_TRANSITIONS: Readonly<Record<BotTaskStatus, readonly BotTaskStatus[]>> = {
  queued: ['running', 'paused', 'failed', 'cancelled'],
  running: ['awaiting_approval', 'paused', 'retrying', 'completed', 'failed', 'cancelled'],
  awaiting_approval: ['running', 'paused', 'retrying', 'failed', 'cancelled'],
  paused: ['queued', 'running', 'failed', 'cancelled'],
  retrying: ['running', 'paused', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransitionBotTask(from: BotTaskStatus, to: BotTaskStatus): boolean {
  return BOT_TASK_TRANSITIONS[from].includes(to);
}

// ---------------------------------------------------------------------------
// Tier policy
// ---------------------------------------------------------------------------

export interface BotTaskTierThresholds {
  /** Expected duration from which a task counts as `long`. */
  longMs: number;
  longRunningMs: number;
  overnightMs: number;
  /** Prompt length from which a task counts as `long`. */
  longPromptChars: number;
}

export interface BotTaskLedgerConfig {
  tierThresholds: BotTaskTierThresholds;
  /** Minimum tier implied by a backend when nothing else says more. */
  defaultTierByBackend: Partial<Record<BotBackendMode, BotTaskTier>>;
  budgets: Record<BotTaskTier, BotTaskBudget>;
  backoff: BackoffOptions;
  /**
   * Delays (from entering `awaiting_approval`) at which the user is reminded that a
   * task still waits for a decision. Reminders never decide anything.
   */
  approvalReminderDelaysMs: readonly number[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const DEFAULT_BOT_TASK_LEDGER_CONFIG: BotTaskLedgerConfig = {
  tierThresholds: {
    longMs: 2 * MINUTE,
    longRunningMs: 30 * MINUTE,
    overnightMs: 4 * HOUR,
    longPromptChars: 2_000,
  },
  // An isolated worktree is only worth creating for work that runs a while.
  defaultTierByBackend: { worktree: 'long-running' },
  budgets: {
    short: {
      maxDurationMs: 10 * MINUTE,
      maxRetries: 1,
      checkpointIntervalMs: DEFAULT_CHECKPOINT_INTERVAL_MS,
    },
    long: {
      maxDurationMs: HOUR,
      maxRetries: 3,
      checkpointIntervalMs: DEFAULT_CHECKPOINT_INTERVAL_MS,
    },
    'long-running': {
      maxDurationMs: 6 * HOUR,
      maxRetries: 5,
      checkpointIntervalMs: DEFAULT_CHECKPOINT_INTERVAL_MS,
    },
    overnight: {
      maxDurationMs: 12 * HOUR,
      maxRetries: 8,
      checkpointIntervalMs: DEFAULT_CHECKPOINT_INTERVAL_MS,
    },
  },
  backoff: {},
  approvalReminderDelaysMs: [30 * MINUTE, 2 * HOUR],
};

function higherTier(a: BotTaskTier, b: BotTaskTier): BotTaskTier {
  return BOT_TASK_TIERS.indexOf(a) >= BOT_TASK_TIERS.indexOf(b) ? a : b;
}

/**
 * Pick a tier: an explicit tier wins, then the overnight flag, then the
 * expected duration; otherwise the larger of what the prompt length and the
 * backend imply.
 */
export function resolveBotTaskTier(
  input: Pick<
    CreateBotTaskInput,
    'tier' | 'overnight' | 'expectedDurationMs' | 'prompt' | 'backend'
  >,
  config: Pick<
    BotTaskLedgerConfig,
    'tierThresholds' | 'defaultTierByBackend'
  > = DEFAULT_BOT_TASK_LEDGER_CONFIG
): BotTaskTier {
  if (input.tier) return input.tier;
  if (input.overnight) return 'overnight';
  const thresholds = config.tierThresholds;
  const expected = input.expectedDurationMs;
  if (expected !== undefined) {
    if (expected >= thresholds.overnightMs) return 'overnight';
    if (expected >= thresholds.longRunningMs) return 'long-running';
    return expected >= thresholds.longMs ? 'long' : 'short';
  }
  const byPrompt: BotTaskTier =
    input.prompt.length >= thresholds.longPromptChars ? 'long' : 'short';
  return higherTier(byPrompt, config.defaultTierByBackend[input.backend] ?? 'short');
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface BotTaskLedgerServiceOptions {
  /** Directory for the ledger files. Ignored when `store` is given. */
  rootDir?: string;
  store?: BotTaskLedgerStore;
  /** Omit to run without a power-save lock (tests, headless tools). */
  powerSave?: PowerSaveAdapter;
  now?: () => number;
  createId?: () => string;
  /** Randomness for retry jitter. */
  random?: () => number;
  config?: Partial<BotTaskLedgerConfig>;
}

export interface BotTaskFailureResult {
  task: BotTaskRecord;
  decision: RetryDecision;
}

export type BotTaskOperationGuardResult =
  | { allowed: true; task: BotTaskRecord }
  | { allowed: false; task: BotTaskRecord; approval: BotTaskApproval; rule: string };

export interface BotTaskGuardrailReport {
  task: BotTaskRecord;
  /** The executor should write a checkpoint now. */
  checkpointDue: boolean;
  /** Set when a limit was hit and the task was paused. */
  violation: BotTaskLimitViolation | null;
}

/** Reads what the native runtime knows about an admitted prompt; `null` means "cannot tell". */
export type BotTaskAdmissionProbe = (task: BotTaskRecord) => Promise<AdmissionProbeResult>;

export interface BotTaskRecoveryOptions {
  preserveRetryDeadline?: boolean;
  /**
   * Looks the recorded admission up in the native runtime. Without it (or when it answers
   * `null`) the outcome stays unknown and the task is paused: an admitted prompt is never
   * replayed on a guess.
   */
  probeAdmission?: BotTaskAdmissionProbe;
}

export interface BotTaskRecoveryReport {
  /** Overnight tasks queued for automatic resume. */
  resumable: BotTaskRecord[];
  /** Ordinary tasks parked until the user resumes them. */
  paused: BotTaskRecord[];
  /** Tasks left waiting for an approval whose executor is gone. */
  awaitingApproval: BotTaskRecord[];
  powerSaveHeld: boolean;
}

export interface ResolveApprovalOptions {
  note?: string;
  /**
   * What a rejection does to the task. `resume` (default) lets the pipeline
   * carry on without the rejected operation.
   */
  onReject?: 'resume' | 'pause' | 'cancel';
}

const RESTART_RESUME_HINT =
  'The app restarted while this task was running. Resume it to continue from the last checkpoint.';

const RESTART_ADMISSION_HINT =
  'Check the task session, attachments and previous guidance before choosing Continue. Continue sends a new prompt. Provide previous attachments or guidance again if needed.';
const CLI_REVIEW_HINT =
  'The CLI may have run the task. Review its output and workspace before continuing. Continue starts a new request.';

const ZERO_USAGE: BotTaskTokenUsage = { input: 0, output: 0, total: 0 };

function invalid(message: string): BotTaskLedgerError {
  return new BotTaskLedgerError('INVALID_INPUT', message);
}

function requireText(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw invalid(`${name} must be a non-empty string.`);
  return value;
}

function pendingApprovals(task: BotTaskRecord): BotTaskApproval[] {
  return task.approvals.filter((approval) => approval.decision === undefined);
}

function nonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function sanitizeExecutionTarget(value: BotTaskTransitionMeta['executionTarget']) {
  if (!value || typeof value.backend !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(value.backend))
    return undefined;
  const alias = typeof value.hostAlias === 'string' ? value.hostAlias.trim() : '';
  // Alias only: anything shaped like user@host, an address or a path is dropped.
  const safe = alias && alias.length <= 64 && !/[@/\\:\s]/.test(alias) && !/^[\d.]+$/.test(alias);
  return { backend: value.backend, ...(safe ? { hostAlias: alias } : {}) };
}

export class BotTaskLedgerService {
  private readonly store: BotTaskLedgerStore;
  private readonly powerSave: PowerSaveGuard;
  private readonly listeners = new Set<BotTaskLedgerListener>();
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly random: () => number;
  private readonly config: BotTaskLedgerConfig;

  constructor(options: BotTaskLedgerServiceOptions) {
    if (!options.store && !options.rootDir) throw invalid('Either store or rootDir is required.');
    this.store = options.store ?? new BotTaskLedgerStore(options.rootDir!);
    this.powerSave = new PowerSaveGuard(options.powerSave);
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? randomUUID;
    this.random = options.random ?? Math.random;
    this.config = {
      ...DEFAULT_BOT_TASK_LEDGER_CONFIG,
      ...options.config,
      tierThresholds: {
        ...DEFAULT_BOT_TASK_LEDGER_CONFIG.tierThresholds,
        ...options.config?.tierThresholds,
      },
      budgets: { ...DEFAULT_BOT_TASK_LEDGER_CONFIG.budgets, ...options.config?.budgets },
    };
  }

  // -- Queries --------------------------------------------------------------

  getTask(taskId: string): Promise<BotTaskRecord | undefined> {
    return this.store.get(taskId);
  }

  listTasks(filter?: BotTaskListFilter): Promise<BotTaskRecord[]> {
    return this.store.list(filter);
  }

  async getOverview() {
    const tasks = await this.listTasks();
    return { tasks, recoveryBackupPath: this.store.recoveryBackupPath };
  }

  /** The task's trail, oldest first. Damaged lines are skipped. */
  async getTaskEvents(taskId: string): Promise<BotTaskEvent[]> {
    return (await this.store.readEvents(taskId)).events;
  }

  /** Reminder cadence for tasks parked on an approval (guardrail config). */
  get approvalReminderDelaysMs(): readonly number[] {
    return this.config.approvalReminderDelaysMs;
  }

  /** Whether the power-save lock is currently held. */
  get powerSaveActive(): boolean {
    return this.powerSave.isHeld;
  }

  // -- Subscription ---------------------------------------------------------

  /** Receive every committed change. Returns the unsubscribe function. */
  subscribe(listener: BotTaskLedgerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // -- Lifecycle ------------------------------------------------------------

  async createTask(input: CreateBotTaskInput): Promise<BotTaskRecord> {
    requireText(input?.botId, 'botId');
    requireText(input.prompt, 'prompt');
    if (!BOT_BACKEND_MODES.includes(input.backend)) throw invalid('Unknown backend mode.');
    if (input.tier !== undefined && !BOT_TASK_TIERS.includes(input.tier)) {
      throw invalid('Unknown task tier.');
    }
    const at = this.now();
    const tier = resolveBotTaskTier(input, this.config);
    const title = input.title?.trim() || input.prompt.trim().split('\n')[0].slice(0, 80);
    const defaultBudget = this.config.budgets[tier];
    const override = input.budget;
    const sanitizeRetries = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.min(20, Math.floor(value))
        : fallback;
    const sanitizePositiveBound = (
      value: unknown,
      fallback: number,
      min: number,
      max: number
    ): number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.min(max, Math.max(min, Math.floor(value)))
        : fallback;
    const budget: BotTaskBudget = {
      maxDurationMs: sanitizePositiveBound(
        override?.maxDurationMs,
        defaultBudget.maxDurationMs,
        10,
        72 * HOUR
      ),
      maxRetries: sanitizeRetries(override?.maxRetries, defaultBudget.maxRetries),
      checkpointIntervalMs: sanitizePositiveBound(
        override?.checkpointIntervalMs,
        defaultBudget.checkpointIntervalMs,
        10,
        24 * HOUR
      ),
      ...(typeof override?.maxTokens === 'number' &&
      Number.isFinite(override.maxTokens) &&
      override.maxTokens > 0
        ? { maxTokens: Math.floor(override.maxTokens) }
        : defaultBudget.maxTokens !== undefined
          ? { maxTokens: defaultBudget.maxTokens }
          : {}),
    };
    const record: BotTaskRecord = {
      id: this.createId(),
      botId: input.botId,
      ...(input.groupId ? { groupId: input.groupId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.cwd !== undefined ? { cwd: requireText(input.cwd, 'cwd') } : {}),
      title,
      prompt: input.prompt,
      tier,
      backend: input.backend,
      ...(input.backend === 'oriaCore'
        ? {
            nativePrompt: { state: 'ready', includeAttachments: true } as const,
          }
        : { cliDispatch: null }),
      status: 'queued',
      budget,
      createdAt: at,
      updatedAt: at,
      retryCount: 0,
      approvals: [],
      tokenUsage: { ...ZERO_USAGE },
      eventSeq: 0,
      ...(input.metadata
        ? {
            metadata: {
              ...input.metadata,
              ...(typeof input.metadata.submissionId === 'string' &&
              input.metadata.submissionId.trim()
                ? { submissionFingerprint: submissionFingerprintOf(input) }
                : {}),
            },
          }
        : {}),
    };
    const commit = await this.store.insert(record, [
      { type: 'task.created', at, data: { tier, backend: input.backend } },
    ]);
    return this.published(commit);
  }

  /**
   * Move a task to another status. Illegal moves — anything out of a terminal
   * status, or a move the table above does not list — are rejected with
   * `INVALID_TRANSITION` and nothing is written.
   */
  async transitionTask(
    taskId: string,
    nextStatus: BotTaskStatus,
    meta: BotTaskTransitionMeta = {}
  ): Promise<BotTaskRecord> {
    if (!BOT_TASK_STATUSES.includes(nextStatus)) throw invalid('Unknown task status.');
    return this.mutate(taskId, (task) => this.applyTransition(task, nextStatus, meta));
  }

  /** Persist where the task is, so a later run can pick up from here. */
  async recordCheckpoint(
    taskId: string,
    checkpoint: BotTaskCheckpointInput
  ): Promise<BotTaskRecord> {
    if (!Number.isFinite(checkpoint?.phase)) throw invalid('checkpoint.phase must be a number.');
    requireText(checkpoint.summary, 'checkpoint.summary');
    return this.mutate(taskId, (task) => {
      this.requireActive(task, 'record a checkpoint for');
      const at = this.now();
      task.checkpoint = {
        phase: checkpoint.phase,
        summary: checkpoint.summary,
        attemptedPaths: [...(checkpoint.attemptedPaths ?? task.checkpoint?.attemptedPaths ?? [])],
        ...(checkpoint.lastTool ? { lastTool: checkpoint.lastTool } : {}),
        ...(checkpoint.lastArtifact ? { lastArtifact: checkpoint.lastArtifact } : {}),
        ...(checkpoint.resumeReason ? { resumeReason: checkpoint.resumeReason } : {}),
        updatedAt: at,
      };
      task.updatedAt = at;
      return {
        record: task,
        events: [{ type: 'task.checkpoint', at, data: { checkpoint: task.checkpoint } }],
      };
    });
  }

  /** Record real-time user steering guidance durably so live or resumed attempts inherit it. */
  async recordSteer(taskId: string, text: string): Promise<BotTaskRecord> {
    const trimmed = requireText(text, 'text').slice(0, 8_000);
    return this.mutate(taskId, (task) => {
      if (isTerminalBotTaskStatus(task.status)) {
        throw new BotTaskLedgerError('INVALID_TRANSITION', `Cannot steer a ${task.status} task.`);
      }
      const at = this.now();
      const combined = task.resumeHint ? `${task.resumeHint}\n${trimmed}` : trimmed;
      if ((task.pendingSteers?.length ?? 0) >= 32)
        throw invalid('Too many pending steering notes.');
      (task.pendingSteers ??= []).push({ id: randomUUID(), text: trimmed });
      task.resumeHint = combined.slice(-8_000);
      task.updatedAt = at;
      return {
        record: task,
        events: [{ type: 'task.steered', at, data: { text: trimmed } }],
      };
    });
  }

  async consumeSteer(taskId: string, id: string): Promise<BotTaskRecord> {
    return this.mutate(taskId, (task) => {
      if (!task.pendingSteers?.some((note) => note.id === id)) return null;
      task.pendingSteers = task.pendingSteers.filter((note) => note.id !== id);
      return { record: task };
    });
  }

  /** CLI processes have no durable Core receipt. Fence even a crash during run(). */
  async prepareCli(taskId: string, text: string) {
    const id = randomUUID();
    const record = await this.mutate(taskId, (task) => {
      if (
        task.status !== 'running' ||
        task.cliDispatch ||
        (task.nativePrompt && task.nativePrompt.state !== 'ready')
      )
        throw invalid('Task dispatch changed before CLI startup.');
      if (
        Array.isArray(task.metadata?.attachmentIds) &&
        task.metadata.attachmentIds.length &&
        task.nativePrompt?.includeAttachments !== false
      )
        throw invalid(
          'CLI tasks cannot receive native attachments. Select Oria Core for this task.'
        );
      task.cliDispatch = { id, steerIds: task.pendingSteers?.map((note) => note.id) ?? [] };
      task.updatedAt = this.now();
      return { record: task };
    });
    const notes = record.pendingSteers ?? [];
    return {
      id,
      text: notes.length
        ? `${text}\n\nAdditional user guidance:\n${notes.map((note) => note.text).join('\n')}`
        : text,
    };
  }

  async cliNotStarted(taskId: string, id: string) {
    await this.mutate(taskId, (task) => {
      if (task.cliDispatch?.id !== id || task.status !== 'running')
        throw invalid('CLI attempt changed.');
      task.cliDispatch = null;
      return { record: task };
    });
  }

  /** Persist the exact input before the first possible dispatch. A proven negative reuses it. */
  async prepareNativePrompt(
    taskId: string,
    sessionId: string,
    text: string,
    attachmentIds: string[]
  ): Promise<BotNativeInput> {
    const record = await this.mutate(taskId, (task) => {
      if (
        task.status !== 'running' ||
        task.backend !== 'oriaCore' ||
        task.sessionId !== sessionId ||
        task.cliDispatch
      )
        throw invalid('Task session changed before submission.');
      const previous = task.nativePrompt;
      const notes = task.pendingSteers ?? [];
      if (previous?.state === 'absent') {
        if (
          previous.sessionId !== sessionId ||
          notes.length !== previous.steerIds.length ||
          notes.some((note, i) => note.id !== previous.steerIds[i])
        )
          throw invalid('Task input changed before retry.');
        task.nativePrompt = { ...previous, state: 'pending' };
      } else {
        if (previous && previous.state !== 'ready') throw invalid('Task submission is unresolved.');
        task.nativePrompt = {
          state: 'pending',
          sessionId,
          submissionId: randomUUID(),
          text: notes.length
            ? `${text}\n\nAdditional user guidance:\n${notes.map((note) => note.text).join('\n')}`
            : text,
          attachmentIds,
          steerIds: notes.map((note) => note.id),
        };
      }
      if (task.metadata) delete task.metadata.admissionId;
      if ('admissionId' in task) delete task.admissionId;
      task.updatedAt = this.now();
      return {
        record: task,
        events: [
          {
            type: 'task.session_bound',
            at: task.updatedAt,
            data: { sessionId, submissionId: task.nativePrompt.submissionId },
          },
        ],
      };
    });
    if (record.nativePrompt?.state !== 'pending') throw invalid('Task submission was not saved.');
    return record.nativePrompt;
  }

  private acknowledgeNativePrompt(task: BotTaskRecord, admissionId?: string) {
    const input = task.nativePrompt;
    if (input?.state === 'pending' || input?.state === 'absent') {
      task.pendingSteers = task.pendingSteers?.filter((note) => !input.steerIds.includes(note.id));
      task.nativePrompt = {
        state: 'accepted',
        sessionId: input.sessionId,
        submissionId: input.submissionId,
      };
    }
    if (admissionId) task.metadata = { ...task.metadata, admissionId };
  }

  /** Only a failed local attachment read proves the submit callback was never reached. */
  async pauseForMissingAttachment(
    taskId: string,
    submissionId: string,
    error: Error
  ): Promise<BotTaskRecord> {
    return this.mutate(taskId, (task) => {
      const input = task.nativePrompt;
      if (
        task.status !== 'running' ||
        input?.state !== 'pending' ||
        input.submissionId !== submissionId ||
        !input.attachmentIds.length
      )
        return null;
      task.nativePrompt = { state: 'ready', includeAttachments: true };
      return this.applyTransition(task, 'paused', {
        reason: 'attachment_unavailable',
        resumeReason: 'attachment_unavailable',
        resumeHint:
          'An attachment could not be read. Nothing was sent. Restore the attachment and resume, or start a new task with the file selected again.',
        error,
      });
    });
  }

  async acceptNativePrompt(
    taskId: string,
    submissionId: string,
    admissionId?: string
  ): Promise<BotTaskRecord> {
    return this.mutate(taskId, (task) => {
      const input = task.nativePrompt;
      if (input?.state !== 'pending' || input.submissionId !== submissionId) return null;
      this.acknowledgeNativePrompt(task, admissionId);
      task.updatedAt = this.now();
      return {
        record: task,
        events: [
          {
            type: 'task.session_bound',
            at: task.updatedAt,
            data: { sessionId: task.sessionId, admissionId },
          },
        ],
      };
    });
  }

  /** Add token usage reported by the executor to the task's running total. */
  async recordUsage(taskId: string, delta: Partial<BotTaskTokenUsage>): Promise<BotTaskRecord> {
    return this.mutate(taskId, (task) => {
      this.requireActive(task, 'record usage for');
      const input = nonNegative(delta.input);
      const output = nonNegative(delta.output);
      const total = nonNegative(delta.total) || input + output;
      if (!input && !output && !total) return null;
      const at = this.now();
      task.tokenUsage = {
        input: task.tokenUsage.input + input,
        output: task.tokenUsage.output + output,
        total: task.tokenUsage.total + total,
      };
      task.updatedAt = at;
      return { record: task, events: [{ type: 'task.usage', at, data: { ...task.tokenUsage } }] };
    });
  }

  /** Persist the backend conversation and any native admission for this attempt. */
  async bindSession(
    taskId: string,
    sessionId: string,
    admissionId?: string
  ): Promise<BotTaskRecord> {
    requireText(sessionId, 'sessionId');
    if (admissionId !== undefined) requireText(admissionId, 'admissionId');
    return this.mutate(taskId, (task) => {
      this.requireActive(task, 'bind a session to');
      const changedSession = task.sessionId !== sessionId;
      if (!changedSession && (!admissionId || task.metadata?.admissionId === admissionId)) {
        return null;
      }
      const at = this.now();
      task.sessionId = sessionId;
      if (changedSession && 'admissionId' in task) delete task.admissionId;
      if (admissionId) task.metadata = { ...task.metadata, admissionId };
      else if (changedSession && task.metadata?.admissionId !== undefined) {
        const { admissionId: _previous, ...metadata } = task.metadata;
        task.metadata = metadata;
      }
      task.updatedAt = at;
      return {
        record: task,
        events: [
          {
            type: 'task.session_bound',
            at,
            data: { sessionId, ...(admissionId ? { admissionId } : {}) },
          },
        ],
      };
    });
  }

  // -- Approvals ------------------------------------------------------------

  /** Park the task until the user decides. The task is not stopped. */
  async requestApproval(taskId: string, approval: BotTaskApprovalInput): Promise<BotTaskRecord> {
    requireText(approval?.summary, 'approval.summary');
    return this.mutate(taskId, (task) => this.applyApprovalRequest(task, approval));
  }

  /**
   * Record the user's decision. Once no approval is left undecided the task
   * goes back to work — or, if its executor died in a restart, to the same
   * recoverable status startup recovery would have given it.
   */
  async resolveApproval(
    taskId: string,
    approvalId: string,
    decision: BotTaskApprovalDecision,
    options: ResolveApprovalOptions = {}
  ): Promise<BotTaskRecord> {
    if (decision !== 'approved' && decision !== 'rejected') throw invalid('Unknown decision.');
    return this.mutate(taskId, (task) => {
      const approval = task.approvals.find((item) => item.id === approvalId);
      if (!approval) {
        throw new BotTaskLedgerError('APPROVAL_NOT_FOUND', `Approval ${approvalId} not found.`);
      }
      if (approval.decision !== undefined) {
        throw new BotTaskLedgerError(
          'APPROVAL_ALREADY_RESOLVED',
          `Approval ${approvalId} was already ${approval.decision}.`
        );
      }
      // The executor may already be gone (finished, failed or cancelled). A
      // late decision must not become an authoritative approval on a dead task.
      if (isTerminalBotTaskStatus(task.status)) {
        throw new BotTaskLedgerError(
          'APPROVAL_EXPIRED',
          `Approval ${approvalId} expired because task ${task.id} is already ${task.status}.`
        );
      }
      const at = this.now();
      approval.decision = decision;
      approval.resolvedAt = at;
      if (options.note) approval.note = options.note;
      task.updatedAt = at;
      const events: BotTaskEventDraft[] = [
        { type: 'task.approval_resolved', at, data: { approvalId, decision } },
      ];
      if (task.status !== 'awaiting_approval') return { record: task, events };

      const onReject = decision === 'rejected' ? (options.onReject ?? 'resume') : 'resume';
      let next: { status: BotTaskStatus; meta: BotTaskTransitionMeta } | null = null;
      if (onReject === 'cancel') {
        next = { status: 'cancelled', meta: { reason: 'approval_rejected' } };
      } else if (onReject === 'pause') {
        next = {
          status: 'paused',
          meta: { reason: 'approval_rejected', resumeReason: 'user_paused' },
        };
      } else if (pendingApprovals(task).length === 0) {
        next = task.interruptedByRestart
          ? this.restartRecoveryTarget(task)
          : { status: 'running', meta: { reason: `approval_${decision}` } };
      }
      if (!next) return { record: task, events };
      const moved = this.applyTransition(task, next.status, next.meta, { skipApprovalCheck: true });
      return { record: moved.record, events: [...events, ...(moved.events ?? [])] };
    });
  }

  /**
   * Overnight safety gate for one operation. High-risk operations park the
   * task in `awaiting_approval`; everything else is allowed straight away.
   */
  async guardOperation(
    taskId: string,
    operation: string,
    details?: Partial<Pick<BotTaskApprovalInput, 'kind' | 'summary'>>
  ): Promise<BotTaskOperationGuardResult> {
    requireText(operation, 'operation');
    const risk = assessOperationRisk(operation);
    if (!risk.highRisk) {
      const task = await this.store.get(taskId);
      if (!task) throw new BotTaskLedgerError('TASK_NOT_FOUND', `Task ${taskId} not found.`);
      return { allowed: true, task };
    }
    const rule = risk.rule ?? 'high-risk';
    const id = this.createId();
    const task = await this.mutate(taskId, (current) =>
      this.applyApprovalRequest(current, {
        id,
        kind: details?.kind ?? 'command',
        summary: details?.summary ?? `High-risk operation (${rule}) needs approval.`,
        operation,
        risk: 'high',
      })
    );
    const approval = task.approvals.find((item) => item.id === id)!;
    return { allowed: false, task, approval, rule };
  }

  // -- Failure handling -----------------------------------------------------

  /**
   * Report an execution failure. Transient errors schedule a retry with
   * exponential backoff until the task's retry budget runs out; errors that
   * cannot recover fail the task immediately.
   */
  async recordFailure(taskId: string, error: unknown): Promise<BotTaskFailureResult> {
    let decision!: RetryDecision;
    const task = await this.mutate(taskId, (current) => {
      this.requireActive(current, 'record a failure for');
      decision = decideRetry({
        error,
        retryCount: current.retryCount,
        maxRetries: current.budget.maxRetries,
        backoff: { ...this.config.backoff, random: this.random },
      });
      if (decision.action === 'fail') {
        return this.applyTransition(current, 'failed', { error, reason: decision.cause });
      }
      const at = this.now();
      const nextRetryAt = at + decision.delayMs;
      const resumeReason = resumeReasonForError(decision.classification.reason);
      const moved =
        current.status === 'retrying'
          ? { record: current, events: [] }
          : this.applyTransition(current, 'retrying', { error, resumeReason, nextRetryAt });
      const record = moved.record;
      record.retryCount = decision.attempt;
      record.nextRetryAt = nextRetryAt;
      record.resumeReason = resumeReason;
      record.lastError = this.errorInfo(error, at);
      record.updatedAt = at;
      return {
        record,
        events: [
          ...(moved.events ?? []),
          {
            type: 'task.retry_scheduled',
            at,
            data: {
              attempt: decision.attempt,
              delayMs: decision.delayMs,
              nextRetryAt,
              reason: decision.classification.reason,
            },
          },
        ],
      };
    });
    return { task, decision };
  }

  /**
   * Periodic guardrail check for a running task. Reports whether a checkpoint
   * is due, and pauses the task (it does not fail it) when it has used up its
   * time or token budget.
   */
  async evaluateGuardrails(taskId: string): Promise<BotTaskGuardrailReport> {
    let checkpointDue = false;
    let violation: BotTaskLimitViolation | null = null;
    const task = await this.mutate(taskId, (current) => {
      if (current.status !== 'running') return null;
      const at = this.now();
      checkpointDue = isCheckpointDue(current, at);
      violation = checkTaskLimits(current, at);
      if (!violation) return null;
      const moved = this.applyTransition(current, 'paused', {
        reason: violation.reason,
        resumeReason: violation.reason,
        resumeHint: `Paused after reaching its ${
          violation.reason === 'budget_exceeded' ? 'token budget' : 'time limit'
        }. Raise the limit or resume to continue.`,
      });
      return {
        record: moved.record,
        events: [...(moved.events ?? []), { type: 'task.guardrail', at, data: { ...violation } }],
      };
    });
    return { task, checkpointDue, violation };
  }

  // -- Delivery -------------------------------------------------------------

  /**
   * Attach the structured result. A task that is still running is completed by
   * this call; one that already ended (also failed or cancelled, to hand over
   * partial work) just gets the briefing attached.
   */
  async recordDelivery(taskId: string, briefing: BotTaskDeliveryInput): Promise<BotTaskRecord> {
    requireText(briefing?.summary, 'briefing.summary');
    return this.mutate(taskId, (task) => {
      if (task.delivery && task.delivery.acknowledgedAt !== null) {
        throw new BotTaskLedgerError(
          'DELIVERY_ACKNOWLEDGED',
          'The result was already acknowledged and cannot be replaced.'
        );
      }
      const at = this.now();
      const events: BotTaskEventDraft[] = [];
      let record = task;
      if (!isTerminalBotTaskStatus(task.status)) {
        const moved = this.applyTransition(task, 'completed', { reason: 'delivered' });
        record = moved.record;
        events.push(...(moved.events ?? []));
      }
      record.delivery = {
        summary: briefing.summary,
        artifacts: [...new Set(briefing.artifacts ?? [])],
        ...(briefing.diffStats ? { diffStats: briefing.diffStats } : {}),
        ...(briefing.oracleCheck ? { oracleCheck: briefing.oracleCheck } : {}),
        ...(briefing.oracleReceipt ? { oracleReceipt: briefing.oracleReceipt } : {}),
        pendingApprovals: briefing.pendingApprovals ?? pendingApprovals(record),
        durationMs:
          briefing.durationMs ??
          Math.max(0, (record.finishedAt ?? at) - (record.startedAt ?? record.createdAt)),
        tokenUsage: briefing.tokenUsage ?? { ...record.tokenUsage },
        deliveredAt: at,
        acknowledgedAt: null,
      };
      record.updatedAt = at;
      events.push({
        type: 'task.delivered',
        at,
        data: { artifacts: record.delivery.artifacts.length },
      });
      return { record, events };
    });
  }

  /** Enrich a delivered result without replacing the briefing or acknowledgement. */
  async updateOracleCheck(
    taskId: string,
    expected: BotTaskOracleCheck,
    check: BotTaskOracleCheck,
    receipt?: BotTaskOracleReceipt
  ): Promise<BotTaskRecord> {
    return this.mutate(taskId, (task) => {
      const delivery = task.delivery;
      const current = delivery?.oracleCheck;
      if (
        task.status !== 'completed' ||
        !delivery ||
        !current ||
        current.nextRetryAt !== expected.nextRetryAt ||
        current.attempts !== expected.attempts ||
        current.session?.sessionId !== expected.session?.sessionId
      )
        return null;
      const at = this.now();
      delivery.oracleCheck = check;
      if (receipt) delivery.oracleReceipt = receipt;
      else delete delivery.oracleReceipt;
      task.updatedAt = at;
      return {
        record: task,
        events: [
          {
            type: 'task.oracle_checked',
            at,
            data: { state: check.state, attempts: check.attempts },
          },
        ],
      };
    });
  }

  /** Mark the result as collected by the user. Repeating the call is harmless. */
  async acknowledgeDelivery(taskId: string): Promise<BotTaskRecord> {
    return this.mutate(taskId, (task) => {
      if (!task.delivery) {
        throw new BotTaskLedgerError('DELIVERY_NOT_RECORDED', 'This task has no result yet.');
      }
      if (task.delivery.acknowledgedAt !== null) return null;
      const at = this.now();
      task.delivery.acknowledgedAt = at;
      task.updatedAt = at;
      return { record: task, events: [{ type: 'task.acknowledged', at }] };
    });
  }

  // -- Startup recovery -----------------------------------------------------

  /**
   * Call once after the application starts. Tasks the previous process left
   * `running` or `retrying` have no executor any more:
   *
   * - overnight tasks become `retrying` with `interrupted_by_restart`, due
   *   immediately, unless an admission needs verification;
   * - other tasks become `paused` with a hint, and wait for the user;
   * - tasks awaiting approval stay put, flagged so that the eventual decision
   *   leads to the same recoverable status instead of a phantom `running`.
   *
   * Finally the power-save lock is brought in line with what is left.
   */
  async recoverOnStartup(options: BotTaskRecoveryOptions = {}): Promise<BotTaskRecoveryReport> {
    const report: BotTaskRecoveryReport = {
      resumable: [],
      paused: [],
      awaitingApproval: [],
      powerSaveHeld: false,
    };
    const stranded = await this.store.list({
      status: ['running', 'retrying', 'awaiting_approval'],
    });
    // Oldest first, so subscribers see recovery in creation order.
    stranded.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
    for (const candidate of stranded) {
      let receipt: AdmissionProbeResult = null;
      if (
        options.probeAdmission &&
        !this.cliNeedsReview(candidate) &&
        (candidate.status === 'running' || candidate.status === 'retrying') &&
        this.admissionNeedsVerification(candidate)
      ) {
        // A failed or hung probe is "cannot tell", which keeps the conservative pause.
        receipt = await options.probeAdmission(candidate).catch(() => null);
      }
      const task = await this.mutate(candidate.id, (current) => {
        const at = this.now();
        if (current.status === 'awaiting_approval') {
          if (current.interruptedByRestart) return null;
          current.interruptedByRestart = true;
          current.updatedAt = at;
          return {
            record: current,
            events: [{ type: 'task.recovered', at, data: { action: 'flagged' } }],
          };
        }
        if (current.status !== 'running' && current.status !== 'retrying') return null;
        const target = this.restartRecoveryTarget(current, receipt);
        if (target.settled) {
          const settled = this.applyRecoverySettle(current, target.settled, at);
          return {
            record: settled.record,
            events: [
              ...(settled.events ?? []),
              {
                type: 'task.recovered',
                at,
                fromStatus: candidate.status,
                data: { action: 'completed', tier: current.tier },
              },
            ],
          };
        }
        if (
          options.preserveRetryDeadline &&
          current.status === 'retrying' &&
          target.status === 'retrying'
        ) {
          target.meta.nextRetryAt = Math.max(at, current.nextRetryAt ?? at);
        }
        const moved =
          current.status === target.status
            ? this.annotate(current, target.meta, at)
            : this.applyTransition(current, target.status, target.meta);
        if (moved.record.checkpoint) {
          moved.record.checkpoint = {
            ...moved.record.checkpoint,
            resumeReason: 'interrupted_by_restart',
          };
        }
        return {
          record: moved.record,
          events: [
            ...(moved.events ?? []),
            {
              type: 'task.recovered',
              at,
              fromStatus: candidate.status,
              data: { action: target.status, tier: current.tier },
            },
          ],
        };
      });
      if (task.status === 'retrying') report.resumable.push(task);
      else if (task.status === 'paused') report.paused.push(task);
      else if (task.status === 'awaiting_approval') report.awaitingApproval.push(task);
    }
    report.powerSaveHeld = this.powerSave.sync(await this.store.list());
    return report;
  }

  /** Release the power-save lock; call when the application quits. */
  dispose(): void {
    this.powerSave.dispose();
    this.listeners.clear();
  }

  // -- Internals ------------------------------------------------------------

  private async mutate(
    taskId: string,
    mutator: (task: BotTaskRecord) => BotTaskMutation | null
  ): Promise<BotTaskRecord> {
    return this.published(await this.store.update(taskId, mutator));
  }

  private published(commit: BotTaskCommit): BotTaskRecord {
    if (!commit.events.length) return commit.record;
    this.powerSave.set(commit.record.id, taskNeedsPowerSave(commit.record));
    for (const event of commit.events) {
      const change: BotTaskLedgerChange = { event, task: commit.record };
      for (const listener of [...this.listeners]) {
        try {
          listener(change);
        } catch {
          // A faulty subscriber must not break the ledger or other subscribers.
        }
      }
    }
    return commit.record;
  }

  private requireActive(task: BotTaskRecord, action: string): void {
    if (isTerminalBotTaskStatus(task.status)) {
      throw new BotTaskLedgerError(
        'INVALID_TRANSITION',
        `Cannot ${action} a task that is already ${task.status}.`
      );
    }
  }

  private errorInfo(error: unknown, at: number): NonNullable<BotTaskRecord['lastError']> {
    const { message, reason, retryable } = classifyRetryableError(error);
    return { message, reason, retryable, at };
  }

  private recordedAdmissionId(task: BotTaskRecord): string | undefined {
    const admissionId =
      task.metadata?.admissionId ?? ('admissionId' in task ? task.admissionId : undefined);
    return typeof admissionId === 'string' && admissionId.trim() ? admissionId : undefined;
  }

  admissionNeedsVerification(task: BotTaskRecord): boolean {
    return (
      this.cliNeedsReview(task) ||
      this.recordedAdmissionId(task) !== undefined ||
      (task.backend === 'oriaCore' && task.nativePrompt?.state !== 'ready')
    );
  }

  private cliNeedsReview(task: BotTaskRecord) {
    return !!task.cliDispatch || (task.backend !== 'oriaCore' && task.cliDispatch === undefined);
  }

  async pauseUnconfirmedCli(taskId: string, error: unknown) {
    return this.transitionTask(taskId, 'paused', {
      reason: 'cli_unconfirmed',
      resumeReason: 'cli_unconfirmed',
      resumeHint: CLI_REVIEW_HINT,
      error,
    });
  }

  /** Failures after dispatch share the startup policy, even with a retry budget left. */
  async recoverNativeFailure(
    taskId: string,
    receipt: AdmissionProbeResult,
    error: unknown
  ): Promise<BotTaskRecord> {
    const checked = await this.mutate(taskId, (task) => {
      if (task.status !== 'running' && task.status !== 'awaiting_approval') return null;
      const target = this.restartRecoveryTarget(task, receipt);
      if (task.status === 'running' && task.nativePrompt?.state === 'absent')
        return { record: task };
      if (target.settled && task.status === 'running')
        return this.applyRecoverySettle(task, target.settled, this.now());
      return this.applyTransition(task, 'paused', {
        reason: 'admission_unverified',
        resumeReason: 'transient_error',
        resumeHint: RESTART_ADMISSION_HINT,
        error,
      });
    });
    if (checked.nativePrompt?.state !== 'absent' || checked.status !== 'running') return checked;
    // The outbox raises UNKNOWN on a lost ACK even when a later fresh lookup proves absence.
    const failure =
      error instanceof Error && error.message === 'ORIA_CORE_ADMISSION_UNKNOWN'
        ? Object.assign(new Error('Oria Core confirmed that the request was not admitted.'), {
            code: 'ORIA_CORE_CONFIRMED_ABSENT',
          })
        : error;
    return (await this.recordFailure(taskId, failure)).task;
  }

  private restartRecoveryTarget(
    task: BotTaskRecord,
    receipt: AdmissionProbeResult = null
  ): {
    status: BotTaskStatus;
    meta: BotTaskTransitionMeta;
    /** The native runtime proved the admitted prompt finished: settle instead of re-running. */
    settled?: { outputSummary?: string };
  } {
    if (this.cliNeedsReview(task)) {
      return {
        status: 'paused',
        meta: {
          reason: 'cli_unconfirmed',
          resumeReason: 'cli_unconfirmed',
          resumeHint: CLI_REVIEW_HINT,
        },
      };
    }
    const input = task.nativePrompt;
    // A prior negative is never evidence for the next connection or application run.
    if (input?.state === 'absent') input.state = 'pending';
    const expected = input && input.state !== 'ready' ? input.submissionId : undefined;
    const recorded = this.recordedAdmissionId(task);
    const matched =
      expected &&
      input &&
      input.state !== 'ready' &&
      input.sessionId === task.sessionId &&
      receipt?.submissionId === expected;
    if (matched && receipt?.status === 'absent' && !recorded && input.state === 'pending') {
      input.state = 'absent';
    } else if (this.admissionNeedsVerification(task)) {
      const verified =
        receipt &&
        receipt.status !== 'absent' &&
        (expected ? matched : recorded && recorded === receipt.admissionId)
          ? receipt
          : null;
      const admissionId = recorded ?? verified?.admissionId;
      if (
        verified &&
        admissionId &&
        verified.admissionId === admissionId &&
        (verified.status === 'completed' || verified.status === 'running')
      )
        this.acknowledgeNativePrompt(task, admissionId);
      // An admission ID proves submission. Agent turns may have side effects, so only a
      // verified native receipt can settle the task; anything else is an unknown outcome.
      const decision = evaluateAttemptRecovery(
        {
          taskId: task.id,
          attemptIndex: task.retryCount,
          sessionId: task.sessionId,
          admissionId,
          hasSideEffects: true,
        },
        verified
      );
      if (decision.action === 'settle') {
        return {
          status: 'completed',
          meta: { reason: 'admission_settled' },
          settled: { outputSummary: decision.outputSummary },
        };
      }
      // `adopt` (still running natively) has no live stream to re-attach to after a restart;
      // resuming would submit the prompt a second time, so it also waits for the user.
      return {
        status: 'paused',
        meta: {
          reason: 'interrupted_by_restart',
          resumeReason: 'interrupted_by_restart',
          resumeHint: `${decision.reason} ${RESTART_ADMISSION_HINT}`,
        },
      };
    }
    return task.tier === 'overnight'
      ? {
          status: 'retrying',
          meta: {
            reason: 'interrupted_by_restart',
            resumeReason: 'interrupted_by_restart',
            nextRetryAt: this.now(),
          },
        }
      : {
          status: 'paused',
          meta: {
            reason: 'interrupted_by_restart',
            resumeReason: 'interrupted_by_restart',
            resumeHint: RESTART_RESUME_HINT,
          },
        };
  }

  /** Complete a stranded task whose admitted prompt the native runtime reports as finished. */
  private applyRecoverySettle(
    task: BotTaskRecord,
    settled: { outputSummary?: string },
    at: number
  ): BotTaskMutation {
    const events: BotTaskEventDraft[] = [];
    let record = task;
    if (record.status === 'retrying') {
      const moved = this.applyTransition(
        record,
        'running',
        { reason: 'admission_settled' },
        { skipApprovalCheck: true }
      );
      record = moved.record;
      events.push(...(moved.events ?? []));
    }
    const completed = this.applyTransition(
      record,
      'completed',
      { reason: 'admission_settled' },
      { skipApprovalCheck: true }
    );
    record = completed.record;
    events.push(...(completed.events ?? []));
    record.delivery = {
      summary:
        settled.outputSummary?.trim() ||
        'Oria Core reports that the submitted prompt finished. Open the task session to review the result. It was not re-run.',
      artifacts: [],
      pendingApprovals: pendingApprovals(record),
      durationMs: Math.max(0, at - (record.startedAt ?? record.createdAt)),
      tokenUsage: { ...record.tokenUsage },
      deliveredAt: at,
      acknowledgedAt: null,
    };
    events.push({ type: 'task.delivered', at, data: { artifacts: 0, settled: 'admission' } });
    return { record, events };
  }

  /** Update resume metadata without changing status. */
  private annotate(task: BotTaskRecord, meta: BotTaskTransitionMeta, at: number): BotTaskMutation {
    if (meta.resumeReason) task.resumeReason = meta.resumeReason;
    if (meta.resumeHint) task.resumeHint = meta.resumeHint;
    if (meta.nextRetryAt !== undefined) task.nextRetryAt = meta.nextRetryAt;
    task.updatedAt = at;
    return { record: task, events: [] };
  }

  private applyApprovalRequest(task: BotTaskRecord, input: BotTaskApprovalInput): BotTaskMutation {
    this.requireActive(task, 'request approval for');
    const at = this.now();
    const approval: BotTaskApproval = {
      id: input.id ?? this.createId(),
      kind: input.kind ?? 'general',
      summary: input.summary,
      ...(input.operation ? { operation: input.operation } : {}),
      risk: input.risk ?? 'normal',
      requestedAt: at,
    };
    if (task.approvals.some((item) => item.id === approval.id)) {
      throw invalid(`Approval ${approval.id} already exists on this task.`);
    }
    task.approvals.push(approval);
    task.updatedAt = at;
    const events: BotTaskEventDraft[] = [
      { type: 'task.approval_requested', at, data: { approval } },
    ];
    // Only work in progress is parked. A paused or queued task keeps its
    // status and simply carries the pending approval.
    if (task.status !== 'running' && task.status !== 'retrying') return { record: task, events };
    const from = task.status;
    task.status = 'awaiting_approval';
    task.resumeReason = 'approval_required';
    delete task.nextRetryAt;
    if (task.checkpoint)
      task.checkpoint = { ...task.checkpoint, resumeReason: 'approval_required' };
    events.push({
      type: 'task.transitioned',
      at,
      fromStatus: from,
      data: { reason: 'approval_required', approvalId: approval.id },
    });
    return { record: task, events };
  }

  private applyTransition(
    task: BotTaskRecord,
    next: BotTaskStatus,
    meta: BotTaskTransitionMeta,
    options: { skipApprovalCheck?: boolean } = {}
  ): BotTaskMutation {
    const from = task.status;
    if (!canTransitionBotTask(from, next)) {
      throw new BotTaskLedgerError(
        'INVALID_TRANSITION',
        isTerminalBotTaskStatus(from)
          ? `Task ${task.id} is already ${from} and cannot change status.`
          : `Task ${task.id} cannot go from ${from} to ${next}.`
      );
    }
    if (next === 'running' && !options.skipApprovalCheck && pendingApprovals(task).length) {
      throw new BotTaskLedgerError(
        'APPROVAL_PENDING',
        `Task ${task.id} has undecided approvals and cannot run yet.`
      );
    }
    const at = this.now();
    task.status = next;
    task.updatedAt = at;
    delete task.nextRetryAt;
    // The flag only matters while the task is still parked on an approval.
    if (from === 'awaiting_approval') delete task.interruptedByRestart;
    if (next === 'running') {
      task.startedAt ??= at;
      const target = sanitizeExecutionTarget(meta.executionTarget);
      if (target) task.executionTarget = target;
      delete task.resumeReason;
      delete task.resumeHint;
      delete task.interruptedByRestart;
      if (task.checkpoint?.resumeReason) {
        const { resumeReason: _cleared, ...checkpoint } = task.checkpoint;
        task.checkpoint = checkpoint;
      }
    } else {
      if (meta.resumeReason) task.resumeReason = meta.resumeReason;
      else if (next === 'awaiting_approval') task.resumeReason = 'approval_required';
      else if (next === 'paused') task.resumeReason = 'user_paused';
      if (meta.resumeHint) task.resumeHint = meta.resumeHint;
      else delete task.resumeHint;
    }
    if (next === 'retrying') task.nextRetryAt = meta.nextRetryAt ?? at;
    if (next === 'queued') {
      if (task.cliDispatch) {
        const sent = task.cliDispatch.steerIds;
        task.pendingSteers = task.pendingSteers?.filter((note) => !sent.includes(note.id));
        task.cliDispatch = null;
      }
      // Continue is an explicit new input, unlike an automatic transport retry.
      if (task.backend === 'oriaCore' && task.nativePrompt?.state !== 'ready') {
        const input = task.nativePrompt;
        // Only notes frozen into the unconfirmed prompt might already have arrived.
        // Later rejected steering remains pending. All notes stay in the event log.
        if (input?.state === 'pending') {
          task.pendingSteers = task.pendingSteers?.filter(
            (note) => !input.steerIds.includes(note.id)
          );
        }
        const includeAttachments = input?.state === 'absent' && input.attachmentIds.length > 0;
        task.nativePrompt = { state: 'ready', includeAttachments };
        if (task.metadata) delete task.metadata.admissionId;
        if ('admissionId' in task) delete task.admissionId;
      }
      delete task.resumeReason;
      delete task.interruptedByRestart;
    }
    if (isTerminalBotTaskStatus(next)) {
      task.finishedAt = at;
      delete task.resumeReason;
      delete task.resumeHint;
      delete task.interruptedByRestart;
    }
    if (meta.error !== undefined) task.lastError = this.errorInfo(meta.error, at);
    return {
      record: task,
      events: [
        {
          type: 'task.transitioned',
          at,
          fromStatus: from,
          data: {
            ...(meta.reason ? { reason: meta.reason } : {}),
            ...(task.resumeReason ? { resumeReason: task.resumeReason } : {}),
            ...(task.lastError && meta.error !== undefined ? { error: task.lastError } : {}),
          },
        },
      ],
    };
  }
}
