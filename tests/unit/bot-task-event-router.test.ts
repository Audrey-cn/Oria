import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotTaskLedgerService } from '../../electron/modules/bot-task-ledger/service';
import type {
  BotTaskLedgerChange,
  BotTaskLedgerListener,
  BotTaskRecord,
  CreateBotTaskInput,
} from '../../electron/modules/bot-task-ledger/types';
import {
  BotTaskEventRouter,
  type BotTaskEventRule,
  type BotTaskFileWatchListener,
  type BotTaskFileWatcherFactory,
} from '../../electron/modules/bot-task-runner/event-router';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';

const taskInput = (overrides: Partial<CreateBotTaskInput> = {}): CreateBotTaskInput => ({
  botId: 'downstream-bot',
  backend: 'oriaCore',
  prompt: 'Review the changed project files',
  ...overrides,
});

function delivered(
  metadata?: Record<string, unknown>,
  overrides: Partial<BotTaskRecord> = {}
): BotTaskLedgerChange {
  const task: BotTaskRecord = {
    id: 'source-task',
    botId: 'source-bot',
    backend: 'oriaCore',
    prompt: 'Prepare the release',
    title: 'Prepare the release',
    tier: 'short',
    status: 'completed',
    budget: { maxDurationMs: 60_000, maxRetries: 0, checkpointIntervalMs: 1_000 },
    createdAt: 0,
    updatedAt: 10,
    startedAt: 1,
    finishedAt: 10,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 3,
    metadata,
    ...overrides,
  };
  return {
    task,
    event: { type: 'task.delivered', taskId: task.id, at: 10, seq: 3, status: 'completed' },
  };
}

function harness(options: ConstructorParameters<typeof BotTaskEventRouter>[2] = {}) {
  const submissions: CreateBotTaskInput[] = [];
  const listeners = new Set<BotTaskLedgerListener>();
  const subscribed: BotTaskLedgerListener[] = [];
  const watchers: Array<{
    workspaceDir: string;
    listener: BotTaskFileWatchListener;
    close: ReturnType<typeof vi.fn>;
    errorListeners: Array<(error: Error) => void>;
  }> = [];
  const watcherFactory = vi.fn<BotTaskFileWatcherFactory>((workspaceDir, _options, listener) => {
    const watcher = {
      workspaceDir,
      listener,
      close: vi.fn(),
      errorListeners: [] as Array<(error: Error) => void>,
    };
    watchers.push(watcher);
    return {
      close: watcher.close,
      on: (_event, listener) => {
        watcher.errorListeners.push(listener);
      },
    };
  });
  const runner = {
    submitAndRun: vi.fn(async (input: CreateBotTaskInput) => {
      submissions.push(input);
    }),
  };
  const ledger = {
    subscribe: vi.fn((listener: BotTaskLedgerListener) => {
      listeners.add(listener);
      subscribed.push(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };
  const onError = vi.fn();
  const router = new BotTaskEventRouter(runner, ledger, { watcherFactory, onError, ...options });
  return {
    router,
    runner,
    ledger,
    submissions,
    watchers,
    watcherFactory,
    listeners,
    subscribed,
    onError,
    emit(change: BotTaskLedgerChange) {
      for (const listener of [...listeners]) listener(change);
    },
  };
}

const fileRule = (
  overrides: Partial<Extract<BotTaskEventRule, { type: 'file_change' }>> = {}
): BotTaskEventRule => ({
  id: 'source-files',
  type: 'file_change',
  triggerKey: 'project:source-change',
  workspaceDir: '/workspace/project',
  task: taskInput(),
  ...overrides,
});

const intervalRule = (
  overrides: Partial<Extract<BotTaskEventRule, { type: 'cron_interval' }>> = {}
): BotTaskEventRule => ({
  id: 'periodic-check',
  type: 'cron_interval',
  triggerKey: 'project:periodic',
  intervalMs: 1_000,
  task: taskInput(),
  ...overrides,
});

describe('bot task event router', () => {
  const routers: BotTaskEventRouter[] = [];
  const createHarness = (options: ConstructorParameters<typeof BotTaskEventRouter>[2] = {}) => {
    const state = harness(options);
    routers.push(state.router);
    return state;
  };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    for (const router of routers.splice(0)) router.stop();
    vi.useRealTimers();
  });

  it('debounces a file storm for 1500ms and submits one ticket with normalized matching paths', async () => {
    const state = createHarness();
    const matched: string[] = [];
    state.router.registerRule(
      fileRule({
        match: (path) => {
          matched.push(path);
          return path.endsWith('.ts');
        },
        task: taskInput({
          metadata: {
            tier: 'overnight',
            triggerType: 'stale',
            parentTaskId: 'stale',
            chainDepth: 99,
          },
        }),
      })
    );
    state.router.start();
    const watcher = state.watchers[0];
    watcher.listener('change', './src\\main.ts');
    await vi.advanceTimersByTimeAsync(1_000);
    watcher.listener('rename', Buffer.from('src/other.ts'));
    watcher.listener('change', '/workspace/project/src/main.ts');
    watcher.listener('change', 'README.md');
    await vi.advanceTimersByTimeAsync(1_499);
    expect(state.submissions).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(state.submissions).toEqual([
      {
        botId: 'downstream-bot',
        backend: 'oriaCore',
        prompt: 'Review the changed project files',
        metadata: {
          tier: 'overnight',
          triggerType: 'file_change',
          triggerKey: 'project:source-change',
          changedFiles: ['src/main.ts', 'src/other.ts'],
        },
      },
    ]);
    expect(matched).toEqual(['src/main.ts', 'src/other.ts', 'src/main.ts', 'README.md']);
    expect(state.watcherFactory).toHaveBeenCalledWith(
      '/workspace/project',
      { recursive: true },
      expect.any(Function)
    );
  });

  it('ignores generated directory components and paths outside the watched workspace before matching', async () => {
    const state = createHarness();
    const matched: string[] = [];
    state.router.registerRule(
      fileRule({
        debounceMs: 10,
        match: (path) => {
          matched.push(path);
          return true;
        },
      })
    );
    state.router.start();
    for (const path of [
      '.git/index',
      'src/.git/config',
      'node_modules/pkg/index.ts',
      'nested/node_modules/pkg.ts',
      'out/main.js',
      'src/out/main.js',
      'dist/main.js',
      'nested\\dist\\main.js',
      '../external.ts',
      '/workspace/other/file.ts',
      'C:\\other\\file.ts',
      '',
      null,
    ])
      state.watchers[0].listener('change', path);
    state.watchers[0].listener('change', 'src/dist.ts');
    await vi.advanceTimersByTimeAsync(10);
    expect(matched).toEqual(['src/dist.ts']);
    expect(state.submissions[0].metadata?.changedFiles).toEqual(['src/dist.ts']);
  });

  it('uses router debounce configuration with per-rule overrides', async () => {
    const state = createHarness({ debounceMs: 100 });
    state.router.registerRule(fileRule());
    state.router.registerRule(fileRule({ id: 'fast', triggerKey: 'fast', debounceMs: 20 }));
    state.router.start();
    for (const watcher of state.watchers) watcher.listener('change', 'src/main.ts');
    await vi.advanceTimersByTimeAsync(20);
    expect(state.submissions.map((input) => input.metadata?.triggerKey)).toEqual(['fast']);
    await vi.advanceTimersByTimeAsync(80);
    expect(state.submissions.map((input) => input.metadata?.triggerKey)).toEqual([
      'fast',
      'project:source-change',
    ]);
  });

  it('emits periodic tickets only when the interval elapses and preserves isolated worker cwd', async () => {
    const state = createHarness();
    state.router.registerRule(
      intervalRule({
        isolatedWorktree: true,
        task: taskInput({
          cwd: '/worktrees/release',
          groupId: 'release',
          metadata: { custom: true },
        }),
      })
    );
    state.router.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(state.submissions).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(state.submissions).toHaveLength(2);
    expect(state.submissions[0]).toEqual({
      botId: 'downstream-bot',
      backend: 'worktree',
      prompt: 'Review the changed project files',
      cwd: '/worktrees/release',
      groupId: 'release',
      metadata: {
        custom: true,
        triggerType: 'cron_interval',
        triggerKey: 'project:periodic',
        isolatedWorktree: true,
      },
    });
  });

  it('matches both source selectors, ignores terminal transition notifications and chains delivered tasks once', () => {
    const state = createHarness();
    state.router.registerRule({
      id: 'review-delivery',
      type: 'task_completed',
      triggerKey: 'review',
      task: taskInput(),
      sourceBotId: 'source-bot',
      sourceTriggerKey: 'build',
    });
    state.router.start();
    state.emit(delivered({ triggerKey: 'other' }));
    state.emit(delivered({ triggerKey: 'build' }, { botId: 'other-bot' }));
    const completion = delivered({ triggerKey: 'build', chainDepth: 1 });
    state.emit({ ...completion, event: { ...completion.event, type: 'task.transitioned' } });
    expect(state.submissions).toEqual([]);
    state.emit(completion);
    expect(state.submissions).toEqual([
      {
        botId: 'downstream-bot',
        backend: 'oriaCore',
        prompt: 'Review the changed project files',
        metadata: {
          triggerType: 'task_completed',
          triggerKey: 'review',
          parentTaskId: 'source-task',
          chainDepth: 2,
        },
      },
    ]);
  });

  it('supports either chain selector alone and permits at most three downstream hops by default', () => {
    const state = createHarness();
    state.router.registerRule({
      id: 'by-bot',
      type: 'task_completed',
      triggerKey: 'by-bot',
      task: taskInput(),
      sourceBotId: 'source-bot',
    });
    state.router.registerRule({
      id: 'by-trigger',
      type: 'task_completed',
      triggerKey: 'by-trigger',
      task: taskInput(),
      sourceTriggerKey: 'build',
    });
    state.router.start();
    state.emit(delivered());
    state.emit(delivered({ triggerKey: 'build', chainDepth: 2 }, { botId: 'other-bot' }));
    state.emit(delivered({ triggerKey: 'build', chainDepth: 3 }));
    expect(state.submissions.map((input) => input.metadata)).toEqual([
      {
        triggerType: 'task_completed',
        triggerKey: 'by-bot',
        parentTaskId: 'source-task',
        chainDepth: 1,
      },
      {
        triggerType: 'task_completed',
        triggerKey: 'by-trigger',
        parentTaskId: 'source-task',
        chainDepth: 3,
      },
    ]);
  });

  it('honors a lower configured chain limit and refuses malformed parent depth', () => {
    const state = createHarness();
    state.router.registerRule({
      id: 'chain',
      type: 'task_completed',
      triggerKey: 'chain',
      task: taskInput(),
      sourceBotId: 'source-bot',
      maxChainDepth: 1,
    });
    state.router.start();
    for (const chainDepth of [-1, NaN, Infinity, 0.5, '0', null, Number.MAX_SAFE_INTEGER + 1, 1]) {
      state.emit(delivered({ chainDepth }));
    }
    expect(state.submissions).toEqual([]);
    state.emit(delivered({ chainDepth: 0 }));
    expect(state.submissions[0].metadata?.chainDepth).toBe(1);
  });

  it('activates newly registered rules, replaces resources and cancels pending work when unregistered', async () => {
    const state = createHarness();
    state.router.start();
    state.router.registerRule(fileRule({ debounceMs: 50 }));
    state.watchers[0].listener('change', 'old.ts');
    state.router.registerRule(fileRule({ debounceMs: 50, triggerKey: 'replacement' }));
    expect(state.watchers[0].close).toHaveBeenCalledTimes(1);
    state.watchers[0].listener('change', 'stale.ts');
    state.watchers[1].listener('change', 'new.ts');
    await vi.advanceTimersByTimeAsync(50);
    expect(state.submissions.map((input) => input.metadata)).toEqual([
      { triggerType: 'file_change', triggerKey: 'replacement', changedFiles: ['new.ts'] },
    ]);
    state.watchers[1].listener('change', 'pending.ts');
    state.router.unregisterRule('source-files');
    state.router.unregisterRule('source-files');
    state.router.registerRule(intervalRule());
    state.router.unregisterRule('periodic-check');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.submissions).toHaveLength(1);
    expect(state.watchers[1].close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts and stops idempotently and rejects stale callbacks across restart without leaking resources', async () => {
    const state = createHarness();
    state.router.registerRule(fileRule({ debounceMs: 20 }));
    state.router.registerRule(intervalRule());
    state.router.registerRule({
      id: 'chain',
      type: 'task_completed',
      triggerKey: 'chain',
      task: taskInput(),
      sourceBotId: 'source-bot',
    });
    state.router.start();
    state.router.start();
    expect(state.watchers).toHaveLength(1);
    expect(state.listeners.size).toBe(1);
    state.watchers[0].listener('change', 'pending.ts');
    state.router.stop();
    state.router.stop();
    expect(state.watchers[0].close).toHaveBeenCalledTimes(1);
    expect(state.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    state.router.start();
    state.watchers[0].listener('change', 'stale.ts');
    state.subscribed[0](delivered());
    await vi.advanceTimersByTimeAsync(20);
    expect(state.submissions).toEqual([]);
    state.watchers[1].listener('change', 'fresh.ts');
    await vi.advanceTimersByTimeAsync(20);
    expect(state.submissions[0].metadata?.changedFiles).toEqual(['fresh.ts']);
    state.router.stop();
    expect(state.watchers[1].close).toHaveBeenCalledTimes(1);
    expect(state.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports rejected and synchronous submissions without stopping later interval triggers', async () => {
    const state = createHarness();
    const rejected = new Error('executor unavailable');
    const synchronous = new Error('runner stopped');
    state.runner.submitAndRun.mockRejectedValueOnce(rejected).mockImplementationOnce(() => {
      throw synchronous;
    });
    state.router.registerRule(intervalRule());
    state.router.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state.onError.mock.calls.map(([error]) => error)).toEqual([rejected, synchronous]);
    expect(state.submissions).toHaveLength(1);
  });

  it('does not let a pending old timeout hide a new debounce timer after restart', () => {
    const state = createHarness();
    state.router.registerRule(fileRule({ debounceMs: 20 }));
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      state.router.start();
      state.watchers[0].listener('change', 'old.ts');
      const oldCallback = setTimeoutSpy.mock.calls[0][0] as () => void;
      state.router.stop();
      state.router.start();
      state.watchers[1].listener('change', 'fresh.ts');
      oldCallback();
      state.router.stop();
      expect(vi.getTimerCount()).toBe(0);
      expect(state.submissions).toEqual([]);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('contains matcher, watcher and error-handler failures', async () => {
    const matchError = new Error('invalid match state');
    const watchError = new Error('watch permissions lost');
    const onError = vi.fn(() => {
      throw new Error('logging failed');
    });
    const state = createHarness({ onError });
    state.router.registerRule(
      fileRule({
        match: () => {
          throw matchError;
        },
      })
    );
    state.router.start();
    expect(() => state.watchers[0].listener('change', 'main.ts')).not.toThrow();
    expect(() => state.watchers[0].errorListeners[0](watchError)).not.toThrow();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.submissions).toEqual([]);
    expect(onError.mock.calls.map(([error]) => error)).toEqual([matchError, watchError]);
  });

  it('rolls back partially started resources if a watcher cannot be created', () => {
    const state = createHarness();
    state.router.registerRule(intervalRule());
    state.router.registerRule(fileRule());
    state.watcherFactory.mockImplementationOnce(() => {
      throw new Error('watch failed');
    });
    expect(() => state.router.start()).toThrow('watch failed');
    expect(vi.getTimerCount()).toBe(0);
    expect(state.listeners.size).toBe(0);
    state.router.start();
    expect(state.watchers).toHaveLength(1);
    expect(state.listeners.size).toBe(1);
  });

  it('keeps the existing live rule when an invalid or unavailable replacement is rejected', async () => {
    const state = createHarness();
    state.router.registerRule(intervalRule());
    state.router.start();
    expect(() => state.router.registerRule(intervalRule({ intervalMs: 0 }))).toThrow();
    state.watcherFactory.mockImplementationOnce(() => {
      throw new Error('watch failed');
    });
    expect(() => state.router.registerRule(fileRule({ id: 'periodic-check' }))).toThrow(
      'watch failed'
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.submissions[0].metadata?.triggerKey).toBe('project:periodic');
  });

  it.each([
    intervalRule({ intervalMs: 0 }),
    intervalRule({ intervalMs: -1 }),
    intervalRule({ intervalMs: NaN }),
    intervalRule({ intervalMs: 2_147_483_648 }),
    fileRule({ debounceMs: -1 }),
    fileRule({ workspaceDir: '' }),
    fileRule({ workspaceDir: 'relative/workspace' }),
    intervalRule({ isolatedWorktree: true }),
    intervalRule({ task: taskInput({ backend: 'worktree', cwd: '  ' }) }),
    {
      id: 'chain',
      type: 'task_completed',
      triggerKey: 'chain',
      task: taskInput(),
      sourceBotId: 'source-bot',
      maxChainDepth: -1,
    },
    { id: 'chain', type: 'task_completed', triggerKey: 'chain', task: taskInput() },
  ])('rejects an unsafe rule before allocating resources: %j', (rule) => {
    const state = createHarness();
    expect(() => state.router.registerRule(rule as BotTaskEventRule)).toThrow();
    state.router.start();
    expect(state.watchers).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('snapshots rule configuration so caller mutation cannot change future tickets', async () => {
    const state = createHarness();
    const task = taskInput({ budget: { maxRetries: 2 }, metadata: { custom: 'registered' } });
    const rule = intervalRule({ task });
    state.router.registerRule(rule);
    rule.triggerKey = 'mutated';
    task.botId = 'mutated';
    task.metadata!.custom = 'mutated';
    task.budget!.maxRetries = 99;
    state.router.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.submissions[0]).toMatchObject({
      botId: 'downstream-bot',
      budget: { maxRetries: 2 },
      metadata: { custom: 'registered', triggerKey: 'project:periodic' },
    });
  });

  it('chains a real ledger delivery once even when that commit also emits a completed transition', async () => {
    vi.useRealTimers();
    const rootDir = await mkdtemp(join(tmpdir(), 'bot-event-router-'));
    const ledger = new BotTaskLedgerService({ rootDir });
    const submissions: CreateBotTaskInput[] = [];
    const router = new BotTaskEventRouter(
      {
        submitAndRun: async (input) => {
          submissions.push(input);
        },
      },
      ledger
    );
    routers.push(router);
    try {
      router.registerRule({
        id: 'chain',
        type: 'task_completed',
        triggerKey: 'review',
        task: taskInput(),
        sourceBotId: 'source-bot',
      });
      router.start();
      const task = await ledger.createTask(taskInput({ botId: 'source-bot' }));
      await ledger.transitionTask(task.id, 'running');
      await ledger.recordDelivery(task.id, { summary: 'Ready for review' });
      expect(
        (await ledger.getTaskEvents(task.id))
          .filter((event) => event.type === 'task.delivered' || event.status === 'completed')
          .map((event) => event.type)
      ).toEqual(['task.transitioned', 'task.delivered']);
      expect(submissions).toHaveLength(1);
      expect(submissions[0].metadata).toEqual({
        triggerType: 'task_completed',
        triggerKey: 'review',
        parentTaskId: task.id,
        chainDepth: 1,
      });
    } finally {
      router.stop();
      ledger.dispose();
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it('routes real recursive fs.watch changes and closes the default watcher on stop', async ({
    skip,
  }) => {
    vi.useRealTimers();
    const workspaceDir = await mkdtemp(join(tmpdir(), 'bot-event-native-watch-'));
    await mkdir(join(workspaceDir, 'src'));
    const submissions: CreateBotTaskInput[] = [];
    const errors: unknown[] = [];
    const router = new BotTaskEventRouter(
      {
        submitAndRun: async (input) => {
          submissions.push(input);
        },
      },
      { subscribe: () => () => {} },
      {
        debounceMs: 20,
        onError: (error) => {
          errors.push(error);
        },
      }
    );
    routers.push(router);
    try {
      // fs.watch returns before macOS necessarily delivers FSEvents. Observe
      // readiness on this exact watcher before the single write under test.
      let ready = false;
      router.registerRule(
        fileRule({
          workspaceDir,
          match: (path) => {
            if (path === 'watch-ready') ready = true;
            return path !== 'watch-ready' && ready;
          },
        })
      );
      router.start();
      await vi.waitFor(
        async () => {
          if (errors.length) return;
          if (!ready) await writeFile(join(workspaceDir, 'watch-ready'), String(Date.now()));
          expect(ready).toBe(true);
        },
        { interval: 50, timeout: 4_000 }
      );
      await writeFile(join(workspaceDir, 'src/main.ts'), 'export const version = 1;\n');
      await vi.waitFor(() => expect(submissions.length + errors.length).toBeGreaterThan(0), {
        interval: 10,
        timeout: 4_000,
      });
      if ((errors[0] as NodeJS.ErrnoException | undefined)?.code === 'EMFILE') {
        skip('Native fs.watch is unavailable on this host (EMFILE).');
      }
      expect(errors).toEqual([]);
      expect(submissions).toHaveLength(1);
      expect(submissions[0].metadata).toEqual({
        triggerType: 'file_change',
        triggerKey: 'project:source-change',
        // macOS FSEvents may coalesce the freshly created root/src dir with the new file.
        changedFiles: expect.arrayContaining(['src/main.ts']),
      });
      router.stop();
      await writeFile(join(workspaceDir, 'src/main.ts'), 'export const version = 2;\n');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(submissions).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      router.stop();
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });

  it('reuses an active real-runner trigger ticket and submits again after its delivery', async () => {
    vi.useRealTimers();
    const rootDir = await mkdtemp(join(tmpdir(), 'bot-event-real-runner-'));
    const ledger = new BotTaskLedgerService({ rootDir });
    const executions: BotTaskExecutorSink[] = [];
    const runner = new BotTaskRunnerService(ledger, {
      oriaCore: {
        mode: 'oriaCore',
        start: async (_task, sink) => {
          executions.push(sink);
          return { cancel: async () => {} };
        },
        resume: async () => null,
      },
    });
    let notify!: BotTaskFileWatchListener;
    const router = new BotTaskEventRouter(runner, ledger, {
      debounceMs: 0,
      watcherFactory: (_workspace, _options, listener) => {
        notify = listener;
        return { close: () => {} };
      },
    });
    const submit = vi.spyOn(runner, 'submitAndRun');
    routers.push(router);
    try {
      router.registerRule(fileRule());
      router.start();
      notify('change', 'src/main.ts');
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      const first = await submit.mock.results[0].value;
      notify('change', 'src/main.ts');
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
      const duplicate = await submit.mock.results[1].value;
      expect(duplicate.id).toBe(first.id);
      expect(await ledger.listTasks()).toHaveLength(1);
      expect(executions).toHaveLength(1);
      executions[0].settled({ ok: true, briefing: { summary: 'Change reviewed' } });
      await vi.waitFor(async () =>
        expect((await ledger.getTask(first.id))?.status).toBe('completed')
      );
      notify('change', 'src/main.ts');
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(3));
      const next = await submit.mock.results[2].value;
      expect(next.id).not.toBe(first.id);
      expect(await ledger.listTasks()).toHaveLength(2);
      expect(executions).toHaveLength(2);
    } finally {
      router.stop();
      await runner.shutdownForRestart();
      ledger.dispose();
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
