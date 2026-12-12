import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
  stat: vi.fn(),
  realpath: vi.fn(),
  homedir: vi.fn(() => '/home/tester'),
}));

vi.mock('node:child_process', () => ({
  execFile: mocks.execFile,
  spawn: mocks.spawn,
  default: { execFile: mocks.execFile, spawn: mocks.spawn },
}));
vi.mock('node:fs/promises', () => ({
  stat: mocks.stat,
  realpath: mocks.realpath,
  default: { stat: mocks.stat, realpath: mocks.realpath },
}));
vi.mock('node:os', () => ({ homedir: mocks.homedir, default: { homedir: mocks.homedir } }));

import { CliAgentBotService } from '../../electron/modules/cli-agent-bot/service';

function childProcess() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    kill: vi.fn(() => true),
  });
}

function sender(id = 1) {
  return Object.assign(new EventEmitter(), {
    id,
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
  });
}

const validInput = {
  engine: 'codex-cli' as const,
  prompt: 'Explain $(touch /tmp/never-executed); "quoted"\n中文',
  sessionKey: 'session-a',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.homedir.mockReturnValue('/home/tester');
  mocks.realpath.mockImplementation(async (path: string) => resolve(path));
  mocks.stat.mockResolvedValue({ isDirectory: () => true });
  mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, 'agent 1.2.3\n', '');
  });
  mocks.spawn.mockImplementation(() => childProcess());
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('task-owned CLI runs', () => {
  it('uses the injected task duration', async () => {
    const proc = childProcess();
    const owner = sender();
    mocks.spawn.mockReturnValue(proc);
    await new CliAgentBotService().run({ ...validInput, maxDurationMs: 500 }, owner);
    await vi.advanceTimersByTimeAsync(499);
    expect(proc.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(owner.send).toHaveBeenCalledWith(
      'cli-agent-bot:event',
      expect.objectContaining({
        type: 'error',
        error: expect.stringContaining('500 ms'),
      })
    );
  });

  it('preserves the default sender destruction behavior', async () => {
    const proc = childProcess();
    const owner = sender();
    mocks.spawn.mockReturnValue(proc);
    await new CliAgentBotService().run(validInput, owner);
    owner.emit('destroyed');
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('keeps detached runs alive when a shared sender is destroyed', async () => {
    const service = new CliAgentBotService();
    const owner = sender();
    const attached = childProcess();
    const detached = childProcess();
    mocks.spawn.mockReturnValueOnce(attached).mockReturnValueOnce(detached);
    await service.run(validInput, owner);
    await service.run({ ...validInput, detachFromSenderLifecycle: true }, owner);
    owner.emit('destroyed');
    expect(attached.kill).toHaveBeenCalledWith('SIGTERM');
    expect(detached.kill).not.toHaveBeenCalled();
  });

  it.each([0, -1, Infinity, NaN, 2 ** 31])(
    'rejects invalid task duration %s',
    async (maxDurationMs) => {
      expect(
        await new CliAgentBotService().run({ ...validInput, maxDurationMs }, sender())
      ).toMatchObject({ ok: false });
      expect(mocks.spawn).not.toHaveBeenCalled();
    }
  );

  it('reports a bounded stderr tail even after the display limit and process exit', async () => {
    const proc = childProcess();
    const owner = sender();
    mocks.spawn.mockReturnValue(proc);
    await new CliAgentBotService().run(validInput, owner);
    proc.stdout.emit('data', 'x'.repeat(4 * 1024 * 1024 + 1));
    proc.stderr.emit('data', 'y'.repeat(20_000));
    proc.emit('exit', 1, null);
    proc.stderr.emit('data', 'HTTP 429 rate limit exceeded');
    proc.emit('close', 1, null);
    const errors = owner.send.mock.calls
      .map((args) => args[1])
      .filter((event) => event.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toContain('HTTP 429 rate limit exceeded');
    expect(errors[0].error.length).toBeLessThan(17_000);
  });
});

import {
  CliBotTaskExecutor,
  type CliBotTaskExecutorOptions,
} from '../../electron/modules/bot-task-runner/cli-adapter';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';

function botTask(overrides: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id: 'task-a',
    botId: 'bot-a',
    title: 'Task',
    prompt: 'Do useful work',
    tier: 'overnight',
    backend: 'codex-cli',
    status: 'running',
    createdAt: 100,
    updatedAt: 100,
    startedAt: 100,
    budget: { maxDurationMs: 10_000, maxRetries: 3, checkpointIntervalMs: 1000 },
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 0,
    ...overrides,
  };
}
function taskSink(): BotTaskExecutorSink {
  return {
    output: vi.fn(),
    checkpoint: vi.fn(),
    usage: vi.fn(),
    approval: vi.fn(async () => 'approved' as const),
    settled: vi.fn(),
    session: vi.fn(),
    event: vi.fn(),
  };
}

describe('CLI task executor', () => {
  it('refuses malformed profile metadata before starting the process', async () => {
    const run = vi.fn();
    const executor = new CliBotTaskExecutor({ service: { run, cancel: vi.fn() } });
    await expect(
      executor.start(botTask({ metadata: { profileId: '' } }), taskSink())
    ).rejects.toThrow(/profile/i);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    { botId: 'profile:research', metadata: undefined, profile: 'research' },
    { botId: 'research', metadata: { profileId: 'review' }, profile: 'review' },
    { botId: 'chief', metadata: { profileId: null }, profile: null },
  ])(
    'keeps the task profile $profile on start and resume',
    async ({ botId, metadata, profile }) => {
      const run = vi
        .fn<CliBotTaskExecutorOptions['service']['run']>()
        .mockResolvedValue({ ok: true, runId: 'task-run' });
      const executor = new CliBotTaskExecutor({ service: { run, cancel: vi.fn() } });
      const task = botTask({ botId, metadata });
      await executor.start(task, taskSink());
      await executor.resume(task, taskSink());
      expect(run).toHaveBeenCalledTimes(2);
      for (const [request] of run.mock.calls) expect(request).toMatchObject({ profile });
    }
  );

  it('uses a detached synthetic sender and forwards fast output before run resolves', async () => {
    const sink = taskSink();
    const run = vi.fn(async (input, owner) => {
      expect(input).toMatchObject({
        engine: 'claude-code',
        cwd: '/home/tester/project',
        maxDurationMs: 9000,
        detachFromSenderLifecycle: true,
      });
      expect(owner.id).toBeLessThan(0);
      expect(owner.isDestroyed()).toBe(false);
      owner.send('cli-agent-bot:event', {
        runId: 'run-1',
        sessionKey: input.sessionKey,
        engine: input.engine,
        type: 'delta',
        text: 'answer',
      });
      owner.send('cli-agent-bot:event', {
        runId: 'run-1',
        sessionKey: input.sessionKey,
        engine: input.engine,
        type: 'done',
      });
      return { ok: true as const, runId: 'run-1' };
    });
    await new CliBotTaskExecutor({
      service: { run, cancel: vi.fn() },
      mode: 'worktree',
      now: () => 1100,
    }).start(
      botTask({
        backend: 'worktree',
        metadata: { cwd: '/home/tester/project', cliKind: 'claude-code' },
      }),
      sink
    );
    await Promise.resolve();
    expect(sink.output).toHaveBeenCalledWith({ stream: 'assistant', text: 'answer' });
    expect(sink.settled).toHaveBeenCalledWith({
      ok: true,
      briefing: expect.objectContaining({ summary: 'answer' }),
    });
  });

  it('includes checkpoint and denied operations when resubmitting', async () => {
    const run = vi.fn(async () => ({ ok: true as const, runId: 'run-1' }));
    const task = botTask({
      checkpoint: {
        phase: 2,
        summary: 'built index',
        attemptedPaths: ['old approach'],
        lastArtifact: '/tmp/report',
        updatedAt: 10,
      },
      approvals: [
        {
          id: 'no',
          kind: 'command',
          summary: 'Delete database',
          operation: 'rm data.db',
          risk: 'high',
          requestedAt: 1,
          decision: 'rejected',
        },
      ],
    });
    await new CliBotTaskExecutor({ service: { run, cancel: vi.fn() }, now: () => 100 }).resume(
      task,
      taskSink()
    );
    await Promise.resolve();
    expect(run.mock.calls[0][0].prompt).toContain('built index');
    expect(run.mock.calls[0][0].prompt).toContain('old approach');
    expect(run.mock.calls[0][0].prompt).toContain('/tmp/report');
    expect(run.mock.calls[0][0].prompt).toContain('rm data.db');
  });

  it('waits for backend stop when cancelled', async () => {
    let stopped!: () => void;
    const stop = vi.fn(
      () =>
        new Promise<void>((resolveStop) => {
          stopped = resolveStop;
        })
    );
    const service = {
      run: vi.fn(async () => ({ ok: true as const, runId: 'run-1' })),
      cancel: vi.fn(),
      stop,
    };
    const handle = await new CliBotTaskExecutor({ service, now: () => 100 }).start(
      botTask(),
      taskSink()
    );
    await Promise.resolve();
    let done = false;
    const cancellation = handle.cancel().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    stopped();
    await cancellation;
    expect(done).toBe(true);
  });
});

it('confirms actual CLI exit before stop resolves', async () => {
  const proc = childProcess();
  const owner = sender();
  mocks.spawn.mockReturnValue(proc);
  const service = new CliAgentBotService();
  const result = await service.run(validInput, owner);
  if (!result.ok) throw new Error('run failed');
  let complete = false;
  const stopping = service.stop(result.runId, owner.id).then(() => {
    complete = true;
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(complete).toBe(false);
  proc.emit('exit', 0, null);
  await stopping;
  expect(complete).toBe(true);
});

it('rejects CLI stop if escalation never confirms process exit', async () => {
  const proc = childProcess();
  mocks.spawn.mockReturnValue(proc);
  const owner = sender();
  const service = new CliAgentBotService();
  const result = await service.run(validInput, owner);
  if (!result.ok) throw new Error('run failed');
  const stopping = expect(service.stop(result.runId, owner.id)).rejects.toThrow(
    /exit.*not confirmed/i
  );
  await vi.advanceTimersByTimeAsync(4000);
  await stopping;
});

describe('leased CLI runs', () => {
  const runId = 'b54c003e-a23a-48cb-a815-fe69bafe6bd3';

  it('starts a supervised Bot with temporary full access and stops it at the absolute deadline', async () => {
    const proc = childProcess();
    const service = new CliAgentBotService();
    mocks.spawn.mockReturnValue(proc);
    const expiry = Date.now() + 300;
    expect(
      await service.run(
        {
          ...validInput,
          permissionMode: 'read-only',
          permissionLease: { mode: 'ttl', expiresAt: expiry, runId },
        },
        sender()
      )
    ).toEqual({ ok: true, runId });
    expect(mocks.spawn.mock.lastCall?.[1]).toContain('danger-full-access');
    await vi.advanceTimersByTimeAsync(299);
    expect(proc.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('never launches a leased process revoked while its working directory is being resolved', async () => {
    const owner = sender();
    const service = new CliAgentBotService();
    let finishStat!: (value: { isDirectory: () => boolean }) => void;
    mocks.stat.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishStat = resolve;
        })
    );
    const pending = service.run(
      {
        ...validInput,
        permissionLease: { mode: 'until-task-end', runId },
      },
      owner
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(service.cancel(runId, owner.id + 1)).toEqual({ ok: false });
    expect(service.cancel(runId, owner.id)).toEqual({ ok: true });
    finishStat({ isDirectory: () => true });
    expect(await pending).toMatchObject({ ok: false });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
