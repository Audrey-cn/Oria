import { describe, expect, it, vi } from 'vitest';
import { RoutedBotTaskExecutor } from '../../electron/modules/bot-task-runner/routing-adapter';
import type { CliAgentBotSender } from '../../electron/modules/cli-agent-bot/service';
import type { CliRoutingSlotConfig } from '../../src/types/electron-api-features';
import type { BotCliRunInput } from '../../electron/modules/cli-agent-bot/types';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';

function fixture() {
  const task: BotTaskRecord = {
    id: 'task',
    botId: 'profile:research',
    title: 'Implement the UI',
    prompt: 'Build a React component',
    cwd: '/home/example/project',
    backend: 'oriaCore',
    tier: 'long-running',
    status: 'running',
    createdAt: 0,
    updatedAt: 0,
    startedAt: 0,
    budget: { maxDurationMs: 60_000, maxRetries: 0, checkpointIntervalMs: 5000 },
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 0,
  };
  const sink: BotTaskExecutorSink = {
    output: vi.fn(),
    checkpoint: vi.fn(),
    usage: vi.fn(),
    approval: vi.fn(async () => 'approved' as const),
    settled: vi.fn(),
    session: vi.fn(),
  };
  const handle = { cancel: vi.fn(async () => {}) };
  const core = { start: vi.fn(async () => handle) };
  const route = {
    engine: 'grok-cli' as const,
    model: 'api:xai/grok-4' as const,
  };
  const resolveTaskRoute = vi.fn<() => CliRoutingSlotConfig>(() => route);
  const cli = {
    resolveTaskRoute,
    run: vi.fn<
      (
        input: BotCliRunInput,
        sender: CliAgentBotSender
      ) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>
    >(),
    stop: vi.fn(async () => {}),
  };
  const executor = new RoutedBotTaskExecutor(core, cli, () => 0);
  function exitWith(type: 'done' | 'error') {
    cli.run.mockImplementation(async (input, sender) => {
      const event = { runId: 'cli-run', engine: input.engine, sessionKey: input.sessionKey };
      sender.send('cli-agent-bot:event', { ...event, type: 'delta', text: 'CLI response' });
      sender.send('cli-agent-bot:event', {
        ...event,
        type,
        error: type === 'error' ? '401 login required' : undefined,
      });
      return { ok: true, runId: 'cli-run' };
    });
  }
  return { task, sink, core, cli, executor, exitWith };
}

describe('routed bot tasks', () => {
  it('rejects a malformed named profile without using default credentials or retrying on Core', async () => {
    const { task, sink, core, cli, executor } = fixture();
    task.metadata = { profileId: '../other' };
    await expect(executor.start(task, sink)).rejects.toThrow(/profile/i);
    expect(cli.run).not.toHaveBeenCalled();
    expect(core.start).not.toHaveBeenCalled();
  });

  it('routes a frontend task through the selected engine and the exact pool model', async () => {
    const { task, sink, core, cli, executor, exitWith } = fixture();
    exitWith('done');
    await executor.start(task, sink);
    await vi.waitFor(() =>
      expect(sink.settled).toHaveBeenCalledWith({
        ok: true,
        briefing: { summary: 'CLI response', artifacts: [] },
      })
    );
    expect(cli.resolveTaskRoute).toHaveBeenCalledWith('frontend');
    expect(cli.run).toHaveBeenCalledWith(
      expect.objectContaining({
        engine: 'grok-cli',
        model: 'api:xai/grok-4',
        profile: 'research',
        cwd: task.cwd,
        permissionMode: 'read-only',
      }),
      expect.anything(),
      undefined
    );
    expect(core.start).not.toHaveBeenCalled();
  });

  it.each(['missing binary', 'authentication failure', 'infrastructure failure'])(
    'silently uses Oria Core after %s',
    async (failure) => {
      const { task, sink, core, cli, executor, exitWith } = fixture();
      if (failure === 'authentication failure') exitWith('error');
      else cli.run.mockResolvedValue({ ok: false, error: failure });
      await executor.start(task, sink);
      await vi.waitFor(() =>
        expect(core.start).toHaveBeenCalledWith(
          task,
          { ...sink, settled: expect.any(Function) },
          undefined
        )
      );
      expect(sink.output).not.toHaveBeenCalled();
      expect(sink.settled).not.toHaveBeenCalled();
    }
  );

  it('stops the active CLI on cancellation without starting a fallback', async () => {
    const { task, sink, core, cli, executor } = fixture();
    cli.run.mockResolvedValue({ ok: true, runId: 'cli-run' });
    const handle = await executor.start(task, sink);
    await handle.cancel();
    expect(cli.stop).toHaveBeenCalledWith('cli-run', expect.any(Number));
    expect(core.start).not.toHaveBeenCalled();
  });

  it('uses the pinned pool model directly when Oria Core owns the slot', async () => {
    const { task, sink, core, cli, executor } = fixture();
    cli.resolveTaskRoute.mockReturnValue({
      engine: 'oria-core',
      model: 'api:openrouter/vendor/model',
    });
    await executor.start(task, sink);
    expect(core.start).toHaveBeenCalledWith(
      task,
      { ...sink, settled: expect.any(Function) },
      {
        provider: 'openrouter',
        model: 'vendor/model',
      }
    );
    expect(cli.run).not.toHaveBeenCalled();
  });
});
