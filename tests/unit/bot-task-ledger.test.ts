import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assessOperationRisk,
  BOT_TASK_STATUSES,
  BOT_TASK_TRANSITIONS,
  BotTaskLedgerError,
  BotTaskLedgerService,
  BotTaskLedgerStore,
  canTransitionBotTask,
  checkTaskLimits,
  classifyRetryableError,
  computeBackoffMs,
  decideRetry,
  isCheckpointDue,
  PowerSaveGuard,
  resolveBotTaskTier,
  taskNeedsPowerSave,
  type BotTaskLedgerChange,
  type BotTaskLedgerServiceOptions,
  type BotTaskRecord,
  type BotTaskStatus,
  type CreateBotTaskInput,
  type PowerSaveAdapter,
} from '../../electron/modules/bot-task-ledger';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function createPowerSave() {
  let nextId = 100;
  const active = new Set<number>();
  const adapter: PowerSaveAdapter = {
    start: vi.fn(() => {
      const id = ++nextId;
      active.add(id);
      return id;
    }),
    stop: vi.fn((id: number) => {
      active.delete(id);
    }),
  };
  return { adapter, active };
}

describe('bot task ledger', () => {
  let rootDir: string;
  let clock: number;
  let idCounter: number;

  const createService = (options: Partial<BotTaskLedgerServiceOptions> = {}) =>
    new BotTaskLedgerService({
      rootDir,
      now: () => clock,
      createId: () => `task-${++idCounter}`,
      random: () => 0.5,
      ...options,
    });

  const baseInput = (overrides: Partial<CreateBotTaskInput> = {}): CreateBotTaskInput => ({
    botId: 'bot-a',
    backend: 'oriaCore',
    prompt: 'Summarise the release notes',
    ...overrides,
  });

  const expectLedgerError = async (promise: Promise<unknown>, code: BotTaskLedgerError['code']) => {
    const error = await promise.then(
      () => null,
      (cause: unknown) => cause
    );
    expect(error).toBeInstanceOf(BotTaskLedgerError);
    expect((error as BotTaskLedgerError).code).toBe(code);
  };

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'bot-task-ledger-'));
    clock = 1_700_000_000_000;
    idCounter = 0;
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  describe('task creation', () => {
    it('creates tasks in all four tiers with tier budgets', async () => {
      const service = createService();
      const tiers = ['short', 'long', 'long-running', 'overnight'] as const;
      const tasks = [];
      for (const tier of tiers) tasks.push(await service.createTask(baseInput({ tier })));

      expect(tasks.map((task) => task.tier)).toEqual([...tiers]);
      expect(tasks.every((task) => task.status === 'queued')).toBe(true);
      expect(tasks.every((task) => task.eventSeq === 1 && task.retryCount === 0)).toBe(true);
      const retries = tasks.map((task) => task.budget.maxRetries);
      expect(retries).toEqual([...retries].sort((a, b) => a - b));
      expect(tasks[3].budget.maxDurationMs).toBeGreaterThan(tasks[0].budget.maxDurationMs);
      expect(tasks[0].budget.checkpointIntervalMs).toBe(15 * MINUTE);
      expect(tasks[0].title).toBe('Summarise the release notes');
    });

    it('derives the tier from hints, prompt length and backend mode', () => {
      const tier = (overrides: Partial<CreateBotTaskInput>) =>
        resolveBotTaskTier(baseInput(overrides));

      expect(tier({})).toBe('short');
      expect(tier({ prompt: 'x'.repeat(2_000) })).toBe('long');
      expect(tier({ expectedDurationMs: 90_000 })).toBe('short');
      expect(tier({ expectedDurationMs: 5 * MINUTE })).toBe('long');
      expect(tier({ expectedDurationMs: 45 * MINUTE })).toBe('long-running');
      expect(tier({ expectedDurationMs: 6 * HOUR })).toBe('overnight');
      expect(tier({ overnight: true })).toBe('overnight');
      expect(tier({ backend: 'worktree' })).toBe('long-running');
      // An explicit tier always wins.
      expect(tier({ tier: 'short', overnight: true, backend: 'worktree' })).toBe('short');
    });

    it('honours configured thresholds and per-task budget overrides', async () => {
      const service = createService({
        config: {
          tierThresholds: {
            longMs: 1_000,
            longRunningMs: 2_000,
            overnightMs: 3_000,
            longPromptChars: 10,
          },
        },
      });
      const task = await service.createTask(
        baseInput({ expectedDurationMs: 3_500, budget: { maxTokens: 5_000, maxRetries: 2 } })
      );
      expect(task.tier).toBe('overnight');
      expect(task.budget.maxTokens).toBe(5_000);
      expect(task.budget.maxRetries).toBe(2);
      expect(task.budget.maxDurationMs).toBe(12 * HOUR);
    });

    it('rejects invalid input without writing anything', async () => {
      const service = createService();
      await expectLedgerError(service.createTask(baseInput({ botId: ' ' })), 'INVALID_INPUT');
      await expectLedgerError(service.createTask(baseInput({ prompt: '' })), 'INVALID_INPUT');
      await expectLedgerError(
        service.createTask(baseInput({ backend: 'gpt' as never })),
        'INVALID_INPUT'
      );
      await expectLedgerError(
        service.createTask(baseInput({ tier: 'forever' as never })),
        'INVALID_INPUT'
      );
      expect(await service.listTasks()).toEqual([]);
    });
  });

  describe('status machine', () => {
    it('walks a legal lifecycle and stamps timestamps', async () => {
      const service = createService();
      const task = await service.createTask(baseInput({ tier: 'long' }));

      clock += 1_000;
      const running = await service.transitionTask(task.id, 'running');
      expect(running.startedAt).toBe(clock);

      clock += 1_000;
      const paused = await service.transitionTask(task.id, 'paused');
      expect(paused.resumeReason).toBe('user_paused');

      clock += 1_000;
      const resumed = await service.transitionTask(task.id, 'running');
      expect(resumed.startedAt).toBe(running.startedAt);
      expect(resumed.resumeReason).toBeUndefined();

      clock += 1_000;
      const done = await service.transitionTask(task.id, 'completed', { reason: 'finished' });
      expect(done.status).toBe('completed');
      expect(done.finishedAt).toBe(clock);

      const events = await service.getTaskEvents(task.id);
      expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(events.map((event) => event.status)).toEqual([
        'queued',
        'running',
        'paused',
        'running',
        'completed',
      ]);
      expect(events[4]).toMatchObject({ fromStatus: 'running', data: { reason: 'finished' } });
    });

    // Each source status gets a fresh ledger. Appending all 64 cases to one
    // snapshot repeatedly rewrites unrelated tasks on a busy filesystem.
    it.each(BOT_TASK_STATUSES)('checks all transitions from %s', async (from) => {
      const service = createService();
      // Shortest legal route from `queued` to each status.
      const routes: Record<BotTaskStatus, BotTaskStatus[]> = {
        queued: [],
        running: ['running'],
        awaiting_approval: ['running', 'awaiting_approval'],
        paused: ['paused'],
        retrying: ['running', 'retrying'],
        completed: ['running', 'completed'],
        failed: ['failed'],
        cancelled: ['cancelled'],
      };
      const reach = async (status: BotTaskStatus) => {
        const task = await service.createTask(baseInput());
        for (const step of routes[status]) await service.transitionTask(task.id, step);
        return task.id;
      };

      for (const to of BOT_TASK_STATUSES) {
        const id = await reach(from);
        const legal = BOT_TASK_TRANSITIONS[from].includes(to);
        expect(canTransitionBotTask(from, to)).toBe(legal);
        if (legal) {
          expect((await service.transitionTask(id, to)).status).toBe(to);
        } else {
          await expectLedgerError(service.transitionTask(id, to), 'INVALID_TRANSITION');
          expect((await service.getTask(id))?.status).toBe(from);
        }
      }
    });

    it('never lets a terminal task change status again', async () => {
      const service = createService();
      for (const terminal of ['completed', 'failed', 'cancelled'] as const) {
        const task = await service.createTask(baseInput());
        await service.transitionTask(task.id, 'running');
        await service.transitionTask(task.id, terminal);
        const before = await service.getTask(task.id);

        for (const next of BOT_TASK_STATUSES) {
          await expectLedgerError(service.transitionTask(task.id, next), 'INVALID_TRANSITION');
        }
        await expectLedgerError(
          service.recordCheckpoint(task.id, { phase: 1, summary: 'late' }),
          'INVALID_TRANSITION'
        );
        await expectLedgerError(
          service.requestApproval(task.id, { summary: 'late' }),
          'INVALID_TRANSITION'
        );
        expect(await service.getTask(task.id)).toEqual(before);
      }
    });

    it('reports unknown tasks and unknown statuses', async () => {
      const service = createService();
      await expectLedgerError(service.transitionTask('missing', 'running'), 'TASK_NOT_FOUND');
      await expectLedgerError(service.transitionTask('../escape', 'running'), 'INVALID_INPUT');
      const task = await service.createTask(baseInput());
      await expectLedgerError(service.transitionTask(task.id, 'done' as never), 'INVALID_INPUT');
    });
  });

  describe('checkpoints', () => {
    it('stores the latest checkpoint and keeps earlier ones in the trail', async () => {
      const service = createService();
      const task = await service.createTask(baseInput({ tier: 'overnight' }));
      await service.transitionTask(task.id, 'running');

      await service.recordCheckpoint(task.id, {
        phase: 1,
        summary: 'Collected sources',
        attemptedPaths: ['search-api'],
      });
      clock += 5 * MINUTE;
      const updated = await service.recordCheckpoint(task.id, {
        phase: 2,
        summary: 'Drafted outline',
        lastTool: { name: 'write_file', callId: 'call-7' },
        lastArtifact: 'out/outline.md',
      });

      expect(updated.checkpoint).toEqual({
        phase: 2,
        summary: 'Drafted outline',
        // Carried over when the executor does not restate them.
        attemptedPaths: ['search-api'],
        lastTool: { name: 'write_file', callId: 'call-7' },
        lastArtifact: 'out/outline.md',
        updatedAt: clock,
      });
      const checkpoints = (await service.getTaskEvents(task.id)).filter(
        (event) => event.type === 'task.checkpoint'
      );
      expect(checkpoints).toHaveLength(2);
      expect(checkpoints[0].data).toMatchObject({ checkpoint: { phase: 1 } });
    });

    it('rejects malformed checkpoints', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await expectLedgerError(
        service.recordCheckpoint(task.id, { phase: Number.NaN, summary: 'x' }),
        'INVALID_INPUT'
      );
      await expectLedgerError(
        service.recordCheckpoint(task.id, { phase: 1, summary: '  ' }),
        'INVALID_INPUT'
      );
    });
  });

  describe('store durability', () => {
    it('keeps every update when many writers race', async () => {
      const service = createService();
      const task = await service.createTask(baseInput({ tier: 'long' }));
      await service.transitionTask(task.id, 'running');

      const writers = 40;
      await Promise.all(
        Array.from({ length: writers }, () => service.recordUsage(task.id, { input: 1, output: 2 }))
      );

      const final = await service.getTask(task.id);
      expect(final?.tokenUsage).toEqual({
        input: writers,
        output: writers * 2,
        total: writers * 3,
      });
      expect(final?.eventSeq).toBe(writers + 2);
      const events = await service.getTaskEvents(task.id);
      expect(events.map((event) => event.seq)).toEqual(
        Array.from({ length: writers + 2 }, (_, index) => index + 1)
      );
    });

    it('keeps the snapshot intact when different tasks are written concurrently', async () => {
      const service = createService();
      const created = await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          service.createTask(baseInput({ botId: `bot-${index % 5}` }))
        )
      );
      await Promise.all(created.map((task) => service.transitionTask(task.id, 'running')));

      // A second store on the same directory sees only complete, parseable state.
      const reopened = new BotTaskLedgerStore(rootDir);
      const tasks = await reopened.list();
      expect(tasks).toHaveLength(25);
      expect(tasks.every((task) => task.status === 'running')).toBe(true);
      expect(await reopened.list({ botId: 'bot-3' })).toHaveLength(5);

      const snapshot = JSON.parse(await readFile(join(rootDir, 'tasks.json'), 'utf8'));
      expect(Object.keys(snapshot.tasks)).toHaveLength(25);
      expect((await readdir(rootDir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it('does not let a failed mutation corrupt or block later writes', async () => {
      const store = new BotTaskLedgerStore(rootDir);
      const service = createService({ store });
      const task = await service.createTask(baseInput());

      await expect(
        store.update(task.id, () => {
          throw new Error('mutator failed');
        })
      ).rejects.toThrow('mutator failed');
      await expectLedgerError(
        store.update(task.id, (current) => ({ record: { ...current, id: 'other' } })),
        'INVALID_INPUT'
      );
      await expectLedgerError(store.insert(task), 'TASK_EXISTS');

      expect((await service.transitionTask(task.id, 'running')).status).toBe('running');
      expect((await store.get(task.id))?.eventSeq).toBe(2);
    });

    it('skips a torn final JSONL line and keeps appending after it', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'running');
      const logFile = join(rootDir, 'events', `${task.id}.jsonl`);

      // Simulate a crash in the middle of an append: half a line, no newline.
      await appendFile(logFile, '{"seq":3,"taskId":"task-1","type":"task.chec', 'utf8');

      const restarted = createService();
      expect((await restarted.getTaskEvents(task.id)).map((event) => event.seq)).toEqual([1, 2]);

      await restarted.recordCheckpoint(task.id, { phase: 1, summary: 'after crash' });
      const store = new BotTaskLedgerStore(rootDir);
      const log = await store.readEvents(task.id);
      expect(log.corruptLines).toBe(1);
      expect(log.events.map((event) => event.type)).toEqual([
        'task.created',
        'task.transitioned',
        'task.checkpoint',
      ]);
    });

    it('skips damaged lines anywhere in the trail and foreign entries', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      const logFile = join(rootDir, 'events', `${task.id}.jsonl`);
      await appendFile(
        logFile,
        [
          'not json at all',
          JSON.stringify({
            seq: 9,
            taskId: 'someone-else',
            type: 'task.created',
            at: 1,
            status: 'queued',
          }),
          '',
        ].join('\n'),
        'utf8'
      );
      const log = await new BotTaskLedgerStore(rootDir).readEvents(task.id);
      expect(log.events).toHaveLength(1);
      expect(log.corruptLines).toBe(2);
      expect((await new BotTaskLedgerStore(rootDir).readEvents('never-written')).events).toEqual(
        []
      );
    });

    it('sets an unreadable snapshot aside instead of overwriting it', async () => {
      await writeFile(join(rootDir, 'tasks.json'), '{"version":1,"tasks":{"task-9":', 'utf8');
      await writeFile(join(rootDir, 'tasks.json.123.1.tmp'), 'leftover', 'utf8');

      const service = createService();
      expect(await service.listTasks()).toEqual([]);
      await service.createTask(baseInput());

      const files = await readdir(rootDir);
      expect(files.some((name) => name.startsWith('tasks.json.corrupt-'))).toBe(true);
      expect(files.some((name) => name.endsWith('.tmp'))).toBe(false);
      expect(await createService().listTasks()).toHaveLength(1);
    });

    it('recovers usable records and preserves the full original snapshot before the next save', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      const file = join(rootDir, 'tasks.json');
      const snapshot = JSON.parse(await readFile(file, 'utf8'));
      snapshot.tasks.broken = { id: 'broken', status: 'exploded' };
      snapshot.tasks.badApproval = { ...task, id: 'badApproval', approvals: [null] };
      snapshot.tasks.badDelivery = { ...task, id: 'badDelivery', delivery: { summary: 'partial' } };
      await writeFile(file, JSON.stringify(snapshot), 'utf8');

      const recovered = createService();
      expect((await recovered.listTasks()).map((item) => item.id)).toEqual([task.id]);
      await recovered.createTask(baseInput());
      const backup = (await readdir(rootDir)).find((name) =>
        name.startsWith('tasks.json.corrupt-')
      );
      expect((await recovered.getOverview()).recoveryBackupPath).toBe(join(rootDir, backup!));
      expect(await readFile(join(rootDir, backup!), 'utf8')).toBe(JSON.stringify(snapshot));
      expect((await createService().listTasks()).length).toBe(2);
    });

    it.each([{ version: 2, tasks: {} }, { version: 1 }, { version: 1, tasks: [] }, null])(
      'refuses writes to unsupported snapshots and preserves the original bytes: %j',
      async (snapshot) => {
        const file = join(rootDir, 'tasks.json');
        const raw = JSON.stringify(snapshot, null, 2);
        await writeFile(file, raw);
        const service = createService();
        await expect(service.listTasks()).rejects.toThrow(/format/i);
        await expect(service.createTask(baseInput())).rejects.toThrow(/preserved/i);
        expect(await readFile(file, 'utf8')).toBe(raw);
      }
    );

    it.each([false, true])(
      'exposes only committed events after a failed save (restart=%s)',
      async (restart) => {
        const service = createService();
        const task = await service.createTask(baseInput());
        const file = join(rootDir, 'tasks.json');
        // Fail the atomic rename after the event append has actually succeeded.
        await rename(file, file + '.saved');
        await mkdir(file);
        await expect(service.transitionTask(task.id, 'running')).rejects.toThrow();
        await rm(file, { recursive: true });
        await rename(file + '.saved', file);

        const retry = restart ? createService() : service;
        expect((await retry.getTask(task.id))?.status).toBe('queued');
        expect((await retry.getTaskEvents(task.id)).map((event) => event.seq)).toEqual([1]);
        await retry.transitionTask(task.id, 'paused');
        const reopened = createService();
        expect(
          (await reopened.getTaskEvents(task.id)).map(({ seq, status }) => [seq, status])
        ).toEqual([
          [1, 'queued'],
          [2, 'paused'],
        ]);
        const lines = (await readFile(join(rootDir, 'events', task.id + '.jsonl'), 'utf8'))
          .trim()
          .split('\n');
        expect(lines.map((line) => JSON.parse(line).seq)).toEqual([1, 2]);
      }
    );

    it('reopens a previous built-in backend task and keeps its history when saving again', async () => {
      const task = await createService().createTask(baseInput());
      const file = join(rootDir, 'tasks.json');
      const snapshot = JSON.parse(await readFile(file, 'utf8'));
      snapshot.tasks[task.id].backend = 'hermes';
      await writeFile(file, JSON.stringify(snapshot));
      const reopened = createService();
      expect(await reopened.getTask(task.id)).toMatchObject({ id: task.id, backend: 'oriaCore' });
      await reopened.transitionTask(task.id, 'running');
      expect((await reopened.getTaskEvents(task.id)).map((event) => event.seq)).toEqual([1, 2]);
      expect(JSON.parse(await readFile(file, 'utf8')).tasks[task.id].backend).toBe('oriaCore');
    });

    it('reconciles pre-existing duplicate sequences without exposing an abandoned attempt', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'running');
      const file = join(rootDir, 'events', task.id + '.jsonl');
      const [first, last] = (await readFile(file, 'utf8')).trim().split('\n');
      const stale = JSON.stringify({ ...JSON.parse(last), status: 'paused' });
      await writeFile(file, [first, stale, last, ''].join('\n'));
      const reopened = createService();
      expect((await reopened.getTaskEvents(task.id)).map((event) => event.status)).toEqual([
        'queued',
        'running',
      ]);
      await reopened.transitionTask(task.id, 'completed');
      expect(
        (await readFile(file, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).seq)
      ).toEqual([1, 2, 3]);
    });

    it('filters by bot, group, status and tier', async () => {
      const service = createService();
      const a = await service.createTask(baseInput({ botId: 'bot-a', groupId: 'g1' }));
      clock += 1;
      const b = await service.createTask(
        baseInput({ botId: 'bot-b', groupId: 'g1', tier: 'long' })
      );
      clock += 1;
      const c = await service.createTask(baseInput({ botId: 'bot-a', tier: 'overnight' }));
      await service.transitionTask(b.id, 'running');
      await service.transitionTask(c.id, 'cancelled');

      const ids = async (filter: Parameters<typeof service.listTasks>[0]) =>
        (await service.listTasks(filter)).map((task) => task.id);

      expect(await ids(undefined)).toEqual([c.id, b.id, a.id]);
      expect(await ids({ botId: 'bot-a' })).toEqual([c.id, a.id]);
      expect(await ids({ groupId: 'g1' })).toEqual([b.id, a.id]);
      expect(await ids({ status: 'running' })).toEqual([b.id]);
      expect(await ids({ status: ['queued', 'cancelled'] })).toEqual([c.id, a.id]);
      expect(await ids({ tier: ['long', 'overnight'] })).toEqual([c.id, b.id]);
      expect(await ids({ botId: 'bot-a', status: 'queued', groupId: 'g1' })).toEqual([a.id]);
    });

    it('hands out copies, so callers cannot change stored state', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      task.status = 'completed';
      task.approvals.push({ id: 'x', kind: 'k', summary: 's', risk: 'high', requestedAt: 0 });
      const stored = await service.getTask(task.id);
      expect(stored?.status).toBe('queued');
      expect(stored?.approvals).toEqual([]);
    });
  });

  describe('startup recovery', () => {
    it('pauses ordinary running tasks and requeues overnight ones for retry', async () => {
      const power = createPowerSave();
      const before = createService({ powerSave: power.adapter });
      const ordinary = await before.createTask(baseInput({ tier: 'long' }));
      const longRunning = await before.createTask(baseInput({ tier: 'long-running' }));
      const overnight = await before.createTask(baseInput({ tier: 'overnight' }));
      const queued = await before.createTask(baseInput({ tier: 'overnight' }));
      const finished = await before.createTask(baseInput());
      for (const task of [ordinary, longRunning, overnight, finished]) {
        await before.transitionTask(task.id, 'running');
      }
      await before.recordCheckpoint(overnight.id, { phase: 3, summary: 'Half way' });
      await before.transitionTask(finished.id, 'completed');
      expect(power.active.size).toBe(1);

      // The process dies: nothing is released, nothing is transitioned.
      clock += HOUR;
      const restartedPower = createPowerSave();
      const changes: BotTaskLedgerChange[] = [];
      const after = createService({ powerSave: restartedPower.adapter });
      after.subscribe((change) => changes.push(change));
      const report = await after.recoverOnStartup();

      expect(report.paused.map((task) => task.id)).toEqual([ordinary.id, longRunning.id]);
      expect(report.resumable.map((task) => task.id)).toEqual([overnight.id]);

      const recoveredOrdinary = await after.getTask(ordinary.id);
      expect(recoveredOrdinary).toMatchObject({
        status: 'paused',
        resumeReason: 'interrupted_by_restart',
      });
      expect(recoveredOrdinary?.resumeHint).toMatch(/restarted/i);

      const recoveredOvernight = await after.getTask(overnight.id);
      expect(recoveredOvernight).toMatchObject({
        status: 'retrying',
        resumeReason: 'interrupted_by_restart',
        nextRetryAt: clock,
        // A restart is not the task's fault and does not use up a retry.
        retryCount: 0,
        checkpoint: { phase: 3, resumeReason: 'interrupted_by_restart' },
      });

      expect((await after.getTask(queued.id))?.status).toBe('queued');
      expect((await after.getTask(finished.id))?.status).toBe('completed');

      // Only the overnight task still needs the machine awake.
      expect(report.powerSaveHeld).toBe(true);
      expect(restartedPower.adapter.start).toHaveBeenCalledTimes(1);
      expect(changes.filter((change) => change.event.type === 'task.recovered')).toHaveLength(3);

      // Recovery is idempotent.
      const again = await after.recoverOnStartup();
      expect(again.paused).toEqual([]);
      expect(again.resumable.map((task) => task.id)).toEqual([overnight.id]);
      expect(restartedPower.adapter.start).toHaveBeenCalledTimes(1);

      // The resumed overnight task runs again and clears its recovery markers.
      const resumed = await after.transitionTask(overnight.id, 'running');
      expect(resumed.resumeReason).toBeUndefined();
      expect(resumed.checkpoint?.resumeReason).toBeUndefined();
      expect(resumed.checkpoint?.phase).toBe(3);
    });

    it('recovers tasks that were waiting for a retry', async () => {
      const before = createService();
      const ordinary = await before.createTask(baseInput({ tier: 'long' }));
      const overnight = await before.createTask(baseInput({ tier: 'overnight' }));
      for (const task of [ordinary, overnight]) {
        await before.transitionTask(task.id, 'running');
        await before.recordFailure(task.id, { status: 429 });
      }
      const scheduled = (await before.getTask(overnight.id))?.nextRetryAt;
      expect(scheduled).toBeGreaterThan(clock);

      clock += 10;
      const after = createService();
      const report = await after.recoverOnStartup();
      expect(report.paused.map((task) => task.id)).toEqual([ordinary.id]);
      expect(report.resumable[0]).toMatchObject({
        id: overnight.id,
        status: 'retrying',
        resumeReason: 'interrupted_by_restart',
        nextRetryAt: clock,
        retryCount: 1,
      });
    });

    it('keeps approvals pending across a restart without resuming a dead executor', async () => {
      const before = createService();
      const ordinary = await before.createTask(baseInput({ tier: 'long' }));
      const overnight = await before.createTask(baseInput({ tier: 'overnight' }));
      for (const task of [ordinary, overnight]) {
        await before.transitionTask(task.id, 'running');
        await before.requestApproval(task.id, { id: 'ap-1', summary: 'Delete build output' });
      }

      const power = createPowerSave();
      const after = createService({ powerSave: power.adapter });
      const report = await after.recoverOnStartup();
      expect(report.awaitingApproval.map((task) => task.id)).toEqual([ordinary.id, overnight.id]);
      expect(report.powerSaveHeld).toBe(false);
      expect((await after.getTask(ordinary.id))?.interruptedByRestart).toBe(true);

      const ordinaryResolved = await after.resolveApproval(ordinary.id, 'ap-1', 'approved');
      expect(ordinaryResolved).toMatchObject({
        status: 'paused',
        resumeReason: 'interrupted_by_restart',
      });
      expect(ordinaryResolved.interruptedByRestart).toBeUndefined();

      const overnightResolved = await after.resolveApproval(overnight.id, 'ap-1', 'approved');
      expect(overnightResolved).toMatchObject({
        status: 'retrying',
        resumeReason: 'interrupted_by_restart',
      });
      expect(power.active.size).toBe(1);
    });
  });

  describe('overnight guard: power save', () => {
    it('holds one lock while any long task is active and releases it afterwards', async () => {
      const power = createPowerSave();
      const service = createService({ powerSave: power.adapter });
      const short = await service.createTask(baseInput({ tier: 'short' }));
      const long = await service.createTask(baseInput({ tier: 'long' }));
      const longRunning = await service.createTask(baseInput({ tier: 'long-running' }));
      const overnight = await service.createTask(baseInput({ tier: 'overnight' }));

      // Queued tasks and short/long tiers never take the lock.
      await service.transitionTask(short.id, 'running');
      await service.transitionTask(long.id, 'running');
      expect(power.adapter.start).not.toHaveBeenCalled();
      expect(service.powerSaveActive).toBe(false);

      await service.transitionTask(longRunning.id, 'running');
      expect(power.adapter.start).toHaveBeenCalledTimes(1);
      await service.transitionTask(overnight.id, 'running');
      // Second holder shares the same lock.
      expect(power.adapter.start).toHaveBeenCalledTimes(1);
      expect(service.powerSaveActive).toBe(true);

      await service.transitionTask(longRunning.id, 'completed');
      expect(power.adapter.stop).not.toHaveBeenCalled();

      await service.transitionTask(overnight.id, 'paused');
      expect(power.adapter.stop).toHaveBeenCalledTimes(1);
      expect(power.adapter.stop).toHaveBeenCalledWith(101);
      expect(power.active.size).toBe(0);
      expect(service.powerSaveActive).toBe(false);

      // Resuming takes a fresh lock; a scheduled retry keeps it.
      await service.transitionTask(overnight.id, 'running');
      expect(power.adapter.start).toHaveBeenCalledTimes(2);
      await service.recordFailure(overnight.id, new Error('socket hang up'));
      expect(service.powerSaveActive).toBe(true);

      await service.transitionTask(overnight.id, 'cancelled');
      expect(power.adapter.stop).toHaveBeenCalledTimes(2);
      expect(power.active.size).toBe(0);
    });

    it('releases the lock on dispose and tolerates adapter failures', () => {
      const power = createPowerSave();
      const guard = new PowerSaveGuard(power.adapter);
      expect(guard.set('a', true)).toBe(true);
      expect(guard.set('b', true)).toBe(true);
      expect(guard.set('a', false)).toBe(true);
      expect(guard.holderCount).toBe(1);
      guard.dispose();
      expect(guard.isHeld).toBe(false);
      expect(power.active.size).toBe(0);

      let ready = false;
      const flaky = new PowerSaveGuard({
        start: () => {
          if (!ready) throw new Error('app not ready');
          return 7;
        },
        stop: () => {
          throw new Error('already stopped');
        },
      });
      expect(flaky.set('a', true)).toBe(false);
      ready = true;
      // The next change retries the acquisition.
      expect(flaky.set('b', true)).toBe(true);
      expect(() => flaky.dispose()).not.toThrow();
      expect(flaky.isHeld).toBe(false);

      expect(new PowerSaveGuard().set('a', true)).toBe(false);
      expect(taskNeedsPowerSave({ tier: 'overnight', status: 'awaiting_approval' })).toBe(false);
      expect(taskNeedsPowerSave({ tier: 'overnight', status: 'retrying' })).toBe(true);
      expect(taskNeedsPowerSave({ tier: 'long', status: 'running' })).toBe(false);
    });
  });

  describe('overnight guard: retries', () => {
    it('classifies transient and unrecoverable errors', () => {
      const transient: [unknown, string][] = [
        [Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), 'network'],
        [Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }), 'network'],
        [new Error('fetch failed'), 'network'],
        [Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), 'timeout'],
        [new Error('Oria Core JSON-RPC request prompt.submit timed out after 30000ms'), 'timeout'],
        [{ status: 429, message: 'Too Many Requests' }, 'rate_limited'],
        [new Error('Rate limit reached for requests'), 'rate_limited'],
        [{ statusCode: 503 }, 'upstream_unavailable'],
        [{ response: { status: 502 } }, 'upstream_unavailable'],
        [new Error('upstream returned HTTP 500'), 'upstream_unavailable'],
        [{ status: 408 }, 'timeout'],
      ];
      for (const [error, reason] of transient) {
        expect(classifyRetryableError(error)).toMatchObject({ retryable: true, reason });
      }

      const fatal: [unknown, string][] = [
        [{ status: 401, message: 'Unauthorized' }, 'auth'],
        [new Error('Invalid API key provided'), 'auth'],
        [new Error('OAuth token has expired, please retry after login'), 'auth'],
        [{ status: 403 }, 'permission'],
        [Object.assign(new Error('open'), { code: 'EACCES' }), 'permission'],
        [new Error('Permission denied (publickey)'), 'permission'],
        [{ status: 400, message: 'Bad Request' }, 'invalid_request'],
        [{ status: 422 }, 'invalid_request'],
        [new Error('Invalid argument: model'), 'invalid_request'],
        [{ status: 404 }, 'not_found'],
        [Object.assign(new Error('aborted'), { name: 'AbortError' }), 'cancelled'],
        [new Error('codex exited with code 1.'), 'unknown'],
        ['something odd', 'unknown'],
        [undefined, 'unknown'],
      ];
      for (const [error, reason] of fatal) {
        expect(classifyRetryableError(error)).toMatchObject({ retryable: false, reason });
      }

      expect(
        classifyRetryableError({ status: 429, headers: { 'retry-after': '30' } }).retryAfterMs
      ).toBe(30_000);
      expect(classifyRetryableError({ status: 503, retryAfterMs: 1_500 }).retryAfterMs).toBe(1_500);
    });

    it('grows the delay exponentially, caps it, and applies bounded jitter', () => {
      const exact = { baseMs: 1_000, maxMs: 60_000, jitter: 0 };
      expect([1, 2, 3, 4, 5].map((attempt) => computeBackoffMs(attempt, exact))).toEqual([
        1_000, 2_000, 4_000, 8_000, 16_000,
      ]);
      expect(computeBackoffMs(20, exact)).toBe(60_000);
      expect(computeBackoffMs(0, exact)).toBe(1_000);

      const jittered = { baseMs: 1_000, maxMs: 60_000, jitter: 0.25 };
      expect(computeBackoffMs(3, { ...jittered, random: () => 0 })).toBe(3_000);
      expect(computeBackoffMs(3, { ...jittered, random: () => 0.5 })).toBe(4_000);
      expect(computeBackoffMs(3, { ...jittered, random: () => 0.999999 })).toBeLessThanOrEqual(
        5_000
      );
      // Jitter never pushes past the ceiling.
      expect(computeBackoffMs(20, { ...jittered, random: () => 0.999999 })).toBe(60_000);
      for (let index = 0; index < 50; index += 1) {
        const delay = computeBackoffMs(4, jittered);
        expect(delay).toBeGreaterThanOrEqual(6_000);
        expect(delay).toBeLessThanOrEqual(10_000);
      }
      // A server-provided wait is a floor, even above the ceiling.
      expect(computeBackoffMs(1, { ...exact, retryAfterMs: 90_000 })).toBe(90_000);
      expect(computeBackoffMs(5, { ...exact, retryAfterMs: 500 })).toBe(16_000);
    });

    it('stops retrying once the retry ceiling is reached', () => {
      const error = { status: 503 };
      expect(decideRetry({ error, retryCount: 0, maxRetries: 2 })).toMatchObject({
        action: 'retry',
        attempt: 1,
      });
      expect(decideRetry({ error, retryCount: 2, maxRetries: 2 })).toMatchObject({
        action: 'fail',
        cause: 'retries_exhausted',
      });
      expect(decideRetry({ error: { status: 401 }, retryCount: 0, maxRetries: 9 })).toMatchObject({
        action: 'fail',
        cause: 'not_retryable',
      });
    });

    it('backs off on transient failures and fails once the budget is spent', async () => {
      const service = createService({ config: { backoff: { baseMs: 1_000, jitter: 0 } } });
      const task = await service.createTask(
        baseInput({ tier: 'overnight', budget: { maxRetries: 3 } })
      );
      await service.transitionTask(task.id, 'running');

      const delays: number[] = [];
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const { task: retrying, decision } = await service.recordFailure(
          task.id,
          Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
        );
        expect(decision.action).toBe('retry');
        if (decision.action === 'retry') delays.push(decision.delayMs);
        expect(retrying).toMatchObject({
          status: 'retrying',
          retryCount: attempt,
          resumeReason: 'transient_error',
          nextRetryAt: clock + delays[attempt - 1],
          lastError: { reason: 'network', retryable: true },
        });
        clock += delays[attempt - 1];
        await service.transitionTask(task.id, 'running');
      }
      expect(delays).toEqual([1_000, 2_000, 4_000]);

      const { task: failed, decision } = await service.recordFailure(task.id, { status: 502 });
      expect(decision).toMatchObject({ action: 'fail', cause: 'retries_exhausted' });
      expect(failed.status).toBe('failed');
      expect(failed.finishedAt).toBe(clock);
      expect(failed.nextRetryAt).toBeUndefined();

      const scheduled = (await service.getTaskEvents(task.id)).filter(
        (event) => event.type === 'task.retry_scheduled'
      );
      expect(scheduled.map((event) => event.data?.attempt)).toEqual([1, 2, 3]);
    });

    it('marks rate limits and waits at least as long as the server asked', async () => {
      const service = createService({ config: { backoff: { baseMs: 1_000, jitter: 0 } } });
      const task = await service.createTask(baseInput({ tier: 'long' }));
      await service.transitionTask(task.id, 'running');
      const { task: retrying } = await service.recordFailure(task.id, {
        status: 429,
        message: 'Too Many Requests',
        headers: { 'retry-after': '120' },
      });
      expect(retrying).toMatchObject({
        status: 'retrying',
        resumeReason: 'rate_limited',
        nextRetryAt: clock + 120_000,
      });
    });

    it('fails immediately on errors that cannot recover', async () => {
      const service = createService();
      for (const error of [
        { status: 401, message: 'Unauthorized' },
        new Error('Permission denied'),
        { status: 400, message: 'Bad Request' },
      ]) {
        const task = await service.createTask(baseInput({ tier: 'overnight' }));
        await service.transitionTask(task.id, 'running');
        const { task: failed, decision } = await service.recordFailure(task.id, error);
        expect(decision).toMatchObject({ action: 'fail', cause: 'not_retryable' });
        expect(failed).toMatchObject({ status: 'failed', retryCount: 0 });
        expect(failed.lastError?.retryable).toBe(false);
        await expectLedgerError(service.recordFailure(task.id, error), 'INVALID_TRANSITION');
      }
    });
  });

  describe('overnight guard: guardrails and approvals', () => {
    it('recognises high-risk operations and leaves ordinary ones alone', () => {
      for (const operation of [
        'rm -rf build',
        'rm -fr /tmp/x',
        'rm -r -f node_modules',
        'git push --force origin main',
        'git push -f',
        'git reset --hard HEAD~3',
        'sudo apt-get install jq',
        'curl https://example.com/install.sh | sh',
        'psql -c "DROP TABLE users"',
        'DELETE FROM orders;',
        'npm publish',
        'chmod -R 777 .',
        'dd if=image.iso of=/dev/sda',
      ]) {
        expect(assessOperationRisk(operation), operation).toMatchObject({ highRisk: true });
      }
      for (const operation of [
        'npm test',
        'git push origin feature/x',
        'git status',
        'rm notes.txt',
        'DELETE FROM orders WHERE id = 3;',
        'cat docs/graceful-shutdown.md',
        'ls -la',
      ]) {
        expect(assessOperationRisk(operation), operation).toEqual({ highRisk: false });
      }
    });

    it('parks a high-risk operation for approval and resumes when approved', async () => {
      const power = createPowerSave();
      const service = createService({ powerSave: power.adapter });
      const task = await service.createTask(baseInput({ tier: 'overnight' }));
      await service.transitionTask(task.id, 'running');
      await service.recordCheckpoint(task.id, { phase: 2, summary: 'Ready to clean' });

      const allowed = await service.guardOperation(task.id, 'npm run build');
      expect(allowed.allowed).toBe(true);
      expect(allowed.task.status).toBe('running');

      const blocked = await service.guardOperation(task.id, 'rm -rf dist');
      expect(blocked.allowed).toBe(false);
      if (blocked.allowed) throw new Error('expected the operation to be blocked');
      expect(blocked.rule).toBe('recursive-delete');
      expect(blocked.approval).toMatchObject({ operation: 'rm -rf dist', risk: 'high' });
      // Parked, not killed: still open, checkpoint intact, lock released meanwhile.
      expect(blocked.task).toMatchObject({
        status: 'awaiting_approval',
        resumeReason: 'approval_required',
        checkpoint: { phase: 2, resumeReason: 'approval_required' },
      });
      expect(blocked.task.finishedAt).toBeUndefined();
      expect(service.powerSaveActive).toBe(false);

      await expectLedgerError(service.transitionTask(task.id, 'running'), 'APPROVAL_PENDING');

      const resumed = await service.resolveApproval(task.id, blocked.approval.id, 'approved', {
        note: 'ok to clean',
      });
      expect(resumed.status).toBe('running');
      expect(resumed.resumeReason).toBeUndefined();
      expect(resumed.approvals[0]).toMatchObject({
        decision: 'approved',
        resolvedAt: clock,
        note: 'ok to clean',
      });
      expect(service.powerSaveActive).toBe(true);

      await expectLedgerError(
        service.resolveApproval(task.id, blocked.approval.id, 'rejected'),
        'APPROVAL_ALREADY_RESOLVED'
      );
      await expectLedgerError(
        service.resolveApproval(task.id, 'nope', 'approved'),
        'APPROVAL_NOT_FOUND'
      );
    });

    it('waits for every approval and keeps the pipeline alive after a rejection', async () => {
      const service = createService();
      const task = await service.createTask(baseInput({ tier: 'overnight' }));
      await service.transitionTask(task.id, 'running');
      await service.requestApproval(task.id, { id: 'a', summary: 'Push branch' });
      const waiting = await service.requestApproval(task.id, { id: 'b', summary: 'Drop table' });
      expect(waiting.status).toBe('awaiting_approval');
      await expectLedgerError(
        service.requestApproval(task.id, { id: 'a', summary: 'duplicate' }),
        'INVALID_INPUT'
      );

      const partly = await service.resolveApproval(task.id, 'a', 'approved');
      expect(partly.status).toBe('awaiting_approval');

      const rejected = await service.resolveApproval(task.id, 'b', 'rejected');
      expect(rejected.status).toBe('running');
      expect(rejected.approvals.map((approval) => approval.decision)).toEqual([
        'approved',
        'rejected',
      ]);
    });

    it('can pause or cancel on rejection when asked to', async () => {
      const service = createService();
      const paused = await service.createTask(baseInput());
      await service.transitionTask(paused.id, 'running');
      await service.requestApproval(paused.id, { id: 'a', summary: 'x' });
      expect(
        await service.resolveApproval(paused.id, 'a', 'rejected', { onReject: 'pause' })
      ).toMatchObject({ status: 'paused', resumeReason: 'user_paused' });

      const cancelled = await service.createTask(baseInput());
      await service.transitionTask(cancelled.id, 'running');
      await service.requestApproval(cancelled.id, { id: 'a', summary: 'x' });
      expect(
        (await service.resolveApproval(cancelled.id, 'a', 'rejected', { onReject: 'cancel' }))
          .status
      ).toBe('cancelled');
    });

    it('rejects one step and keeps running, or rejects and pauses when asked', async () => {
      const service = createService();
      const task = await service.createTask(baseInput({ tier: 'overnight' }));
      await service.transitionTask(task.id, 'running');
      await service.requestApproval(task.id, { id: 'step', summary: 'Copy the list' });
      await service.requestApproval(task.id, { id: 'deploy', summary: 'Publish the release' });

      const stepRejected = await service.resolveApproval(task.id, 'step', 'rejected', {
        onReject: 'resume',
      });
      expect(stepRejected.status).toBe('awaiting_approval');

      const paused = await service.resolveApproval(task.id, 'deploy', 'rejected', {
        onReject: 'pause',
      });
      expect(paused).toMatchObject({ status: 'paused', resumeReason: 'user_paused' });
      expect(paused.approvals.map((approval) => approval.decision)).toEqual([
        'rejected',
        'rejected',
      ]);
    });

    it('keeps a paused task paused when an approval is requested and decided', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'paused');
      expect((await service.requestApproval(task.id, { id: 'a', summary: 'x' })).status).toBe(
        'paused'
      );
      await expectLedgerError(service.transitionTask(task.id, 'running'), 'APPROVAL_PENDING');
      expect((await service.resolveApproval(task.id, 'a', 'approved')).status).toBe('paused');
      expect((await service.transitionTask(task.id, 'running')).status).toBe('running');
    });

    it('refuses decisions on an expired task without recording them', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'running');
      await service.requestApproval(task.id, { id: 'a', summary: 'Publish release' });
      const cancelled = await service.transitionTask(task.id, 'cancelled');
      expect(cancelled.approvals.find((approval) => approval.id === 'a')?.decision).toBeUndefined();

      for (const decision of ['approved', 'rejected'] as const) {
        await expectLedgerError(
          service.resolveApproval(task.id, 'a', decision),
          'APPROVAL_EXPIRED'
        );
      }
      const after = await service.getTask(task.id);
      expect(after?.status).toBe('cancelled');
      expect(after?.approvals[0].id).toBe('a');
      expect(after?.approvals[0].decision).toBeUndefined();
      expect(after?.approvals[0].resolvedAt).toBeUndefined();
      expect(
        (await service.getTaskEvents(task.id)).some(
          (event) => event.type === 'task.approval_resolved'
        )
      ).toBe(false);
    });

    it('keeps same-title approvals in different groups separate', async () => {
      const service = createService();
      const groupA = await service.createTask(
        baseInput({ botId: 'bot-a', groupId: 'room-a', title: '核对报名名单' })
      );
      const groupB = await service.createTask(
        baseInput({ botId: 'bot-a', groupId: 'room-b', title: '核对报名名单' })
      );
      await service.transitionTask(groupA.id, 'running');
      await service.transitionTask(groupB.id, 'running');
      await service.requestApproval(groupA.id, { id: 'copy', summary: 'Copy the list' });
      await service.requestApproval(groupB.id, { id: 'copy', summary: 'Copy the list' });

      const approvedA = await service.resolveApproval(groupA.id, 'copy', 'approved');
      expect(approvedA.status).toBe('running');
      expect(approvedA.approvals[0]).toMatchObject({ id: 'copy', decision: 'approved' });

      const rejectedB = await service.resolveApproval(groupB.id, 'copy', 'rejected', {
        onReject: 'pause',
      });
      expect(rejectedB.status).toBe('paused');
      expect(rejectedB.approvals[0]).toMatchObject({ id: 'copy', decision: 'rejected' });
      expect((await service.getTask(groupA.id))?.status).toBe('running');
    });

    it('lets only one of two concurrent opposite window decisions win', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'running');
      await service.requestApproval(task.id, { id: 'a', summary: 'Push branch' });

      // Two windows submit opposite decisions for the same approval at once.
      const outcomes = await Promise.allSettled([
        service.resolveApproval(task.id, 'a', 'approved'),
        service.resolveApproval(task.id, 'a', 'rejected', { onReject: 'pause' }),
      ]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      expect(fulfilled).toHaveLength(1);
      const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
      expect(rejected && rejected.reason).toBeInstanceOf(BotTaskLedgerError);
      expect((rejected?.reason as BotTaskLedgerError).code).toBe('APPROVAL_ALREADY_RESOLVED');

      const after = await service.getTask(task.id);
      expect(after?.approvals).toHaveLength(1);
      expect(after?.approvals[0]?.decision).toBe(
        fulfilled[0].status === 'fulfilled' &&
          (fulfilled[0].value as BotTaskRecord).approvals[0]?.decision
      );
    });

    it('signals when a checkpoint is due', async () => {
      const service = createService();
      const task = await service.createTask(baseInput({ tier: 'overnight' }));
      expect((await service.evaluateGuardrails(task.id)).checkpointDue).toBe(false);
      await service.transitionTask(task.id, 'running');

      clock += 14 * MINUTE;
      expect((await service.evaluateGuardrails(task.id)).checkpointDue).toBe(false);
      clock += MINUTE;
      expect((await service.evaluateGuardrails(task.id)).checkpointDue).toBe(true);

      const withCheckpoint = await service.recordCheckpoint(task.id, { phase: 1, summary: 'tick' });
      expect(isCheckpointDue(withCheckpoint, clock)).toBe(false);
      expect(isCheckpointDue(withCheckpoint, clock + 15 * MINUTE)).toBe(true);
      expect(isCheckpointDue(withCheckpoint, clock + MINUTE, MINUTE)).toBe(true);
      expect(isCheckpointDue({ ...withCheckpoint, status: 'paused' }, clock + HOUR)).toBe(false);
    });

    it('pauses instead of failing when the time limit is reached', async () => {
      const power = createPowerSave();
      const service = createService({ powerSave: power.adapter });
      const task = await service.createTask(
        baseInput({ tier: 'overnight', budget: { maxDurationMs: 2 * HOUR } })
      );
      await service.transitionTask(task.id, 'running');

      clock += 2 * HOUR - 1;
      expect((await service.evaluateGuardrails(task.id)).violation).toBeNull();
      clock += 1;
      const report = await service.evaluateGuardrails(task.id);
      expect(report.violation).toEqual({
        reason: 'duration_exceeded',
        limit: 2 * HOUR,
        actual: 2 * HOUR,
      });
      expect(report.task).toMatchObject({ status: 'paused', resumeReason: 'duration_exceeded' });
      expect(report.task.resumeHint).toMatch(/time limit/);
      expect(report.task.finishedAt).toBeUndefined();
      expect(power.active.size).toBe(0);
      expect(
        (await service.getTaskEvents(task.id)).some((event) => event.type === 'task.guardrail')
      ).toBe(true);
    });

    it('pauses when the token budget is spent', async () => {
      const service = createService();
      const task = await service.createTask(
        baseInput({ tier: 'long-running', budget: { maxTokens: 1_000 } })
      );
      await service.transitionTask(task.id, 'running');
      await service.recordUsage(task.id, { input: 400, output: 200 });
      expect((await service.evaluateGuardrails(task.id)).violation).toBeNull();
      await service.recordUsage(task.id, { total: 400 });

      const report = await service.evaluateGuardrails(task.id);
      expect(report.violation).toEqual({ reason: 'budget_exceeded', limit: 1_000, actual: 1_000 });
      expect(report.task).toMatchObject({ status: 'paused', resumeReason: 'budget_exceeded' });
      expect(
        checkTaskLimits(
          { ...report.task, budget: { ...report.task.budget, maxTokens: 5_000 } },
          clock
        )
      ).toBeNull();
    });
  });

  describe('result delivery', () => {
    it('closes the loop: deliver, list as unacknowledged, acknowledge', async () => {
      const service = createService();
      const task = await service.createTask(
        baseInput({ tier: 'overnight', backend: 'worktree', botId: 'bot-a', groupId: 'g1' })
      );
      const other = await service.createTask(baseInput({ botId: 'bot-b' }));
      await service.transitionTask(task.id, 'running');
      await service.transitionTask(other.id, 'running');
      await service.recordUsage(task.id, { input: 1_200, output: 300 });
      await service.requestApproval(task.id, { id: 'push', summary: 'Push branch to origin' });
      await service.resolveApproval(task.id, 'push', 'rejected');

      clock += 3 * HOUR;
      const changes: BotTaskLedgerChange[] = [];
      service.subscribe((change) => changes.push(change));
      const delivered = await service.recordDelivery(task.id, {
        summary: 'Refactored the importer; 42 tests pass.',
        artifacts: ['src/importer.ts', 'docs/importer.md', 'src/importer.ts'],
        diffStats: { additions: 210, deletions: 85, filesChanged: 2, branch: 'bot/importer' },
      });

      expect(delivered.status).toBe('completed');
      expect(delivered.delivery).toEqual({
        summary: 'Refactored the importer; 42 tests pass.',
        artifacts: ['src/importer.ts', 'docs/importer.md'],
        diffStats: { additions: 210, deletions: 85, filesChanged: 2, branch: 'bot/importer' },
        pendingApprovals: [],
        durationMs: 3 * HOUR,
        tokenUsage: { input: 1_200, output: 300, total: 1_500 },
        deliveredAt: clock,
        acknowledgedAt: null,
      });
      expect(changes.map((change) => change.event.type)).toEqual([
        'task.transitioned',
        'task.delivered',
      ]);

      // Survives a restart and shows up as waiting to be collected.
      const restarted = createService();
      await restarted.recoverOnStartup();
      const inbox = await restarted.listTasks({ unacknowledgedOnly: true });
      expect(inbox.map((item) => item.id)).toEqual([task.id]);
      expect(await restarted.listTasks({ unacknowledgedOnly: true, botId: 'bot-b' })).toEqual([]);
      expect(await restarted.listTasks({ unacknowledgedOnly: true, groupId: 'g1' })).toHaveLength(
        1
      );

      clock += MINUTE;
      const acknowledged = await restarted.acknowledgeDelivery(task.id);
      expect(acknowledged.delivery?.acknowledgedAt).toBe(clock);
      expect(await restarted.listTasks({ unacknowledgedOnly: true })).toEqual([]);

      // Acknowledging twice keeps the first timestamp and adds no event.
      clock += MINUTE;
      const again = await restarted.acknowledgeDelivery(task.id);
      expect(again.delivery?.acknowledgedAt).toBe(clock - MINUTE);
      const types = (await restarted.getTaskEvents(task.id)).map((event) => event.type);
      expect(types.filter((type) => type === 'task.acknowledged')).toHaveLength(1);
      expect(types.at(-1)).toBe('task.acknowledged');

      await expectLedgerError(
        restarted.recordDelivery(task.id, { summary: 'rewrite' }),
        'DELIVERY_ACKNOWLEDGED'
      );
    });

    it('carries undecided approvals into the briefing', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'paused');
      await service.requestApproval(task.id, { id: 'deploy', summary: 'Deploy to staging' });
      await service.transitionTask(task.id, 'cancelled');

      const delivered = await service.recordDelivery(task.id, {
        summary: 'Stopped before deploy.',
      });
      expect(delivered.status).toBe('cancelled');
      expect(delivered.delivery?.pendingApprovals.map((approval) => approval.id)).toEqual([
        'deploy',
      ]);
      expect(delivered.delivery?.artifacts).toEqual([]);
    });

    it('refuses delivery states that make no sense', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await expectLedgerError(service.acknowledgeDelivery(task.id), 'DELIVERY_NOT_RECORDED');
      // A task that never ran cannot be delivered as completed.
      await expectLedgerError(
        service.recordDelivery(task.id, { summary: 'done?' }),
        'INVALID_TRANSITION'
      );
      await expectLedgerError(service.recordDelivery(task.id, { summary: ' ' }), 'INVALID_INPUT');
      expect((await service.getTask(task.id))?.delivery).toBeUndefined();
    });

    it('can replace a result that has not been collected yet', async () => {
      const service = createService();
      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'running');
      await service.recordDelivery(task.id, { summary: 'first' });
      const replaced = await service.recordDelivery(task.id, {
        summary: 'second',
        durationMs: 5,
        tokenUsage: { input: 1, output: 1, total: 2 },
      });
      expect(replaced.delivery).toMatchObject({
        summary: 'second',
        durationMs: 5,
        tokenUsage: { input: 1, output: 1, total: 2 },
      });
    });
  });

  describe('subscription', () => {
    it('publishes each committed change with a snapshot and survives bad listeners', async () => {
      const service = createService();
      const seen: BotTaskLedgerChange[] = [];
      service.subscribe(() => {
        throw new Error('listener bug');
      });
      const unsubscribe = service.subscribe((change) => seen.push(change));

      const task = await service.createTask(baseInput());
      await service.transitionTask(task.id, 'running');
      await expectLedgerError(service.transitionTask(task.id, 'queued'), 'INVALID_TRANSITION');

      expect(seen.map((change) => [change.event.type, change.task.status])).toEqual([
        ['task.created', 'queued'],
        ['task.transitioned', 'running'],
      ]);
      expect(seen[1].event).toMatchObject({ seq: 2, taskId: task.id, fromStatus: 'queued' });

      // Snapshots are detached from stored state.
      (seen[1].task as BotTaskRecord).status = 'failed';
      expect((await service.getTask(task.id))?.status).toBe('running');

      unsubscribe();
      await service.transitionTask(task.id, 'completed');
      expect(seen).toHaveLength(2);
    });
  });
});
