import { botTaskNeedsOracle } from '../../shared/bot-task-ledger';
import { submissionFingerprintOf } from '../bot-task-ledger/submission';
import { randomUUID } from 'node:crypto';
import {
  BotTaskLedgerError,
  isTerminalBotTaskStatus,
  type BotBackendMode,
  type BotTaskApprovalDecision,
  type BotTaskDeliveryInput,
  type BotTaskAdmissionProbe,
  type BotTaskExecutionTarget,
  type BotTaskLedgerService,
  type BotTaskRpeSession,
  type BotTaskRecord,
  type BotTaskResumeReason,
  type CreateBotTaskInput,
  type ResolveApprovalOptions,
} from '../bot-task-ledger';
import { getVaultConfig } from '../memory/vault';
import { PromptAttachmentUnavailableError } from '../oria-engine/prompt-attachment-error';
import { hashRsiRoutineId, recordRsiRoutineTaskSettlement } from '../rsi/routine-evolve';
import { readAcceptedRoutineTuning } from '../rsi/vault-review';
import {
  createBotTaskOracleVerifier,
  oracleOutcome,
  type BotTaskOracleVerifier,
} from './rpe-oracle-verifier';
import type { OriaCoreBotTaskExecutorSink } from './oria-core-adapter';
import type { BotTaskExecutionHandle, BotTaskExecutor } from './types';

export interface BotTaskRunnerOptions {
  maxConcurrent?: number;
  concurrencyByBackend?: Partial<Record<BotBackendMode, number>>;
  now?: () => number;
  pollIntervalMs?: number;
  onError?: (error: unknown) => void;
  oracleVerifier?: BotTaskOracleVerifier;
  /** Shared prerequisites for recovery and execution; never holds the operations queue. */
  waitForStartup?: () => Promise<void>;
  /** Asks the native runtime how an admitted prompt ended, so restart recovery can settle it. */
  probeAdmission?: BotTaskAdmissionProbe;
  /** Where the task's terminal runs, captured at start. Best effort: a slow or failed read is skipped. */
  resolveExecutionTarget?: (task: BotTaskRecord) => Promise<BotTaskExecutionTarget | undefined>;
}

interface Attempt {
  taskId: string;
  backend: BotBackendMode;
  accepting: boolean;
  output: string;
  stderr: string;
  rpeSession?: BotTaskRpeSession;
  includedSteers?: Set<string>;
  steering?: Set<Promise<BotTaskRecord | undefined>>;
  handle?: Promise<BotTaskExecutionHandle>;
  stop?: Promise<void>;
  approvals: Map<string, (decision: BotTaskApprovalDecision) => void>;
}

const MAX_SUMMARY_CHARS = 16_000;
const MAX_TIMER_MS = 2_147_483_647;

/** The per-submission receipt id; blank values keep the legacy (duplicating) behaviour. */
function submissionIdOf(input: Pick<CreateBotTaskInput, 'metadata'>): string | undefined {
  const id = input.metadata?.submissionId;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

async function withAcceptedRoutineTuning(task: BotTaskRecord): Promise<BotTaskRecord> {
  const metadata = task.metadata;
  const scheduled = ['cron_interval', 'scheduled', 'routine'].includes(
    String(metadata?.triggerType)
  );
  // Use the same identity as routine outcome recording, including older scheduled tasks.
  const identity = [
    metadata?.routineId,
    metadata?.scheduleId,
    ...(scheduled || task.tier === 'overnight' ? [metadata?.triggerKey] : []),
  ].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  if (!identity && !scheduled && task.tier !== 'overnight') return task;

  try {
    const { vaultPath } = await getVaultConfig();
    const routineId = hashRsiRoutineId(identity ?? JSON.stringify([task.botId, task.title]));
    const guidance = (await readAcceptedRoutineTuning(vaultPath))
      .filter((tuning) => tuning.routineId === routineId)
      .map((tuning) => `- ${tuning.rationale}`);
    if (guidance.length) {
      return {
        ...task,
        prompt: `${task.prompt}\n\nAccepted routine tuning guidance:\n${guidance.join('\n')}`,
      };
    }
  } catch {
    // A missing or unreadable memory vault must not block scheduled work.
  }
  return task;
}

/** Owns execution independently of renderers. All ledger mutations and scheduling
 * decisions share one queue; backend startup, Oracle IO and cancellation never block it. */
export class BotTaskRunnerService {
  private readonly active = new Map<string, Attempt>();
  private readonly pendingOracle = new Map<string, number>();
  private readonly checkingOracle = new Set<string>();
  private operations: Promise<unknown> = Promise.resolve();
  private startup?: Promise<void>;
  private shutdown?: Promise<void>;
  private stopping = false;
  private prerequisitesReady: boolean;
  private wakeTimer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly maxConcurrent: number;
  private readonly onError: (error: unknown) => void;
  private readonly oracleVerifier: BotTaskOracleVerifier;

  constructor(
    private readonly ledger: BotTaskLedgerService,
    private readonly executors: Partial<Record<BotBackendMode, BotTaskExecutor>>,
    private readonly options: BotTaskRunnerOptions = {}
  ) {
    this.now = options.now ?? Date.now;
    this.maxConcurrent = this.limit(options.maxConcurrent ?? 3);
    this.onError = options.onError ?? ((error) => console.error('[BotTaskRunner]', error));
    this.oracleVerifier = options.oracleVerifier ?? createBotTaskOracleVerifier();
    this.prerequisitesReady = !options.waitForStartup;
  }

  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('Bot task runner is shutting down.'));
    if (this.startup) return this.startup;
    const recover = () =>
      this.enqueue(async () => {
        if (this.stopping) return;
        // Keep Retry-After/backoff deadlines across restarts as well as in-process retries.
        await this.ledger.recoverOnStartup({
          preserveRetryDeadline: true,
          ...(this.options.probeAdmission ? { probeAdmission: this.options.probeAdmission } : {}),
        });
        if (this.stopping) return;
        for (const task of await this.ledger.listTasks({ status: 'completed' }))
          this.scheduleOracle(task);
        if (this.stopping) return;
        this.recheckDue();
        this.prerequisitesReady = true;
        this.heartbeat = setInterval(
          () =>
            this.background(async () => {
              if (this.stopping) return;
              this.recheckDue();
              for (const attempt of [...this.active.values()]) {
                if (attempt.accepting) await this.checkGuardrails(attempt);
              }
              await this.pump();
            }),
          Math.max(10, this.options.pollIntervalMs ?? 1_000)
        );
        this.heartbeat.unref?.();
        await this.pump();
      });
    const prerequisite = this.options.waitForStartup;
    // Do not enqueue this wait: shutdown must drain even if startup hangs.
    this.startup = prerequisite
      ? Promise.resolve()
          .then(prerequisite)
          .then(() => {
            this.requireOpen();
            return recover();
          })
      : recover();
    return this.startup;
  }

  async submitAndRun(input: CreateBotTaskInput): Promise<BotTaskRecord> {
    await this.start();
    return this.enqueue(async () => {
      this.requireOpen();
      return this.submitQueuedTask(input);
    });
  }

  async retryTask(taskId: string): Promise<{ ok: true; task: BotTaskRecord }> {
    await this.start();
    return this.enqueue(async () => {
      this.requireOpen();
      const task = await this.requireTask(taskId);
      if (task.status !== 'failed' && task.status !== 'cancelled') {
        throw new BotTaskLedgerError('INVALID_TRANSITION', `Cannot retry a ${task.status} task.`);
      }
      // A user-initiated retry is a new explicit submission: it must not carry the
      // failed task's submission id or its dedupe fingerprint, which would re-open the
      // failed record instead.
      const retryMetadata: Record<string, unknown> = { ...task.metadata };
      delete retryMetadata.submissionId;
      delete retryMetadata.submissionFingerprint;
      delete retryMetadata.admissionId;
      const existingRetry = (await this.ledger.listTasks({ botId: task.botId })).find(
        (candidate) => candidate.metadata?.retryOfTaskId === taskId
      );
      if (existingRetry) {
        await this.pump();
        return { ok: true, task: await this.requireTask(existingRetry.id) };
      }

      // Terminal records retain their history. A fresh attempt gets its own session,
      // approvals, usage, and retry budget.
      const retry = await this.submitQueuedTask({
        botId: task.botId,
        groupId: task.groupId,
        backend: task.backend,
        title: task.title,
        prompt: task.prompt,
        cwd: task.cwd,
        tier: task.tier,
        budget: task.budget,
        metadata: { ...retryMetadata, retryOfTaskId: taskId },
      });
      return { ok: true, task: retry };
    });
  }

  /** Submit under the operations queue so duplicate trigger and stage lookups are atomic. */
  private async submitQueuedTask(input: CreateBotTaskInput): Promise<BotTaskRecord> {
    const submissionId = submissionIdOf(input);
    const submissionFingerprint = submissionId ? submissionFingerprintOf(input) : undefined;
    if (submissionId) {
      // Every status, including completed/failed/cancelled and in-flight restarts:
      // the same submission must open its original task, never execute it twice.
      const existing = (await this.ledger.listTasks()).filter(
        (task) => task.metadata?.submissionId === submissionId
      );
      if (existing.length) {
        if (existing.length > 1) {
          throw new BotTaskLedgerError(
            'INVALID_INPUT',
            `Submission ${submissionId} is bound to more than one task.`
          );
        }
        const record = existing[0];
        const persisted = record.metadata?.submissionFingerprint;
        if (typeof persisted !== 'string' || !persisted) {
          throw new BotTaskLedgerError(
            'INVALID_INPUT',
            `Submission ${submissionId} has no dedupe fingerprint.`
          );
        }
        if (persisted !== submissionFingerprint) {
          throw new BotTaskLedgerError(
            'INVALID_INPUT',
            `Submission ${submissionId} was already used for a different task.`
          );
        }
        await this.pump();
        return this.requireTask(record.id);
      }
    }
    const triggerKey = input.metadata?.triggerKey;
    if (typeof triggerKey === 'string' && triggerKey.trim()) {
      const existing = (
        await this.ledger.listTasks({
          status: ['queued', 'running', 'retrying', 'awaiting_approval'],
        })
      ).find((task) => task.metadata?.triggerKey === triggerKey);
      if (existing) {
        await this.pump();
        return this.requireTask(existing.id);
      }
    }
    const goalId = input.metadata?.goalId;
    const stageId = input.metadata?.stageId;
    if (
      input.groupId &&
      typeof goalId === 'string' &&
      goalId.trim() &&
      typeof stageId === 'string' &&
      stageId.trim()
    ) {
      const existing = (await this.ledger.listTasks({ groupId: input.groupId })).find(
        (task) =>
          task.metadata?.goalId === goalId &&
          task.metadata?.stageId === stageId &&
          task.status !== 'failed' &&
          task.status !== 'cancelled'
      );
      if (existing) {
        await this.pump();
        return this.requireTask(existing.id);
      }
    }
    const committed = await this.ledger.createTask(input);
    await this.pump();
    return this.requireTask(committed.id);
  }

  private async readExecutionTarget(
    task: BotTaskRecord
  ): Promise<BotTaskExecutionTarget | undefined> {
    const resolve = this.options.resolveExecutionTarget;
    if (!resolve) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        resolve(task).catch(() => undefined),
        new Promise<undefined>((done) => {
          timer = setTimeout(() => done(undefined), 1_500);
        }),
      ]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async pauseTask(taskId: string, reason = 'user_paused'): Promise<BotTaskRecord> {
    return this.enqueue(async () => {
      this.requireOpen();
      const task = await this.requireTask(taskId);
      if (task.status === 'paused' || isTerminalBotTaskStatus(task.status)) return task;
      const attempt = this.active.get(taskId);
      if (attempt) attempt.accepting = false;
      await this.checkpoint(task, attempt, 'user_paused');
      const paused = await this.ledger.transitionTask(taskId, 'paused', {
        reason,
        resumeReason: 'user_paused',
      });
      if (attempt) this.stopAttempt(attempt, true);
      await this.pump();
      return paused;
    });
  }

  async resumeTask(taskId: string): Promise<BotTaskRecord> {
    await this.start();
    return this.enqueue(async () => {
      this.requireOpen();
      const task = await this.requireTask(taskId);
      if (task.approvals.some((approval) => !approval.decision)) {
        throw new BotTaskLedgerError(
          'APPROVAL_PENDING',
          'Resolve pending approvals before resuming.'
        );
      }
      if (task.status === 'paused') await this.ledger.transitionTask(taskId, 'queued');
      else if (task.status !== 'queued' && task.status !== 'retrying') {
        throw new BotTaskLedgerError('INVALID_TRANSITION', `Cannot resume a ${task.status} task.`);
      }
      await this.pump();
      return (await this.ledger.getTask(taskId))!;
    });
  }

  async steerTask(
    taskId: string,
    text: string
  ): Promise<{ task: BotTaskRecord; deliveredLive: boolean }> {
    await this.start();
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 8000) : '';
    const persisted = await this.enqueue(async () => {
      this.requireOpen();
      const task = await this.ledger.recordSteer(taskId, cleanText);
      return { task, attempt: this.active.get(taskId) };
    });
    const handle = persisted.attempt?.accepting
      ? await persisted.attempt.handle?.catch(() => undefined)
      : undefined;
    const note = persisted.task.pendingSteers?.at(-1);
    if (
      persisted.attempt?.accepting &&
      handle?.steer &&
      note &&
      !persisted.attempt.includedSteers?.has(note.id)
    ) {
      const steering = (persisted.attempt.steering ??= new Set());
      const delivery = Promise.resolve()
        .then(() => handle.steer!(cleanText))
        .catch(() => false)
        .then((accepted) => (accepted ? this.ledger.consumeSteer(taskId, note.id) : undefined));
      steering.add(delivery);
      try {
        const task = await delivery;
        if (task) return { task, deliveredLive: true };
      } finally {
        steering.delete(delivery);
      }
    }
    return { task: persisted.task, deliveredLive: false };
  }

  async cancelTask(taskId: string, reason = 'user_cancelled'): Promise<BotTaskRecord> {
    return this.enqueue(async () => {
      this.requireOpen();
      const task = await this.requireTask(taskId);
      if (isTerminalBotTaskStatus(task.status)) return task;
      const attempt = this.active.get(taskId);
      if (attempt) attempt.accepting = false;
      await this.checkpoint(task, attempt);
      const cancelled = await this.ledger.transitionTask(taskId, 'cancelled', { reason });
      void recordRsiRoutineTaskSettlement(cancelled);
      if (attempt) this.stopAttempt(attempt);
      await this.pump();
      return cancelled;
    });
  }

  async resolveApproval(
    taskId: string,
    approvalId: string,
    decision: BotTaskApprovalDecision,
    options: ResolveApprovalOptions = {}
  ): Promise<BotTaskRecord> {
    return this.enqueue(async () => {
      this.requireOpen();
      const task = await this.ledger.resolveApproval(taskId, approvalId, decision, options);
      const attempt = this.active.get(taskId);
      if (attempt?.accepting) {
        if (task.status === 'paused' || task.status === 'cancelled') {
          // Fence first: a resolved promise must not let a stopped operation run.
          attempt.accepting = false;
          this.stopAttempt(attempt, task.status === 'paused');
        } else {
          attempt.approvals.get(approvalId)?.(decision);
          attempt.approvals.delete(approvalId);
        }
      }
      await this.pump();
      return task;
    });
  }

  shutdownForRestart(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.stopping = true;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    // Fence callbacks synchronously, including callbacks arriving during disk IO.
    for (const attempt of this.active.values()) attempt.accepting = false;
    this.shutdown = this.enqueue(async () => {
      const errors: unknown[] = [];
      try {
        const tasks = await this.ledger.listTasks({
          status: ['running', 'retrying', 'awaiting_approval'],
        });
        for (const task of tasks) {
          try {
            await this.checkpoint(task, this.active.get(task.id), 'interrupted_by_restart');
            if (task.status === 'running') {
              await this.ledger.transitionTask(
                task.id,
                task.tier === 'overnight' || this.ledger.admissionNeedsVerification(task)
                  ? 'retrying'
                  : 'paused',
                {
                  reason: 'interrupted_by_restart',
                  resumeReason: 'interrupted_by_restart',
                  nextRetryAt: this.now(),
                }
              );
            }
            // Undecided approvals remain parked. Startup marks their vanished owner.
          } catch (error) {
            errors.push(error);
          }
        }
      } catch (error) {
        errors.push(error);
      }
      // Persistence failure must not strand processes or suppress another task's checkpoint.
      return {
        stops: [...this.active.values()].map((attempt) => this.stopAttempt(attempt)),
        errors,
      };
    })
      .then(async ({ stops, errors }) => {
        await Promise.all(stops);
        if (this.active.size)
          errors.push(new Error('Some backend executions did not confirm termination.'));
        if (errors.length)
          throw new AggregateError(errors, 'Could not save every restart checkpoint.');
      })
      .finally(() => this.ledger.dispose());
    return this.shutdown;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operations.then(operation);
    this.operations = result.catch(() => undefined);
    return result;
  }

  private background(operation: () => Promise<unknown>): void {
    void this.enqueue(operation).catch(this.onError);
  }

  private requireOpen(): void {
    if (this.stopping) throw new Error('Bot task runner is shutting down.');
  }

  private async requireTask(taskId: string): Promise<BotTaskRecord> {
    const task = await this.ledger.getTask(taskId);
    if (!task) throw new BotTaskLedgerError('TASK_NOT_FOUND', `Task ${taskId} not found.`);
    return task;
  }

  private limit(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new Error('Concurrency must be a positive integer.');
    return value;
  }

  private async pump(): Promise<void> {
    if (this.stopping || !this.prerequisitesReady) return;
    if (this.wakeTimer) clearTimeout(this.wakeTimer);
    this.wakeTimer = undefined;
    const candidates = await this.ledger.listTasks({ status: ['queued', 'retrying'] });
    candidates.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    let earliest = Infinity;
    for (const task of candidates) {
      if (this.active.has(task.id)) continue;
      const retryOf = task.metadata?.retryOfTaskId;
      if (typeof retryOf === 'string' && this.active.has(retryOf)) continue;
      if (task.nextRetryAt !== undefined && task.nextRetryAt > this.now()) {
        earliest = Math.min(earliest, task.nextRetryAt);
        continue;
      }
      if (task.approvals.some((approval) => !approval.decision)) continue;
      if (this.active.size >= this.maxConcurrent) continue;
      const backendLimit = this.limit(
        this.options.concurrencyByBackend?.[task.backend] ?? this.maxConcurrent
      );
      if (
        [...this.active.values()].filter((attempt) => attempt.backend === task.backend).length >=
        backendLimit
      )
        continue;
      const executor = this.executors[task.backend];
      if (!executor) {
        const failed = await this.ledger.transitionTask(task.id, 'failed', {
          reason: 'backend_unavailable',
          error: new Error(`No executor for ${task.backend}.`),
        });
        void recordRsiRoutineTaskSettlement(failed);
        continue;
      }
      const executionTarget = await this.readExecutionTarget(task);
      const running = await this.ledger.transitionTask(
        task.id,
        'running',
        executionTarget ? { executionTarget } : {}
      );
      const guardrails = await this.ledger.evaluateGuardrails(task.id);
      if (guardrails.violation) continue;
      const attempt: Attempt = {
        taskId: task.id,
        backend: task.backend,
        accepting: true,
        output: '',
        stderr: '',
        approvals: new Map(),
      };
      this.active.set(task.id, attempt);
      const sink = this.createSink(attempt);
      // Defer startup so the handle promise is installed even for synchronous sinks.
      attempt.handle = Promise.resolve().then(async () => {
        if (!attempt.accepting || this.stopping) return { cancel: async () => {} };
        const executionTask = await withAcceptedRoutineTuning(running);
        if (!attempt.accepting || this.stopping) return { cancel: async () => {} };
        if (task.checkpoint || task.retryCount || task.startedAt !== undefined) {
          const resumed = await executor.resume(executionTask, sink);
          if (resumed) return resumed;
        }
        const fallback = task.checkpoint
          ? {
              ...executionTask,
              prompt: `${executionTask.prompt}\n\nContinue from the last checkpoint. Do not repeat completed work.\n${JSON.stringify(task.checkpoint)}`,
            }
          : executionTask;
        return executor.start(fallback, sink);
      });
      void attempt.handle.catch((error) => sink.settled({ ok: false, error }));
    }
    if (Number.isFinite(earliest)) {
      this.wakeTimer = setTimeout(
        () => this.background(() => this.pump()),
        Math.min(MAX_TIMER_MS, Math.max(1, earliest - this.now()))
      );
      this.wakeTimer.unref?.();
    }
  }

  private createSink(attempt: Attempt): OriaCoreBotTaskExecutorSink {
    const write = (operation: () => Promise<unknown>) => {
      this.background(async () => {
        if (attempt.accepting && !this.stopping) await operation();
      });
    };
    return {
      output: ({ text, stream }) => {
        if (!attempt.accepting || this.stopping) return;
        if (stream === 'stderr') attempt.stderr = (attempt.stderr + text).slice(-1_000);
        else attempt.output = (attempt.output + text).slice(-MAX_SUMMARY_CHARS);
      },
      checkpoint: (input) =>
        write(async () => {
          await this.ledger.recordCheckpoint(attempt.taskId, input);
        }),
      usage: (delta) =>
        write(async () => {
          await this.ledger.recordUsage(attempt.taskId, delta);
          await this.checkGuardrails(attempt);
        }),
      rpeSession: (session) => {
        if (attempt.accepting && !this.stopping) attempt.rpeSession = structuredClone(session);
      },
      session: (sessionId, admissionId) =>
        write(async () => {
          await this.ledger.bindSession(attempt.taskId, sessionId, admissionId);
        }),
      prepareCli: (text) =>
        this.enqueue(async () => {
          if (!attempt.accepting || this.stopping)
            throw new Error('Task stopped before CLI startup.');
          const input = await this.ledger.prepareCli(attempt.taskId, text);
          if (!attempt.accepting || this.stopping)
            throw new Error('Task stopped during CLI startup.');
          return input;
        }),
      cliNotStarted: (id) =>
        this.enqueue(async () => {
          if (!attempt.accepting || this.stopping) throw new Error('CLI attempt stopped.');
          await this.ledger.cliNotStarted(attempt.taskId, id);
          if (!attempt.accepting || this.stopping) throw new Error('CLI fallback stopped.');
        }),
      preparePrompt: (sessionId, text, attachmentIds) =>
        this.enqueue(async () => {
          if (!attempt.accepting || this.stopping)
            throw new Error('Task stopped before submission.');
          const input = await this.ledger.prepareNativePrompt(
            attempt.taskId,
            sessionId,
            text,
            attachmentIds
          );
          if (!attempt.accepting || this.stopping)
            throw new Error('Task stopped during submission.');
          attempt.includedSteers = new Set(input.steerIds);
          return input;
        }),
      acceptPrompt: (submissionId, admissionId) =>
        write(async () => {
          await this.ledger.acceptNativePrompt(attempt.taskId, submissionId, admissionId);
        }),
      approvalResolved: (approvalId, decision, note) =>
        write(async () => {
          const task = await this.requireTask(attempt.taskId);
          const approval = task.approvals.find((item) => item.id === approvalId);
          if (!approval) return;
          if (approval.decision === undefined) {
            await this.ledger.resolveApproval(task.id, approvalId, decision, { note });
          }
          attempt.approvals.get(approvalId)?.(decision);
          attempt.approvals.delete(approvalId);
        }),
      approval: (input) =>
        new Promise<BotTaskApprovalDecision>((resolve, reject) => {
          const id = input.id ?? randomUUID();
          if (attempt.approvals.has(id)) {
            reject(new BotTaskLedgerError('INVALID_INPUT', `Approval ${id} is already pending.`));
            return;
          }
          // Install the waiter before publishing so an immediate decision is safe.
          attempt.approvals.set(id, resolve);
          void this.enqueue(async () => {
            if (!attempt.accepting || this.stopping) {
              attempt.approvals.delete(id);
              resolve('rejected');
              return;
            }
            await this.ledger.requestApproval(attempt.taskId, { ...input, id });
          }).catch((error) => {
            attempt.approvals.delete(id);
            reject(error);
          });
        }),
      settled: (result) =>
        write(async () => {
          attempt.accepting = false;
          const task = await this.requireTask(attempt.taskId);
          await this.checkpoint(task, attempt);
          if (result.ok) {
            if (botTaskNeedsOracle(task) || attempt.rpeSession) {
              // Host IO runs outside the mutation queue. Cancellation and shutdown
              // remain responsive, and the late receipt is fenced before delivery.
              void this.deliverWithOracle(attempt, task, result.briefing).catch(this.onError);
              return;
            }
            const completed = await this.ledger.recordDelivery(task.id, {
              ...result.briefing,
              oracleReceipt: undefined,
              oracleCheck: undefined,
            });
            void recordRsiRoutineTaskSettlement(completed);
          } else {
            // CLI adapters can already include the stderr tail in their exit error.
            const stderr = attempt.stderr.trim();
            const error =
              result.error instanceof Error &&
              stderr &&
              !result.error.message.trimEnd().endsWith(stderr)
                ? Object.assign(new Error(`${result.error.message}\n${stderr}`), result.error)
                : result.error;
            if (task.cliDispatch) {
              await this.ledger.pauseUnconfirmedCli(task.id, error);
              this.stopAttempt(attempt);
              return;
            }
            if (task.backend === 'oriaCore' && this.ledger.admissionNeedsVerification(task)) {
              if (
                result.error instanceof PromptAttachmentUnavailableError &&
                task.nativePrompt?.state === 'pending' &&
                task.nativePrompt.attachmentIds.length
              ) {
                await this.ledger.pauseForMissingAttachment(
                  task.id,
                  task.nativePrompt.submissionId,
                  result.error
                );
                this.stopAttempt(attempt);
                return;
              }
              // Do not block cancellation or shutdown while a disconnected Core recovers.
              void this.recoverNativeFailure(attempt, task, error).catch(this.onError);
              return;
            }
            const failure = await this.ledger.recordFailure(task.id, error);
            void recordRsiRoutineTaskSettlement(failure.task);
          }
          this.stopAttempt(attempt);
        }),
    };
  }

  private async recoverNativeFailure(attempt: Attempt, task: BotTaskRecord, error: unknown) {
    const receipt = await Promise.resolve()
      .then(() => this.options.probeAdmission?.(task))
      .catch(() => null);
    await this.enqueue(async () => {
      if (this.stopping || this.active.get(task.id) !== attempt || attempt.stop) return;
      try {
        const recovered = await this.ledger.recoverNativeFailure(task.id, receipt ?? null, error);
        void recordRsiRoutineTaskSettlement(recovered);
      } finally {
        this.stopAttempt(attempt);
      }
    });
  }

  private scheduleOracle(task: BotTaskRecord) {
    const check = task.delivery?.oracleCheck;
    if (
      check?.session &&
      check.state === 'pending' &&
      typeof check.nextRetryAt === 'number' &&
      Number.isFinite(check.nextRetryAt)
    )
      this.pendingOracle.set(task.id, check.nextRetryAt);
    else this.pendingOracle.delete(task.id);
  }

  refreshClaimReceipt(id: string) {
    if (!this.stopping) this.pendingOracle.set(id, this.now());
  }

  private recheckDue() {
    for (const [id, deadline] of this.pendingOracle) {
      if (this.stopping || this.checkingOracle.size >= 2) return;
      if (deadline > this.now() || this.checkingOracle.has(id)) continue;
      this.checkingOracle.add(id);
      void this.recheckOracle(id)
        .catch((error) => {
          this.pendingOracle.set(id, this.now() + 60_000);
          this.onError(error);
        })
        .finally(() => this.checkingOracle.delete(id));
    }
  }

  private async recheckOracle(id: string) {
    const task = await this.requireTask(id);
    const check = task.delivery?.oracleCheck;
    if (this.stopping || !check?.session || !['pending', 'unavailable'].includes(check.state)) {
      this.pendingOracle.delete(id);
      return;
    }
    // A newer foreground receipt can arrive while the Host read is in flight.
    this.pendingOracle.delete(id);
    const result = await this.checkOracle(task, check.session);
    await this.enqueue(async () => {
      if (this.stopping) return;
      const updated = await this.ledger.updateOracleCheck(
        id,
        check,
        result.oracleCheck,
        result.oracleReceipt
      );
      if (!this.pendingOracle.has(id)) this.scheduleOracle(updated);
    });
  }

  private async checkOracle(task: BotTaskRecord, session?: BotTaskRpeSession) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        this.oracleVerifier.verify(task, session),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 3500);
          timer.unref?.();
        }),
      ]);
      return oracleOutcome(task, session, result, this.now());
    } catch (error) {
      this.onError(error);
      return oracleOutcome(task, session, undefined, this.now());
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async deliverWithOracle(
    attempt: Attempt,
    task: BotTaskRecord,
    briefing: BotTaskDeliveryInput
  ): Promise<void> {
    if (this.stopping) return;
    const result = await this.checkOracle(task, attempt.rpeSession);
    await this.enqueue(async () => {
      if (this.stopping || this.active.get(task.id) !== attempt) return;
      const current = await this.requireTask(task.id);
      if (this.stopping || this.active.get(task.id) !== attempt) return;
      if (current.status !== 'running' && current.status !== 'awaiting_approval') {
        this.stopAttempt(attempt);
        return;
      }
      const completed = await this.ledger.recordDelivery(task.id, {
        ...briefing,
        ...result,
      });
      this.scheduleOracle(completed);
      void recordRsiRoutineTaskSettlement(completed);
      this.stopAttempt(attempt);
    });
  }

  private async checkpoint(
    task: BotTaskRecord,
    attempt?: Attempt,
    reason?: BotTaskResumeReason
  ): Promise<void> {
    await this.ledger.recordCheckpoint(task.id, {
      phase: task.checkpoint?.phase ?? 0,
      summary: attempt?.output.trim() || task.checkpoint?.summary || task.title,
      attemptedPaths: task.checkpoint?.attemptedPaths ?? [],
      lastTool: task.checkpoint?.lastTool,
      lastArtifact: task.checkpoint?.lastArtifact,
      ...(reason ? { resumeReason: reason } : {}),
    });
  }

  private async checkGuardrails(attempt: Attempt): Promise<void> {
    const report = await this.ledger.evaluateGuardrails(attempt.taskId);
    if (report.checkpointDue || report.violation) {
      await this.checkpoint(report.task, attempt, report.violation?.reason);
    }
    if (report.violation) {
      attempt.accepting = false;
      this.stopAttempt(attempt, true);
    }
  }

  private stopAttempt(attempt: Attempt, pause = false): Promise<void> {
    if (attempt.stop) return attempt.stop;
    attempt.accepting = false;
    attempt.stop = (async () => {
      let stopped = false;
      try {
        // A rejected startup has no handle/process to stop.
        const handle = await attempt.handle?.catch(() => undefined);
        if (pause && handle?.pause) await handle.pause();
        else await handle?.cancel();
        // A resumed attempt must see any late live acknowledgement before freezing its prompt.
        // The Core adapter bounds steering even when the engine never replies.
        if (attempt.steering?.size) await Promise.all(attempt.steering);
        stopped = true;
      } catch (error) {
        this.onError(error);
      } finally {
        // Cancel the underlying operation before releasing approval waiters.
        for (const resolve of attempt.approvals.values()) resolve('rejected');
        attempt.approvals.clear();
        if (stopped && this.active.get(attempt.taskId) === attempt)
          this.active.delete(attempt.taskId);
        // Keep uncertain executions in the concurrency count. Shutdown may
        // retry their handle before closing the entire backend.
        if (!stopped) attempt.stop = undefined;
        if (stopped && !this.stopping) this.background(() => this.pump());
      }
    })();
    return attempt.stop;
  }
}
