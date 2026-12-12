import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentMailboxBus,
  BackgroundTaskManager,
  ReactiveScheduler,
  type AgentToolContext,
  type LaunchBackgroundTaskResult,
  type LaunchBackgroundTaskSpec,
} from '@oria/agent-core';
import { buildRunCommandTool } from '../../electron/modules/tool-registry/core-tools/run-command';
import { buildScheduleTools } from '../../electron/modules/tool-registry/tool-builder';

type ExecCallback = {
  onStart?: (event: {
    executionId: string;
    pid: number | null;
    command: string;
    cwd: string;
  }) => void;
  onOutput?: (event: { stream: 'stdout' | 'stderr'; data: string; executionId: string }) => void;
};

function context(signal?: AbortSignal): AgentToolContext {
  return { agentId: 'agent-main', iteration: 1, signal };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('run_commands background stdin', () => {
  it('promotes a command and delivers interactive send_input through manage_task', async () => {
    vi.useFakeTimers();
    const manager = new BackgroundTaskManager();
    let callbacks: ExecCallback | undefined;
    const executeCommand = vi.fn((command: string, cwd: string, _env, cb?: ExecCallback) => {
      callbacks = cb;
      cb?.onStart?.({ executionId: 'exec-echo', pid: 1, command, cwd });
      return new Promise<never>(() => undefined);
    });
    const sendInput = vi.fn((executionId: string, input: string) => {
      callbacks?.onOutput?.({ stream: 'stdout', data: input, executionId });
      return true;
    });
    const tool = buildRunCommandTool('/workspace', {
      commandExecutor: { executeCommand, cancelCommand: vi.fn(() => true), sendInput },
      backgroundTasks: manager,
    });

    const pending = tool.execute({ commands: ['cat'], waitMsBeforeAsync: 500 }, context());
    await vi.advanceTimersByTimeAsync(500);
    await expect(pending).resolves.toEqual([
      expect.objectContaining({ promoted: true, taskId: 'task-1', status: 'running' }),
    ]);

    await expect(
      manager.manage({ action: 'send_input', taskId: 'task-1', input: 'hello\n' })
    ).resolves.toEqual({ ok: true, taskId: 'task-1' });
    expect(sendInput).toHaveBeenCalledWith('exec-echo', 'hello\n');
    expect(manager.status('task-1').recentLog).toContain('hello\n');

    await manager.kill('task-1');
  });

  it('reports a clean error when the executor has no interactive stdin', async () => {
    vi.useFakeTimers();
    const manager = new BackgroundTaskManager();
    const executeCommand = vi.fn(() => new Promise<never>(() => undefined));
    const tool = buildRunCommandTool('/workspace', {
      commandExecutor: { executeCommand, cancelCommand: vi.fn(() => true) },
      backgroundTasks: manager,
    });

    const pending = tool.execute({ commands: ['cat'], waitMsBeforeAsync: 500 }, context());
    await vi.advanceTimersByTimeAsync(500);
    await pending;

    await expect(
      manager.manage({ action: 'send_input', taskId: 'task-1', input: 'hello\n' })
    ).rejects.toThrow(/does not accept interactive input/);
    await manager.kill('task-1');
  });

  it('forwards notificationTimeoutSeconds to the background launcher', async () => {
    const launch = vi.fn(
      async (_spec: LaunchBackgroundTaskSpec): Promise<LaunchBackgroundTaskResult> => ({
        promoted: true,
        taskId: 'task-1',
        status: 'running',
        isDaemon: false,
        recentLog: '',
        durationMs: 0,
      })
    );
    const tool = buildRunCommandTool('/workspace', {
      commandExecutor: { executeCommand: vi.fn(), cancelCommand: vi.fn() },
      backgroundTasks: { launch },
    });

    await tool.execute(
      { commands: ['npm test'], waitMsBeforeAsync: 1_000, notificationTimeoutSeconds: 45 },
      context()
    );

    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ waitMsBeforeAsync: 1_000, notificationTimeoutSeconds: 45 })
    );
  });
});

describe('ReactiveScheduler', () => {
  it('fires a timer and posts a high-priority mailbox message', async () => {
    vi.useFakeTimers();
    const mailbox = new AgentMailboxBus();
    const onFire = vi.fn();
    const scheduler = new ReactiveScheduler({ mailbox, onFire });

    const { scheduleId, fireAtMs } = scheduler.scheduleTimer({
      ownerId: 'agent-1',
      durationSeconds: 5,
      prompt: 'wake up',
    });

    expect(fireAtMs).toBe(Date.now() + 5_000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(mailbox.pendingCount('agent-1')).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(mailbox.drain('agent-1')).toEqual([
      expect.objectContaining({
        from: scheduleId,
        to: 'agent-1',
        priority: 'high',
        content: 'wake up',
      }),
    ]);
    expect(onFire).toHaveBeenCalledWith(expect.objectContaining({ scheduleId }));
    expect(scheduler.list()).toEqual([]);
    scheduler.dispose();
  });

  it('cancels a "any" timer early when a message arrives', async () => {
    vi.useFakeTimers();
    const mailbox = new AgentMailboxBus();
    const scheduler = new ReactiveScheduler({ mailbox });

    const { scheduleId } = scheduler.scheduleTimer({
      ownerId: 'agent-1',
      durationSeconds: 10,
      prompt: 'stale timer',
      timerCondition: 'any',
    });

    expect(scheduler.notifyIncomingMessage('agent-1', 'peer')).toBe(1);
    expect(scheduler.cancel(scheduleId)).toBe(false);
    expect(scheduler.list()).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mailbox.pendingCount('agent-1')).toBe(0);
    scheduler.dispose();
  });

  it('only cancels early for the configured sender id', async () => {
    vi.useFakeTimers();
    const scheduler = new ReactiveScheduler();

    scheduler.scheduleTimer({
      ownerId: 'agent-1',
      durationSeconds: 10,
      prompt: 'wait for parent',
      timerCondition: 'parent',
    });
    const untouched = scheduler.scheduleTimer({
      ownerId: 'agent-1',
      durationSeconds: 10,
      prompt: 'plain timer',
    });

    expect(scheduler.notifyIncomingMessage('agent-1', 'peer')).toBe(0);
    expect(scheduler.list('agent-1')).toHaveLength(2);

    expect(scheduler.notifyIncomingMessage('agent-1', 'parent')).toBe(1);
    expect(scheduler.list('agent-1')).toEqual([
      expect.objectContaining({ scheduleId: untouched.scheduleId }),
    ]);
    scheduler.dispose();
  });

  it('cancels a scheduled timer by id', async () => {
    vi.useFakeTimers();
    const mailbox = new AgentMailboxBus();
    const scheduler = new ReactiveScheduler({ mailbox });

    const { scheduleId } = scheduler.scheduleTimer({
      ownerId: 'agent-1',
      durationSeconds: 3,
      prompt: 'cancel me',
    });

    expect(scheduler.cancel(scheduleId, 'other-agent')).toBe(false);
    expect(scheduler.cancel(scheduleId, 'agent-1')).toBe(true);
    expect(scheduler.cancel(scheduleId)).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mailbox.pendingCount('agent-1')).toBe(0);
    scheduler.dispose();
  });

  it('dispose clears every timer and refuses new schedules', async () => {
    vi.useFakeTimers();
    const mailbox = new AgentMailboxBus();
    const scheduler = new ReactiveScheduler({ mailbox });

    scheduler.scheduleTimer({ ownerId: 'agent-a', durationSeconds: 1, prompt: 'one' });
    scheduler.scheduleTimer({ ownerId: 'agent-b', durationSeconds: 2, prompt: 'two' });

    scheduler.dispose();
    expect(scheduler.list()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mailbox.pendingCount('agent-a')).toBe(0);
    expect(mailbox.pendingCount('agent-b')).toBe(0);
    expect(() =>
      scheduler.scheduleTimer({ ownerId: 'agent-a', durationSeconds: 1, prompt: 'x' })
    ).toThrow(/disposed/);
  });

  it('rejects invalid timer inputs', () => {
    const scheduler = new ReactiveScheduler();
    expect(() => scheduler.scheduleTimer({ ownerId: '', durationSeconds: 1, prompt: 'x' })).toThrow(
      /ownerId/
    );
    expect(() =>
      scheduler.scheduleTimer({ ownerId: 'agent-1', durationSeconds: 0, prompt: 'x' })
    ).toThrow(/durationSeconds/);
    expect(() =>
      scheduler.scheduleTimer({ ownerId: 'agent-1', durationSeconds: 1, prompt: '  ' })
    ).toThrow(/prompt/);
    scheduler.dispose();
  });

  it('exposes a schedule tool that schedules and cancels timers', async () => {
    vi.useFakeTimers();
    const scheduler = new ReactiveScheduler();
    const [tool] = buildScheduleTools(scheduler);

    const scheduled = (await tool.execute(
      { durationSeconds: 5, prompt: 'wake', timerCondition: 'any' },
      context()
    )) as { scheduleId: string };
    expect(scheduler.list('agent-main')).toEqual([
      expect.objectContaining({ scheduleId: scheduled.scheduleId, timerCondition: 'any' }),
    ]);

    await expect(
      tool.execute({ action: 'cancel', scheduleId: scheduled.scheduleId }, context())
    ).resolves.toEqual({ ok: true, scheduleId: scheduled.scheduleId });
    expect(scheduler.list()).toEqual([]);
    scheduler.dispose();
  });
});
