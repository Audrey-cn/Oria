import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotTaskLedgerService,
  type BotBackendMode,
  type BotTaskLedgerServiceOptions,
  type BotTaskRecord,
  type CreateBotTaskInput,
  type PowerSaveAdapter,
} from '../../electron/modules/bot-task-ledger';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import {
  CliBotTaskExecutor,
  type CliBotTaskExecutorOptions,
} from '../../electron/modules/bot-task-runner/cli-adapter';
import type {
  BotTaskExecutionHandle,
  BotTaskExecutor,
  BotTaskExecutorSink,
} from '../../electron/modules/bot-task-runner/types';

interface Execution {
  kind: 'start' | 'resume';
  task: BotTaskRecord;
  sink: BotTaskExecutorSink;
  handle: BotTaskExecutionHandle & {
    cancel: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
  };
  launchedAt: number;
}

function controlledExecutor(
  mode: BotBackendMode = 'oriaCore',
  onLaunch?: (execution: Execution) => Promise<BotTaskExecutionHandle> | void
) {
  const executions: Execution[] = [];
  const launch = async (
    kind: Execution['kind'],
    task: BotTaskRecord,
    sink: BotTaskExecutorSink
  ): Promise<BotTaskExecutionHandle> => {
    const handle = { cancel: vi.fn(async () => {}), pause: vi.fn(async () => {}) };
    const execution = { kind, task, sink, handle, launchedAt: Date.now() };
    executions.push(execution);
    return (await onLaunch?.(execution)) ?? handle;
  };
  const executor: BotTaskExecutor = {
    mode,
    start: (task, sink) => launch('start', task, sink),
    resume: (task, sink) => launch('resume', task, sink),
  };
  return { executor, executions };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function pendingOracle() {
  const answer = deferred<undefined>();
  const entered = Promise.withResolvers<number>();
  const verify = vi.fn(() => {
    entered.resolve(performance.now());
    return answer.promise;
  });

  async function whilePending<T>(
    ledger: BotTaskLedgerService,
    execution: Execution,
    action: () => Promise<T>
  ) {
    const checkpoint = vi.spyOn(ledger, 'recordCheckpoint');
    const timer = setTimeout(() => entered.reject(new Error('Oracle did not start')), 4_000);
    try {
      execution.sink.settled({ ok: true, briefing: { summary: 'Awaiting Oracle' } });
      const started = await entered.promise;
      expect(verify).toHaveBeenCalledTimes(1);
      checkpoint.mockClear(); // Ignore the settlement checkpoint preceding verification.
      // Keep the 200 ms bound on queue responsiveness. The real disk must
      // finish persisting the change before the Oracle's 3.5 s fallback.
      const [result] = await Promise.all([
        action(),
        vi.waitFor(
          () => expect(checkpoint).toHaveBeenCalledWith(execution.task.id, expect.anything()),
          { interval: 5, timeout: 200 }
        ),
      ]);
      expect(performance.now() - started).toBeLessThan(3_500);
      return result;
    } finally {
      clearTimeout(timer);
      checkpoint.mockRestore();
      answer.resolve(undefined);
    }
  }

  return { verify, whilePending };
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('bot task runner', () => {
  let rootDir: string;
  let idCounter: number;
  let activePowerSave: Set<number>;
  let powerSave: PowerSaveAdapter;
  let ledgers: BotTaskLedgerService[];
  let runners: BotTaskRunnerService[];

  const input = (overrides: Partial<CreateBotTaskInput> = {}): CreateBotTaskInput => ({
    botId: 'runner-bot',
    backend: 'oriaCore',
    prompt: 'Prepare a release summary',
    ...overrides,
  });

  const createLedger = (options: Partial<BotTaskLedgerServiceOptions> = {}) => {
    const ledger = new BotTaskLedgerService({
      rootDir,
      createId: () => `runner-task-${++idCounter}`,
      random: () => 0.5,
      powerSave,
      config: { backoff: { baseMs: 20, maxMs: 100, jitter: 0 } },
      ...options,
    });
    ledgers.push(ledger);
    return ledger;
  };

  const createRunner = (
    ledger: BotTaskLedgerService,
    executors: Partial<Record<BotBackendMode, BotTaskExecutor>>,
    options: ConstructorParameters<typeof BotTaskRunnerService>[2] = {}
  ) => {
    const runner = new BotTaskRunnerService(ledger, executors, {
      pollIntervalMs: 5,
      ...options,
    });
    runners.push(runner);
    return runner;
  };

  const waitTask = async (
    ledger: BotTaskLedgerService,
    taskId: string,
    assertion: (task: BotTaskRecord) => void
  ) => {
    await vi.waitFor(
      async () => {
        const task = await ledger.getTask(taskId);
        expect(task).toBeDefined();
        assertion(task!);
      },
      { interval: 5, timeout: 4_000 }
    );
    return (await ledger.getTask(taskId))!;
  };

  const waitExecutions = async (backend: ReturnType<typeof controlledExecutor>, count: number) => {
    await vi.waitFor(() => expect(backend.executions).toHaveLength(count), {
      interval: 5,
      timeout: 4_000,
    });
    return backend.executions[count - 1];
  };

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'bot-task-runner-'));
    idCounter = 0;
    activePowerSave = new Set();
    let blockerId = 0;
    powerSave = {
      start: vi.fn(() => {
        activePowerSave.add(++blockerId);
        return blockerId;
      }),
      stop: vi.fn((id) => {
        activePowerSave.delete(id);
      }),
    };
    ledgers = [];
    runners = [];
  });

  afterEach(async () => {
    for (const runner of runners) await runner.shutdownForRestart();
    for (const ledger of ledgers) ledger.dispose();
    await rm(rootDir, { recursive: true, force: true });
  });

  describe.each([
    { mode: 'codex-cli', engine: 'codex-cli', cliKind: undefined },
    { mode: 'claude-code', engine: 'claude-code', cliKind: undefined },
    { mode: 'worktree', engine: 'codex-cli', cliKind: undefined },
    { mode: 'worktree', engine: 'claude-code', cliKind: 'claude-code' },
  ] as const)('CLI $mode ($engine) permission posture', ({ mode, engine, cliKind }) => {
    it.each([
      { permissionPosture: 'autonomous', permissionMode: 'workspace-write' },
      { permissionPosture: 'standard', permissionMode: 'workspace-write' },
      { permissionPosture: 'standard', permissionMode: 'read-only' },
      { permissionPosture: undefined, permissionMode: 'workspace-write' },
      { permissionPosture: undefined, permissionMode: undefined },
    ] as const)(
      'retains $permissionPosture posture and $permissionMode mode on long-running start and overnight resume',
      async ({ permissionPosture, permissionMode }) => {
        const ledger = createLedger();
        const task = await ledger.createTask(
          input({
            backend: mode,
            tier: 'long-running',
            cwd: '/home/tester/project',
            metadata: {
              ...(cliKind ? { cliKind } : {}),
              ...(permissionPosture ? { permissionPosture } : {}),
              ...(permissionMode ? { permissionMode } : {}),
            },
          })
        );
        const run = vi
          .fn<CliBotTaskExecutorOptions['service']['run']>()
          .mockResolvedValue({ ok: true, runId: 'cli-permission-run' });
        const executor = new CliBotTaskExecutor({ mode, service: { run, cancel: vi.fn() } });
        const sink: BotTaskExecutorSink = {
          output: vi.fn(),
          checkpoint: vi.fn(),
          usage: vi.fn(),
          approval: vi.fn(async () => 'rejected' as const),
          settled: vi.fn(),
        };

        await executor.start(task, sink);
        await executor.resume({ ...task, tier: 'overnight' }, sink);

        expect(run).toHaveBeenCalledTimes(2);
        for (const [request] of run.mock.calls) {
          expect(request).toMatchObject({
            engine,
            cwd: '/home/tester/project',
            permissionMode: permissionMode ?? 'read-only',
          });
          if (permissionPosture === undefined) {
            expect(request).not.toHaveProperty('permissionPosture');
          } else {
            expect(request).toHaveProperty('permissionPosture', permissionPosture);
          }
        }
      }
    );
  });

  it.each(['automatic', 'submit', 'resume'] as const)(
    'keeps persisted work and an early %s request behind the shared startup prerequisite',
    async (entry) => {
      const seeded = createLedger();
      const persisted = await seeded.createTask(input());
      if (entry === 'resume') {
        await seeded.transitionTask(persisted.id, 'running');
        await seeded.recordCheckpoint(persisted.id, { phase: 1, summary: 'Saved before restart' });
        await seeded.transitionTask(persisted.id, 'paused');
      }
      seeded.dispose();
      const ledger = createLedger();
      const prerequisite = deferred<void>();
      const waitForStartup = vi.fn(() => prerequisite.promise);
      const backend = controlledExecutor();
      const runner = createRunner(ledger, { oriaCore: backend.executor }, { waitForStartup });
      const pending =
        entry === 'submit'
          ? runner.submitAndRun(input({ prompt: 'An early renderer submission' }))
          : entry === 'resume'
            ? runner.resumeTask(persisted.id)
            : runner.start();
      const sharedStart = runner.start();
      expect(runner.start()).toBe(sharedStart);
      await delay(25);
      expect(backend.executions).toEqual([]);
      expect(await ledger.listTasks()).toHaveLength(1);
      expect((await ledger.getTask(persisted.id))?.status).toBe(
        entry === 'resume' ? 'paused' : 'queued'
      );
      expect(waitForStartup).toHaveBeenCalledTimes(1);

      prerequisite.resolve();
      await pending;
      await sharedStart;
      await waitExecutions(backend, entry === 'submit' ? 2 : 1);
      expect(backend.executions.find((execution) => execution.task.id === persisted.id)?.kind).toBe(
        entry === 'resume' ? 'resume' : 'start'
      );
    }
  );

  it('shuts down promptly while startup prerequisites stay pending and fences their late completion', async () => {
    const ledger = createLedger();
    const persisted = await ledger.createTask(input());
    const prerequisite = deferred<void>();
    const backend = controlledExecutor();
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      {
        waitForStartup: () => prerequisite.promise,
      }
    );
    const pendingSubmission = runner.submitAndRun(input()).then(
      () => null,
      (error: Error) => error
    );
    await delay(20);
    expect(backend.executions).toEqual([]);
    expect(
      await Promise.race([
        runner.shutdownForRestart().then(() => 'stopped'),
        delay(200).then(() => 'blocked'),
      ])
    ).toBe('stopped');
    expect(backend.executions).toEqual([]);
    prerequisite.resolve();
    expect((await pendingSubmission)?.message).toMatch(/shutting down/);
    expect(backend.executions).toEqual([]);
    expect((await ledger.getTask(persisted.id))?.status).toBe('queued');
    expect(await ledger.listTasks()).toHaveLength(1);
  });

  it('does not pump persisted tasks when an early cancellation precedes startup readiness', async () => {
    const ledger = createLedger();
    const cancelled = await ledger.createTask(input());
    const queued = await ledger.createTask(input());
    const prerequisite = deferred<void>();
    const backend = controlledExecutor();
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      {
        waitForStartup: () => prerequisite.promise,
      }
    );
    await runner.cancelTask(cancelled.id);
    expect(backend.executions).toEqual([]);
    expect((await ledger.getTask(queued.id))?.status).toBe('queued');
    const startup = runner.start();
    prerequisite.resolve();
    await startup;
    expect((await waitExecutions(backend, 1)).task.id).toBe(queued.id);
  });

  it('deduplicates concurrent group-stage submissions and reuses their durable task after restart', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const stageInput = input({
      groupId: 'team',
      tier: 'long-running',
      metadata: { goalId: 'goal', stageId: 'stage', memberId: 'dev' },
    });
    const [first, repeated] = await Promise.all([
      runner.submitAndRun(stageInput),
      runner.submitAndRun(stageInput),
    ]);
    expect(repeated.id).toBe(first.id);
    await waitExecutions(backend, 1);
    expect(await ledger.listTasks({ groupId: 'team' })).toHaveLength(1);
    await runner.shutdownForRestart();
    const recoveredLedger = createLedger();
    const recoveredBackend = controlledExecutor();
    const recoveredRunner = createRunner(recoveredLedger, { oriaCore: recoveredBackend.executor });
    const recovered = await recoveredRunner.submitAndRun(stageInput);
    expect(recovered.id).toBe(first.id);
    expect(recovered.status).toBe('paused');
    expect(await recoveredLedger.listTasks({ groupId: 'team' })).toHaveLength(1);
    expect(recoveredBackend.executions).toEqual([]);
  });

  it('coalesces a concurrent trigger storm into one active execution', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const submissions = await Promise.all(
      Array.from({ length: 20 }, () =>
        runner.submitAndRun(input({ metadata: { triggerKey: 'workspace:release' } }))
      )
    );
    expect(new Set(submissions.map((task) => task.id)).size).toBe(1);
    expect(await ledger.listTasks()).toHaveLength(1);
    expect(backend.executions).toHaveLength(1);
  });

  it.each(['queued', 'running', 'retrying', 'awaiting_approval'] as const)(
    'reuses a durable %s ticket with the same triggerKey',
    async (status) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(
        ledger,
        { oriaCore: backend.executor },
        { pollIntervalMs: 60_000 }
      );
      await runner.start();
      const existing = await ledger.createTask(
        input({ metadata: { triggerKey: 'daily:summary' } })
      );
      if (status !== 'queued') await ledger.transitionTask(existing.id, 'running');
      if (status === 'retrying') {
        await ledger.transitionTask(existing.id, 'retrying', { nextRetryAt: Date.now() + 60_000 });
      } else if (status === 'awaiting_approval') {
        await ledger.requestApproval(existing.id, { summary: 'Review the change' });
      }
      const repeated = await runner.submitAndRun(
        input({ botId: 'another-bot', metadata: { triggerKey: 'daily:summary' } })
      );
      expect(repeated.id).toBe(existing.id);
      expect(await ledger.listTasks()).toHaveLength(1);
    }
  );

  it.each(['completed', 'failed', 'cancelled', 'paused'] as const)(
    'allows a fresh trigger after the previous ticket becomes %s',
    async (status) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(ledger, { oriaCore: backend.executor });
      const triggered = input({ metadata: { triggerKey: 'workspace:release' } });
      const first = await runner.submitAndRun(triggered);
      await ledger.transitionTask(first.id, status);
      const next = await runner.submitAndRun(triggered);
      expect(next.id).not.toBe(first.id);
      expect(await ledger.listTasks()).toHaveLength(2);
    }
  );

  it('does not deduplicate unrelated or empty trigger identities', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const tasks = [];
    for (const triggerKey of ['one', 'two', '', '', ' ', ' ', undefined, undefined]) {
      tasks.push(await runner.submitAndRun(input({ metadata: { triggerKey } })));
    }
    expect(new Set(tasks.map((task) => task.id)).size).toBe(8);
    expect(await ledger.listTasks()).toHaveLength(8);
  });

  it('reuses an overnight trigger ticket after runner recovery', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const triggered = input({ tier: 'overnight', metadata: { triggerKey: 'nightly:release' } });
    const first = await runner.submitAndRun(triggered);
    await runner.shutdownForRestart();
    const recoveredLedger = createLedger();
    const recoveredBackend = controlledExecutor();
    const recoveredRunner = createRunner(recoveredLedger, { oriaCore: recoveredBackend.executor });
    const next = await recoveredRunner.submitAndRun(triggered);
    expect(next.id).toBe(first.id);
    expect(await recoveredLedger.listTasks()).toHaveLength(1);
    expect(recoveredBackend.executions).toHaveLength(1);
  });

  it('coalesces a concurrent submission storm and multi-window retries under one submissionId', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const submitted = input({
      groupId: 'team',
      sessionId: 'session',
      tier: 'long-running',
      metadata: { submissionId: 'receipt-1', profileId: 'work' },
    });
    const submissions = await Promise.all(
      Array.from({ length: 10 }, () =>
        // A second window may deliver after the first one's reply: same receipt, same task.
        runner.submitAndRun(structuredClone(submitted))
      )
    );
    expect(new Set(submissions.map((task) => task.id)).size).toBe(1);
    await waitExecutions(backend, 1);
    const late = await runner.submitAndRun(structuredClone(submitted));
    expect(late.id).toBe(submissions[0].id);
    expect(await ledger.listTasks()).toHaveLength(1);
    expect(backend.executions).toHaveLength(1);
  });

  it.each(['queued', 'running', 'retrying', 'awaiting_approval', 'paused'] as const)(
    'reopens every %s record with the same submissionId instead of executing it again',
    async (status) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(
        ledger,
        { oriaCore: backend.executor },
        { pollIntervalMs: 60_000 }
      );
      await runner.start();
      const submitted = input({ metadata: { submissionId: `receipt-${status}` } });
      const existing = await ledger.createTask(submitted);
      if (status !== 'queued') await ledger.transitionTask(existing.id, 'running');
      if (status === 'retrying') {
        await ledger.transitionTask(existing.id, 'retrying', { nextRetryAt: Date.now() + 60_000 });
      } else if (status === 'awaiting_approval') {
        await ledger.requestApproval(existing.id, { summary: 'Review the change' });
      } else if (status === 'paused') {
        await ledger.transitionTask(existing.id, 'paused');
      }
      const repeated = await runner.submitAndRun(structuredClone(submitted));
      expect(repeated.id).toBe(existing.id);
      expect(await ledger.listTasks()).toHaveLength(1);
      // The runner is allowed to start the original queued task once.
      expect(backend.executions).toHaveLength(status === 'queued' ? 1 : 0);
      await runner.submitAndRun(structuredClone(submitted));
      expect(backend.executions).toHaveLength(status === 'queued' ? 1 : 0);
    }
  );

  it.each(['completed', 'failed'] as const)(
    'returns the finished %s record for a re-sent submissionId instead of running it again',
    async (status) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(ledger, { oriaCore: backend.executor });
      const submitted = input({ metadata: { submissionId: `receipt-${status}` } });
      const first = await runner.submitAndRun(submitted);
      const execution = await waitExecutions(backend, 1);
      if (status === 'completed') {
        execution.sink.settled({ ok: true, briefing: { summary: 'Done' } });
      } else {
        execution.sink.settled({ ok: false, error: new Error('boom') });
      }
      await waitTask(ledger, first.id, (task) => expect(task.status).toBe(status));
      const repeated = await runner.submitAndRun(structuredClone(submitted));
      expect(repeated.id).toBe(first.id);
      expect(repeated.status).toBe(status);
      expect(await ledger.listTasks()).toHaveLength(1);
      expect(backend.executions).toHaveLength(1);
    }
  );

  it('returns a cancelled record for a re-sent submissionId instead of running it again', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const submitted = input({ metadata: { submissionId: 'receipt-cancelled' } });
    const first = await runner.submitAndRun(submitted);
    await runner.cancelTask(first.id);
    const repeated = await runner.submitAndRun(structuredClone(submitted));
    expect(repeated.id).toBe(first.id);
    expect(repeated.status).toBe('cancelled');
    expect(await ledger.listTasks()).toHaveLength(1);
  });

  it('reuses the persisted submissionId after a restart and rejects a mismatched request', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const submitted = input({
      groupId: 'team',
      sessionId: 'session',
      tier: 'long',
      budget: { maxRetries: 2 },
      metadata: { submissionId: 'receipt-restart', profileId: 'work' },
    });
    const durable = await runner.submitAndRun(submitted);
    await ledger.bindSession(durable.id, 'bound-session');
    await ledger.transitionTask(durable.id, 'failed', { error: new Error('boom') });

    const recoveredLedger = createLedger();
    const recoveredBackend = controlledExecutor();
    const recoveredRunner = createRunner(recoveredLedger, { oriaCore: recoveredBackend.executor });
    const repeated = await recoveredRunner.submitAndRun(structuredClone(submitted));
    expect(repeated.id).toBe(durable.id);
    expect(repeated.status).toBe('failed');
    expect(recoveredBackend.executions).toHaveLength(0);

    const variants: Partial<CreateBotTaskInput>[] = [
      { botId: 'other-bot' },
      { prompt: 'Different prompt' },
      { backend: 'worktree' },
      { groupId: 'other-group' },
      { sessionId: 'other-session' },
      { tier: 'short' },
      { tier: 'long-running' },
      { cwd: '/tmp/elsewhere' },
      { metadata: { submissionId: 'receipt-restart', profileId: 'personal' } },
      { metadata: { submissionId: 'receipt-restart', profileId: 'work', targetBotId: 'x' } },
    ];
    for (const variant of variants) {
      await expect(
        recoveredRunner.submitAndRun({ ...structuredClone(submitted), ...variant })
      ).rejects.toThrow(/already used for a different task/);
    }
    expect(await recoveredLedger.listTasks()).toHaveLength(1);

    // The task may bind its own backend session as it runs; that bound session id is an
    // execution artifact, so the original receipt may still be re-sent unchanged.
    const reused = await recoveredRunner.submitAndRun(structuredClone(submitted));
    expect(reused.id).toBe(durable.id);
    expect(reused.sessionId).toBe('bound-session');
    expect(reused.metadata?.sessionId ?? submitted.sessionId).toBe('session');
    expect(recoveredBackend.executions).toHaveLength(0);

    // But the user-chosen tier is part of the submission: tampering it is rejected.
    await expect(
      recoveredRunner.submitAndRun({ ...structuredClone(submitted), tier: 'short' })
    ).rejects.toThrow(/already used for a different task/);
    expect(await recoveredLedger.listTasks()).toHaveLength(1);
    expect(recoveredBackend.executions).toHaveLength(0);
  });

  it('keeps the legacy duplicating behaviour for blank submission ids', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const tasks = [];
    for (const submissionId of ['', ' ', undefined, undefined]) {
      tasks.push(await runner.submitAndRun(input({ metadata: { submissionId } })));
    }
    expect(new Set(tasks.map((task) => task.id)).size).toBe(4);
    expect(await ledger.listTasks()).toHaveLength(4);
  });

  it('clears the old submission id and fingerprint when a failed task is explicitly retried', async () => {
    const ledger = createLedger();
    const failing = controlledExecutor('oriaCore', () =>
      Promise.reject(new Error('backend refused'))
    );
    const runner = createRunner(ledger, { oriaCore: failing.executor });
    const submitted = input({ metadata: { submissionId: 'receipt-retry', profileId: 'work' } });
    const first = await runner.submitAndRun(submitted);
    await waitTask(ledger, first.id, (task) => expect(task.status).toBe('failed'));

    // Explicit retry of the failed task must produce a new record, not return the failure.
    const retry = await runner.retryTask(first.id);
    expect(retry.task.id).not.toBe(first.id);
    expect(retry.task.status).not.toBe('failed');
    expect(retry.task.metadata?.submissionId).toBeUndefined();
    expect(retry.task.metadata?.submissionFingerprint).toBeUndefined();
    expect(retry.task.metadata?.retryOfTaskId).toBe(first.id);
    expect(retry.task.metadata?.profileId).toBe('work');
    expect(failing.executions).toHaveLength(2);

    // A later resend of the original receipt still opens the original (failed) record.
    const resent = await runner.submitAndRun(structuredClone(submitted));
    expect(resent.id).toBe(first.id);
    expect(resent.status).toBe('failed');
    expect(await ledger.listTasks()).toHaveLength(2);
  });

  it('allows retrying a cancelled group stage and dispatching a distinct stage', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const stageInput = input({ groupId: 'team', metadata: { goalId: 'goal', stageId: 'stage' } });
    const first = await runner.submitAndRun(stageInput);
    await runner.cancelTask(first.id);
    const retry = await runner.submitAndRun(stageInput);
    expect(retry.id).not.toBe(first.id);
    const next = await runner.submitAndRun({
      ...stageInput,
      metadata: { goalId: 'goal', stageId: 'next' },
    });
    expect(next.id).not.toBe(retry.id);
    expect(await ledger.listTasks({ groupId: 'team' })).toHaveLength(3);
  });

  it('allows cancellation while the Oracle is pending and fences its late delivery', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const { verify, whilePending } = pendingOracle();
    const onError = vi.fn();
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      {
        oracleVerifier: { verify },
        onError,
      }
    );
    const task = await runner.submitAndRun(input({ tier: 'overnight' }));
    const execution = await waitExecutions(backend, 1);
    const cancelled = await whilePending(ledger, execution, () => runner.cancelTask(task.id));
    expect(cancelled.status).toBe('cancelled');
    const next = await runner.submitAndRun(input());
    const nextExecution = await waitExecutions(backend, 2);
    nextExecution.sink.settled({ ok: true, briefing: { summary: 'Queue still works' } });
    await waitTask(ledger, next.id, (record) => expect(record.status).toBe('completed'));
    expect((await ledger.getTask(task.id))?.delivery).toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });

  it('shuts down while the Oracle is pending and ignores its eventual result', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const { verify, whilePending } = pendingOracle();
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      { oracleVerifier: { verify } }
    );
    const task = await runner.submitAndRun(input({ tier: 'overnight' }));
    const execution = await waitExecutions(backend, 1);
    await whilePending(ledger, execution, () => runner.shutdownForRestart());
    expect((await ledger.getTask(task.id))?.status).toBe('retrying');
    expect((await ledger.getTask(task.id))?.delivery).toBeUndefined();
    expect(execution.handle.cancel).toHaveBeenCalledTimes(1);
  });

  it('fences Oracle delivery when shutdown starts during its final ledger lookup', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const verification = deferred<undefined>();
    const verify = vi.fn(() => verification.promise);
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      { oracleVerifier: { verify } }
    );
    const task = await runner.submitAndRun(input({ tier: 'overnight' }));
    const execution = await waitExecutions(backend, 1);
    execution.sink.settled({ ok: true, briefing: { summary: 'Awaiting Oracle' } });
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(1), { interval: 5 });
    const lookupStarted = deferred<void>();
    const releaseLookup = deferred<void>();
    const getTask = ledger.getTask.bind(ledger);
    const heldLookup = vi.spyOn(ledger, 'getTask').mockImplementationOnce(async (taskId) => {
      const current = await getTask(taskId);
      lookupStarted.resolve();
      await releaseLookup.promise;
      return current;
    });
    try {
      verification.resolve(undefined);
      await lookupStarted.promise;
      const shutdown = runner.shutdownForRestart();
      releaseLookup.resolve();
      await shutdown;
      expect((await ledger.getTask(task.id))?.status).toBe('retrying');
      expect((await ledger.getTask(task.id))?.delivery).toBeUndefined();
    } finally {
      releaseLookup.resolve();
      heldLookup.mockRestore();
    }
  });

  it.each([
    { tier: 'short', powerSaveCount: 0 },
    { tier: 'long', powerSaveCount: 0 },
    { tier: 'long-running', powerSaveCount: 1 },
    { tier: 'overnight', powerSaveCount: 1 },
  ] as const)(
    'delivers and releases resources for a $tier task',
    async ({ tier, powerSaveCount }) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(ledger, { oriaCore: backend.executor });
      const task = await runner.submitAndRun(input({ tier }));
      const execution = await waitExecutions(backend, 1);
      await waitTask(ledger, task.id, (record) => expect(record.status).toBe('running'));
      expect(activePowerSave.size).toBe(powerSaveCount);

      execution.sink.checkpoint({ phase: 2, summary: 'Release summary drafted' });
      execution.sink.usage({ input: 12, output: 8 });
      execution.sink.settled({
        ok: true,
        briefing: {
          summary: 'Prepared the release summary',
          artifacts: ['release-summary.md'],
          diffStats: { additions: 4, deletions: 1, filesChanged: 1 },
        },
      });

      const completed = await waitTask(ledger, task.id, (record) => {
        expect(record.status).toBe('completed');
        expect(record.delivery).toMatchObject({
          summary: 'Prepared the release summary',
          artifacts: ['release-summary.md'],
          diffStats: { additions: 4, deletions: 1, filesChanged: 1 },
          tokenUsage: { input: 12, output: 8, total: 20 },
          acknowledgedAt: null,
        });
      });
      expect(completed.checkpoint).toMatchObject({ phase: 2, summary: 'Release summary drafted' });
      expect(activePowerSave.size).toBe(0);
      expect(
        (await ledger.listTasks({ unacknowledgedOnly: true })).map((record) => record.id)
      ).toEqual([task.id]);
      await ledger.acknowledgeDelivery(task.id);
      expect(await ledger.listTasks({ unacknowledgedOnly: true })).toEqual([]);
    }
  );

  it('persists synchronous output and completion emitted before start returns its handle', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor('oriaCore', (execution) => {
      execution.sink.output({ text: 'Synchronous release findings', stream: 'assistant' });
      execution.sink.usage({ input: 3, output: 2 });
      execution.sink.settled({ ok: true, briefing: { summary: 'Synchronous completion' } });
    });
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input());

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('completed');
      expect(record.delivery?.summary).toBe('Synchronous completion');
      expect(record.tokenUsage.total).toBe(5);
      expect(record.checkpoint?.summary).toContain('Synchronous release findings');
    });
    expect(backend.executions).toHaveLength(1);
  });

  it('honours exponential retry due times and stops after the retry budget', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ budget: { maxRetries: 2 } }));
    const first = await waitExecutions(backend, 1);
    first.sink.settled({ ok: false, error: { code: 'ECONNRESET', message: 'connection reset' } });

    const second = await waitExecutions(backend, 2);
    second.sink.settled({ ok: false, error: { status: 503, message: 'upstream unavailable' } });
    const third = await waitExecutions(backend, 3);
    third.sink.settled({ ok: false, error: { status: 429, message: 'rate limited' } });

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('failed');
      expect(record.retryCount).toBe(2);
    });
    const retries = (await ledger.getTaskEvents(task.id)).filter(
      (event) => event.type === 'task.retry_scheduled'
    );
    expect(retries.map((event) => event.data?.delayMs)).toEqual([20, 40]);
    expect(retries.map((event) => Number(event.data?.nextRetryAt) - event.at)).toEqual([20, 40]);
    expect(second.launchedAt).toBeGreaterThanOrEqual(Number(retries[0].data?.nextRetryAt));
    expect(third.launchedAt).toBeGreaterThanOrEqual(Number(retries[1].data?.nextRetryAt));
    await delay(120);
    expect(backend.executions).toHaveLength(3);
  });

  it.each([true, false])(
    'retains CLI stderr exactly once when the backend included it: %s',
    async (included) => {
      const ledger = createLedger();
      const backend = controlledExecutor('codex-cli');
      const runner = createRunner(ledger, { 'codex-cli': backend.executor });
      const task = await runner.submitAndRun(input({ backend: 'codex-cli', tier: 'overnight' }));
      const { sink } = await waitExecutions(backend, 1);
      await sink.prepareCli!(task.prompt);
      const detail = 'Not inside a trusted directory and --skip-git-repo-check was not specified.';
      const status = 'codex exited with code 1.';
      sink.output({ stream: 'stderr', text: `${detail}\n` });
      sink.settled({ ok: false, error: new Error(included ? `${status}\n${detail}` : status) });
      const paused = await waitTask(ledger, task.id, (record) => {
        expect(record.status).toBe('paused');
      });
      expect(paused.resumeReason).toBe('cli_unconfirmed');
      expect(paused.lastError?.message).toBe(`${status}\n${detail}`);
    }
  );

  it('fails authentication errors immediately without scheduling a retry', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ tier: 'overnight' }));
    const execution = await waitExecutions(backend, 1);
    execution.sink.settled({ ok: false, error: { status: 401, message: 'Unauthorized' } });

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('failed');
      expect(record.retryCount).toBe(0);
      expect(record.lastError).toMatchObject({ retryable: false, reason: 'auth' });
    });
    await delay(80);
    expect(backend.executions).toHaveLength(1);
    expect(
      (await ledger.getTaskEvents(task.id)).some((event) => event.type === 'task.retry_scheduled')
    ).toBe(false);
    expect(activePowerSave.size).toBe(0);
  });

  it('records a rejected startup handle as failure and releases its queue capacity', async () => {
    const ledger = createLedger();
    let launches = 0;
    const backend = controlledExecutor('oriaCore', () => {
      if (++launches === 1) throw Object.assign(new Error('Unauthorized'), { status: 401 });
    });
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      { maxConcurrent: 1, onError: vi.fn() }
    );
    const failed = await runner.submitAndRun(input());
    const next = await runner.submitAndRun(input());

    await waitTask(ledger, failed.id, (record) => {
      expect(record.status).toBe('failed');
      expect(record.retryCount).toBe(0);
      expect(record.lastError?.reason).toBe('auth');
    });
    const second = await waitExecutions(backend, 2);
    expect(second.task.id).toBe(next.id);
    second.sink.settled({ ok: true, briefing: { summary: 'Queue survived startup failure' } });
    await waitTask(ledger, next.id, (record) => expect(record.status).toBe('completed'));
  });

  it('ignores a second settlement from the same attempt', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input());
    const execution = await waitExecutions(backend, 1);
    execution.sink.settled({ ok: true, briefing: { summary: 'First result wins' } });
    execution.sink.settled({ ok: false, error: { status: 503 } });

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('completed');
      expect(record.delivery?.summary).toBe('First result wins');
      expect(record.retryCount).toBe(0);
    });
    const events = await ledger.getTaskEvents(task.id);
    expect(events.filter((event) => event.type === 'task.delivered')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'task.retry_scheduled')).toHaveLength(0);
  });

  it.each(['approved', 'rejected'] as const)(
    'waits for an approval and continues after the default %s decision',
    async (decision) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(ledger, { oriaCore: backend.executor });
      const task = await runner.submitAndRun(input({ tier: 'overnight' }));
      const execution = await waitExecutions(backend, 1);
      let decided = false;
      const approval = execution.sink
        .approval({ id: 'release-approval', summary: 'Publish release?', operation: 'publish' })
        .then((value) => {
          decided = true;
          return value;
        });

      await waitTask(ledger, task.id, (record) => {
        expect(record.status).toBe('awaiting_approval');
        expect(record.approvals[0].decision).toBeUndefined();
      });
      expect(decided).toBe(false);
      expect(activePowerSave.size).toBe(0);
      await runner.resolveApproval(task.id, 'release-approval', decision);
      expect(await approval).toBe(decision);
      await waitTask(ledger, task.id, (record) => expect(record.status).toBe('running'));
      expect(backend.executions).toHaveLength(1);
      execution.sink.settled({ ok: true, briefing: { summary: 'Continued after decision' } });
      await waitTask(ledger, task.id, (record) => expect(record.status).toBe('completed'));
    }
  );

  it.each([
    { onReject: 'pause', status: 'paused', control: 'pause' },
    { onReject: 'cancel', status: 'cancelled', control: 'cancel' },
  ] as const)('applies a single approval rejection override: $onReject', async (choice) => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ tier: 'overnight' }));
    const execution = await waitExecutions(backend, 1);
    const approval = execution.sink.approval({
      id: 'delete-approval',
      summary: 'Delete old output?',
    });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('awaiting_approval'));

    const resolved = await runner.resolveApproval(task.id, 'delete-approval', 'rejected', {
      onReject: choice.onReject,
    });
    expect(resolved.status).toBe(choice.status);
    expect(await approval).toBe('rejected');
    await vi.waitFor(() => expect(execution.handle[choice.control]).toHaveBeenCalledTimes(1));
    execution.sink.usage({ total: 500 });
    execution.sink.settled({ ok: true, briefing: { summary: 'Late completion' } });
    await delay(50);
    const parked = await ledger.getTask(task.id);
    expect(parked).toMatchObject({ status: choice.status, tokenUsage: { total: 0 } });
    expect(parked?.delivery).toBeUndefined();
    expect(activePowerSave.size).toBe(0);
  });

  it('reconciles a native approval timeout before the executor completes', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input());
    const execution = await waitExecutions(backend, 1);
    const pending = execution.sink.approval({ id: 'native-expiry', summary: 'Approve command?' });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('awaiting_approval'));
    execution.sink.approvalResolved?.('native-expiry', 'rejected', 'timed_out');
    execution.sink.settled({ ok: true, briefing: { summary: 'Skipped expired operation' } });
    expect(await pending).toBe('rejected');
    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('completed');
      expect(record.approvals[0]).toMatchObject({ decision: 'rejected', note: 'timed_out' });
    });
  });

  it('retains a concurrency slot when cancellation cannot confirm termination', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const onError = vi.fn();
    const runner = createRunner(
      ledger,
      { oriaCore: backend.executor },
      { maxConcurrent: 1, onError }
    );
    const first = await runner.submitAndRun(input());
    const execution = await waitExecutions(backend, 1);
    execution.handle.cancel.mockRejectedValueOnce(new Error('Termination unconfirmed'));
    await runner.cancelTask(first.id);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    const next = await runner.submitAndRun(input());
    await delay(30);
    expect(backend.executions).toHaveLength(1);
    expect((await ledger.getTask(next.id))?.status).toBe('queued');
    // Shutdown retries the handle; its second cancellation confirms termination.
    await runner.shutdownForRestart();
    expect(execution.handle.cancel).toHaveBeenCalledTimes(2);
  });

  it('keeps the original approval waiter when a duplicate request is rejected', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input());
    const execution = await waitExecutions(backend, 1);
    let originalDecision: string | undefined;
    void execution.sink
      .approval({ id: 'same-approval', summary: 'Approve release?' })
      .then((decision) => {
        originalDecision = decision;
      });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('awaiting_approval'));
    await expect(
      execution.sink.approval({ id: 'same-approval', summary: 'Approve release?' })
    ).rejects.toThrow();

    await runner.resolveApproval(task.id, 'same-approval', 'approved');
    await vi.waitFor(() => expect(originalDecision).toBe('approved'), {
      interval: 5,
      timeout: 200,
    });
    execution.sink.settled({ ok: true, briefing: { summary: 'Original approval was delivered' } });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('completed'));
  });

  it('pauses the execution, resumes its checkpoint, and ignores callbacks from the paused attempt', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ tier: 'long-running' }));
    const first = await waitExecutions(backend, 1);
    first.sink.checkpoint({
      phase: 4,
      summary: 'Saved phase four',
      attemptedPaths: ['approach-a'],
    });
    await waitTask(ledger, task.id, (record) => expect(record.checkpoint?.phase).toBe(4));

    expect((await runner.pauseTask(task.id, 'Review progress')).status).toBe('paused');
    await vi.waitFor(() => expect(first.handle.pause).toHaveBeenCalledTimes(1));
    first.sink.checkpoint({ phase: 99, summary: 'Stale phase' });
    first.sink.usage({ total: 999 });
    first.sink.settled({ ok: true, briefing: { summary: 'Stale result' } });
    await runner.resumeTask(task.id);
    const second = await waitExecutions(backend, 2);
    expect(second.kind).toBe('resume');
    expect(second.task.checkpoint).toMatchObject({ phase: 4, summary: 'Saved phase four' });
    second.sink.usage({ input: 2, output: 1 });
    second.sink.settled({ ok: true, briefing: { summary: 'Resumed result' } });

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('completed');
      expect(record.delivery?.summary).toBe('Resumed result');
      expect(record.tokenUsage.total).toBe(3);
      expect(record.checkpoint?.phase).toBe(4);
    });
  });

  it('falls back to a checkpoint-enriched start when the executor cannot resume', async () => {
    const ledger = createLedger();
    const task = await ledger.createTask(input({ tier: 'long' }));
    await ledger.transitionTask(task.id, 'running');
    await ledger.recordCheckpoint(task.id, {
      phase: 6,
      summary: 'Already reviewed authentication changes',
      attemptedPaths: ['release/authentication.md'],
      lastArtifact: 'draft-summary.md',
    });
    await ledger.transitionTask(task.id, 'paused');
    const backend = controlledExecutor();
    backend.executor.resume = vi.fn(async () => null);
    const runner = createRunner(ledger, { oriaCore: backend.executor });

    await runner.resumeTask(task.id);
    const execution = await waitExecutions(backend, 1);
    expect(execution.kind).toBe('start');
    expect(execution.task.prompt).toContain('Prepare a release summary');
    expect(execution.task.prompt).toContain('Already reviewed authentication changes');
    expect(execution.task.prompt).toContain('release/authentication.md');
    expect(execution.task.prompt).toContain('draft-summary.md');
    execution.sink.settled({ ok: true, briefing: { summary: 'Checkpoint fallback completed' } });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('completed'));
    expect((await ledger.getTask(task.id))?.prompt).toBe('Prepare a release summary');
  });

  it('persists the backend session and working directory through restart', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(
      input({ tier: 'overnight', cwd: '/work/release-project' })
    );
    const execution = await waitExecutions(backend, 1);
    expect(execution.task.cwd).toBe('/work/release-project');
    execution.sink.session?.('backend-session-123');
    await waitTask(ledger, task.id, (record) =>
      expect(record.sessionId).toBe('backend-session-123')
    );
    await runner.shutdownForRestart();

    const recoveredLedger = createLedger();
    const recoveredBackend = controlledExecutor();
    const recovered = createRunner(recoveredLedger, { oriaCore: recoveredBackend.executor });
    await recovered.start();
    const resumed = await waitExecutions(recoveredBackend, 1);
    expect(resumed.task).toMatchObject({
      id: task.id,
      cwd: '/work/release-project',
      sessionId: 'backend-session-123',
    });
    resumed.sink.settled({ ok: true, briefing: { summary: 'Resumed in the same workspace' } });
    await waitTask(recoveredLedger, task.id, (record) => expect(record.status).toBe('completed'));
  });

  it('cancels a running execution and fences its later callbacks', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input());
    const execution = await waitExecutions(backend, 1);

    const cancelled = await runner.cancelTask(task.id, 'No longer needed');
    expect(cancelled.status).toBe('cancelled');
    await vi.waitFor(() => expect(execution.handle.cancel).toHaveBeenCalledTimes(1));
    execution.sink.checkpoint({ phase: 10, summary: 'Stale checkpoint' });
    execution.sink.usage({ total: 50 });
    execution.sink.settled({ ok: false, error: { status: 503 } });
    await delay(80);
    expect(await ledger.getTask(task.id)).toMatchObject({
      status: 'cancelled',
      retryCount: 0,
      tokenUsage: { total: 0 },
    });
    expect((await ledger.getTask(task.id))?.checkpoint).toEqual(cancelled.checkpoint);
    expect(backend.executions).toHaveLength(1);
  });

  it('cancels a handle that arrives after cancellation was requested', async () => {
    const ledger = createLedger();
    const pendingHandle = deferred<BotTaskExecutionHandle>();
    const backend = controlledExecutor('oriaCore', () => pendingHandle.promise);
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input());
    const execution = await waitExecutions(backend, 1);
    try {
      const cancelled = runner.cancelTask(task.id);
      await waitTask(ledger, task.id, (record) => expect(record.status).toBe('cancelled'));
      pendingHandle.resolve(execution.handle);
      await cancelled;
      await vi.waitFor(() => expect(execution.handle.cancel).toHaveBeenCalledTimes(1));
      execution.sink.settled({ ok: true, briefing: { summary: 'Too late' } });
      await delay(30);
      expect((await ledger.getTask(task.id))?.delivery).toBeUndefined();
    } finally {
      pendingHandle.resolve(execution.handle);
    }
  });

  it('recovers an overnight task automatically and an ordinary task only after manual resume', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const overnight = await runner.submitAndRun(input({ tier: 'overnight' }));
    const ordinary = await runner.submitAndRun(input({ tier: 'long' }));
    await waitExecutions(backend, 2);
    const overnightExecution = backend.executions.find((run) => run.task.id === overnight.id)!;
    const ordinaryExecution = backend.executions.find((run) => run.task.id === ordinary.id)!;
    overnightExecution.sink.checkpoint({ phase: 3, summary: 'Overnight progress' });
    ordinaryExecution.sink.checkpoint({ phase: 2, summary: 'Ordinary progress' });
    await waitTask(ledger, overnight.id, (record) => expect(record.checkpoint?.phase).toBe(3));
    await waitTask(ledger, ordinary.id, (record) => expect(record.checkpoint?.phase).toBe(2));

    await runner.shutdownForRestart();
    expect(activePowerSave.size).toBe(0);
    const persisted = JSON.parse(await readFile(join(rootDir, 'tasks.json'), 'utf8'));
    expect(JSON.stringify(persisted)).toContain('Overnight progress');
    const recoveredLedger = createLedger();
    const recoveredBackend = controlledExecutor();
    const recovered = createRunner(recoveredLedger, { oriaCore: recoveredBackend.executor });
    await Promise.all([recovered.start(), recovered.start()]);
    const autoResumed = await waitExecutions(recoveredBackend, 1);
    expect(autoResumed.kind).toBe('resume');
    expect(autoResumed.task).toMatchObject({
      id: overnight.id,
      checkpoint: { phase: 3, summary: 'Overnight progress' },
      retryCount: 0,
    });
    expect(await recoveredLedger.getTask(ordinary.id)).toMatchObject({
      status: 'paused',
      resumeReason: 'interrupted_by_restart',
    });
    await recovered.resumeTask(ordinary.id);
    const manuallyResumed = await waitExecutions(recoveredBackend, 2);
    expect(manuallyResumed.task).toMatchObject({ id: ordinary.id, checkpoint: { phase: 2 } });
    autoResumed.sink.settled({ ok: true, briefing: { summary: 'Overnight recovered' } });
    manuallyResumed.sink.settled({ ok: true, briefing: { summary: 'Ordinary recovered' } });
    await waitTask(recoveredLedger, overnight.id, (record) =>
      expect(record.status).toBe('completed')
    );
    await waitTask(recoveredLedger, ordinary.id, (record) =>
      expect(record.status).toBe('completed')
    );
  });

  it.each(['overnight', 'long'] as const)(
    'preserves a pending %s approval across shutdown and routes its decision to recovery',
    async (tier) => {
      const ledger = createLedger();
      const backend = controlledExecutor();
      const runner = createRunner(ledger, { oriaCore: backend.executor });
      const task = await runner.submitAndRun(input({ tier }));
      const execution = await waitExecutions(backend, 1);
      const oldDecision = execution.sink.approval({
        id: 'persisted-approval',
        summary: 'Proceed?',
      });
      await waitTask(ledger, task.id, (record) => expect(record.status).toBe('awaiting_approval'));
      await runner.shutdownForRestart();
      // An orphaned executor must be released without performing the operation.
      expect(await oldDecision).toBe('rejected');

      const recoveredLedger = createLedger();
      const recoveredBackend = controlledExecutor();
      const recovered = createRunner(recoveredLedger, { oriaCore: recoveredBackend.executor });
      await recovered.start();
      expect(await recoveredLedger.getTask(task.id)).toMatchObject({
        status: 'awaiting_approval',
        interruptedByRestart: true,
        approvals: [{ id: 'persisted-approval' }],
      });
      expect(recoveredBackend.executions).toHaveLength(0);
      await recovered.resolveApproval(task.id, 'persisted-approval', 'approved');
      if (tier === 'long') {
        expect((await recoveredLedger.getTask(task.id))?.status).toBe('paused');
        expect(recoveredBackend.executions).toHaveLength(0);
        await recovered.resumeTask(task.id);
      }
      const resumed = await waitExecutions(recoveredBackend, 1);
      expect(resumed.kind).toBe('resume');
      expect(resumed.task.approvals[0]).toMatchObject({
        id: 'persisted-approval',
        decision: 'approved',
      });
      resumed.sink.settled({ ok: true, briefing: { summary: 'Approved after restart' } });
      await waitTask(recoveredLedger, task.id, (record) => expect(record.status).toBe('completed'));
    }
  );

  it('does not dispatch a scheduled retry after shutdown', async () => {
    const ledger = createLedger({
      config: { backoff: { baseMs: 100, maxMs: 100, jitter: 0 } },
    });
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ tier: 'overnight' }));
    const execution = await waitExecutions(backend, 1);
    execution.sink.settled({ ok: false, error: { status: 503 } });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('retrying'));
    await runner.shutdownForRestart();
    await delay(150);
    expect(backend.executions).toHaveLength(1);
    expect(activePowerSave.size).toBe(0);
  });

  it('cancels every execution when one restart checkpoint cannot be persisted', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const firstTask = await runner.submitAndRun(input({ tier: 'overnight' }));
    const secondTask = await runner.submitAndRun(input({ tier: 'overnight' }));
    await waitExecutions(backend, 2);
    expect(activePowerSave.size).toBe(1);
    const diskError = Object.assign(new Error('No space left on device'), { code: 'ENOSPC' });
    const persistCheckpoint = ledger.recordCheckpoint.bind(ledger);
    vi.spyOn(ledger, 'recordCheckpoint').mockImplementation(async (taskId, checkpoint) => {
      if (taskId === firstTask.id) throw diskError;
      return persistCheckpoint(taskId, checkpoint);
    });

    const shutdownError = await runner.shutdownForRestart().then(
      () => null,
      (error: unknown) => error
    );
    // This expected rejected shutdown has already completed all its cleanup.
    runners = runners.filter((candidate) => candidate !== runner);
    expect(shutdownError).toBeInstanceOf(AggregateError);
    expect((shutdownError as AggregateError).errors).toContain(diskError);
    for (const execution of backend.executions) {
      expect(execution.handle.cancel).toHaveBeenCalledTimes(1);
    }
    expect(activePowerSave.size).toBe(0);
    expect(await ledger.getTask(secondTask.id)).toMatchObject({
      status: 'retrying',
      checkpoint: { resumeReason: 'interrupted_by_restart' },
    });
  });

  it('cancels live executions even if listing tasks fails during shutdown', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    await runner.submitAndRun(input({ tier: 'overnight' }));
    await runner.submitAndRun(input({ tier: 'long-running' }));
    await waitExecutions(backend, 2);
    const readError = Object.assign(new Error('Task snapshot cannot be read'), { code: 'EIO' });
    vi.spyOn(ledger, 'listTasks').mockRejectedValueOnce(readError);

    const shutdownError = await runner.shutdownForRestart().then(
      () => null,
      (error: unknown) => error
    );
    runners = runners.filter((candidate) => candidate !== runner);
    expect(shutdownError).toBeInstanceOf(AggregateError);
    expect((shutdownError as AggregateError).errors).toContain(readError);
    for (const execution of backend.executions) {
      expect(execution.handle.cancel).toHaveBeenCalledTimes(1);
    }
    expect(activePowerSave.size).toBe(0);
  });

  it('starts persisted queued work once while leaving construction idle', async () => {
    const ledger = createLedger();
    const task = await ledger.createTask(input());
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    expect(backend.executions).toHaveLength(0);
    expect((await ledger.getTask(task.id))?.status).toBe('queued');

    await Promise.all([runner.start(), runner.start(), runner.start()]);
    const execution = await waitExecutions(backend, 1);
    expect(execution.task.id).toBe(task.id);
    execution.sink.settled({ ok: true, briefing: { summary: 'Persisted queue dispatched' } });
    await waitTask(ledger, task.id, (record) => expect(record.status).toBe('completed'));
    await runner.start();
    expect(backend.executions).toHaveLength(1);
  });

  it('does not launch work when shutdown races the initial startup recovery', async () => {
    const ledger = createLedger();
    const task = await ledger.createTask(input({ tier: 'overnight' }));
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const startup = runner.start();
    const shutdown = runner.shutdownForRestart();
    await Promise.all([startup, shutdown]);

    expect(backend.executions).toHaveLength(0);
    expect((await ledger.getTask(task.id))?.status).toBe('queued');
    expect(activePowerSave.size).toBe(0);
    await expect(runner.start()).rejects.toThrow('shutting down');
  });

  it('preserves a future retry deadline when starting a recovered overnight task', async () => {
    let clock = 1_800_000_000_000;
    const now = () => clock;
    const ledger = createLedger({
      now,
      config: { backoff: { baseMs: 120, maxMs: 120, jitter: 0 } },
    });
    const task = await ledger.createTask(input({ tier: 'overnight' }));
    await ledger.transitionTask(task.id, 'running');
    const { task: retrying } = await ledger.recordFailure(task.id, { status: 503 });
    const deadline = clock + 120;
    expect(retrying.nextRetryAt).toBe(deadline);
    const recovered = createLedger({ now });
    const backend = controlledExecutor();
    const runner = createRunner(recovered, { oriaCore: backend.executor }, { now });
    clock = deadline - 1;
    await runner.start();

    expect(backend.executions).toHaveLength(0);
    expect((await recovered.getTask(task.id))?.nextRetryAt).toBe(deadline);
    clock = deadline;
    const execution = await waitExecutions(backend, 1);
    expect(execution.kind).toBe('resume');
    execution.sink.settled({ ok: true, briefing: { summary: 'Retried after recovery deadline' } });
    await waitTask(recovered, task.id, (record) => expect(record.status).toBe('completed'));
  });

  it('keeps work queued at the global cap even when its backend has free capacity', async () => {
    const ledger = createLedger();
    const oriaCore = controlledExecutor();
    const cli = controlledExecutor('codex-cli');
    const runner = createRunner(
      ledger,
      { oriaCore: oriaCore.executor, 'codex-cli': cli.executor },
      { maxConcurrent: 2, concurrencyByBackend: { oriaCore: 3, 'codex-cli': 3 } }
    );
    await runner.submitAndRun(input());
    await runner.submitAndRun(input({ backend: 'codex-cli' }));
    const queued = await runner.submitAndRun(input({ backend: 'codex-cli' }));
    const firstOriaCore = await waitExecutions(oriaCore, 1);
    await waitExecutions(cli, 1);
    expect((await ledger.getTask(queued.id))?.status).toBe('queued');
    expect(cli.executions).toHaveLength(1);

    firstOriaCore.sink.settled({ ok: true, briefing: { summary: 'Freed global capacity' } });
    const dispatched = await waitExecutions(cli, 2);
    expect(dispatched.task.id).toBe(queued.id);
    dispatched.sink.settled({ ok: true, briefing: { summary: 'Global queue advanced' } });
    cli.executions[0].sink.settled({
      ok: true,
      briefing: { summary: 'Other active task complete' },
    });
    await waitTask(ledger, queued.id, (record) => expect(record.status).toBe('completed'));
  });

  it('enforces global and per-backend concurrency while dispatching the remaining queue', async () => {
    const ledger = createLedger();
    const oriaCore = controlledExecutor();
    const cli = controlledExecutor('codex-cli');
    const runner = createRunner(
      ledger,
      { oriaCore: oriaCore.executor, 'codex-cli': cli.executor },
      { maxConcurrent: 2, concurrencyByBackend: { oriaCore: 1, 'codex-cli': 1 } }
    );
    const first = await runner.submitAndRun(input());
    const waitingOriaCore = await runner.submitAndRun(input());
    const firstCli = await runner.submitAndRun(input({ backend: 'codex-cli' }));
    const waitingCli = await runner.submitAndRun(input({ backend: 'codex-cli' }));
    const activeOriaCore = await waitExecutions(oriaCore, 1);
    const activeCli = await waitExecutions(cli, 1);
    expect(activeOriaCore.task.id).toBe(first.id);
    expect(activeCli.task.id).toBe(firstCli.id);
    expect((await ledger.getTask(waitingOriaCore.id))?.status).toBe('queued');
    expect((await ledger.getTask(waitingCli.id))?.status).toBe('queued');

    activeOriaCore.sink.settled({ ok: true, briefing: { summary: 'First Hermes result' } });
    const secondOriaCore = await waitExecutions(oriaCore, 2);
    expect(secondOriaCore.task.id).toBe(waitingOriaCore.id);
    expect(cli.executions).toHaveLength(1);
    activeCli.sink.settled({ ok: true, briefing: { summary: 'First CLI result' } });
    const secondCli = await waitExecutions(cli, 2);
    expect(secondCli.task.id).toBe(waitingCli.id);
    secondOriaCore.sink.settled({ ok: true, briefing: { summary: 'Second Hermes result' } });
    secondCli.sink.settled({ ok: true, briefing: { summary: 'Second CLI result' } });
    await waitTask(ledger, waitingOriaCore.id, (record) => expect(record.status).toBe('completed'));
    await waitTask(ledger, waitingCli.id, (record) => expect(record.status).toBe('completed'));
  });

  it('pauses an executor when usage reaches the token budget', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ budget: { maxTokens: 10 } }));
    const execution = await waitExecutions(backend, 1);
    execution.sink.usage({ input: 6, output: 4 });

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('paused');
      expect(record.resumeReason).toBe('budget_exceeded');
      expect(record.tokenUsage.total).toBe(10);
    });
    await vi.waitFor(() => expect(execution.handle.pause).toHaveBeenCalledTimes(1));
  });

  it('pauses an executor at its duration limit', async () => {
    let clock = 1_700_000_000_000;
    const ledger = createLedger({ now: () => clock });
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor }, { now: () => clock });
    const task = await runner.submitAndRun(input({ budget: { maxDurationMs: 100 } }));
    const execution = await waitExecutions(backend, 1);
    clock += 100;

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('paused');
      expect(record.resumeReason).toBe('duration_exceeded');
    });
    await vi.waitFor(() => expect(execution.handle.pause).toHaveBeenCalledTimes(1));
  });

  it('writes a periodic progress checkpoint when the executor remains active', async () => {
    const ledger = createLedger();
    const backend = controlledExecutor();
    const runner = createRunner(ledger, { oriaCore: backend.executor });
    const task = await runner.submitAndRun(input({ budget: { checkpointIntervalMs: 20 } }));
    const execution = await waitExecutions(backend, 1);
    execution.sink.output({ text: 'Working through release notes', stream: 'assistant' });

    await waitTask(ledger, task.id, (record) => {
      expect(record.status).toBe('running');
      expect(record.checkpoint?.summary).toContain('Working through release notes');
    });
    const checkpoints = (await ledger.getTaskEvents(task.id)).filter(
      (event) => event.type === 'task.checkpoint'
    );
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(checkpoints[0].at).toBeGreaterThanOrEqual(
      (await ledger.getTask(task.id))!.startedAt! + 20
    );
  });
});
