import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundTaskManager, type AgentToolContext } from '@oria/agent-core';
import { buildRunCommandTool } from '../../electron/modules/tool-registry/core-tools/run-command';

function context(signal?: AbortSignal): AgentToolContext {
  return { agentId: 'agent-main', iteration: 1, signal };
}

function completedExecution(command: string) {
  return {
    id: 'exec-1',
    command,
    cwd: '/workspace',
    status: 'completed' as const,
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    startedAt: 0,
    completedAt: 1,
    pid: null,
  };
}

describe('run_commands background promotion', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps synchronous execution when no background flag is set', async () => {
    const executeCommand = vi.fn(async (command: string) => completedExecution(command));
    const launch = vi.fn();
    const tool = buildRunCommandTool('/workspace', {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
      backgroundTasks: { launch },
    });

    const result = await tool.execute({ commands: ['echo ok'] }, context());

    expect(executeCommand).toHaveBeenCalledOnce();
    expect(launch).not.toHaveBeenCalled();
    expect(result).toEqual([expect.objectContaining({ stdout: 'ok', status: 'completed' })]);
  });

  it('promotes a slow command to BackgroundTaskManager when waitMsBeforeAsync is set', async () => {
    const manager = new BackgroundTaskManager();
    const executeCommand = vi.fn(() => new Promise<never>(() => undefined));
    const tool = buildRunCommandTool('/workspace', {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
      backgroundTasks: manager,
    });

    const result = (await tool.execute(
      { commands: ['npm run build'], waitMsBeforeAsync: 500 },
      context()
    )) as Array<Record<string, unknown>>;

    expect(result).toEqual([
      expect.objectContaining({ promoted: true, status: 'running', isDaemon: false }),
    ]);
    expect(executeCommand).toHaveBeenCalledOnce();
    expect(manager.list()).toEqual([
      expect.objectContaining({
        label: 'run_command: npm run build',
        status: 'running',
        isDaemon: false,
      }),
    ]);
    await manager.kill('task-1');
  });

  it('treats isDaemon alone as a promotion trigger', async () => {
    vi.useFakeTimers();
    const manager = new BackgroundTaskManager();
    const executeCommand = vi.fn(() => new Promise<never>(() => undefined));
    const tool = buildRunCommandTool('/workspace', {
      commandExecutor: { executeCommand, cancelCommand: vi.fn() },
      backgroundTasks: manager,
    });

    const pending = tool.execute({ commands: ['npm run dev'], isDaemon: true }, context());
    await vi.advanceTimersByTimeAsync(5_000);
    const result = (await pending) as Array<Record<string, unknown>>;

    expect(result).toEqual([
      expect.objectContaining({ promoted: true, status: 'running', isDaemon: true }),
    ]);
    expect(manager.list()).toEqual([
      expect.objectContaining({ label: 'run_command: npm run dev', isDaemon: true }),
    ]);
    await manager.kill('task-1');
  });
});
