import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyRetryableError } from '../../electron/modules/bot-task-ledger/overnight-guard';
import { BotTaskLedgerService } from '../../electron/modules/bot-task-ledger/service';
import { botTaskPrompt } from '../../electron/modules/bot-task-runner/adapter-utils';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import { OriaCoreBotTaskExecutor } from '../../electron/modules/bot-task-runner/oria-core-adapter';
import { CliBotTaskExecutor } from '../../electron/modules/bot-task-runner/cli-adapter';
import type { OriaCoreHostEvent } from '../../electron/modules/oria-engine/service-types';

const VALID_SHA = 'sha256:' + 'a'.repeat(64);
const VALID_SHA_2 = 'sha256:' + 'b'.repeat(64);

let rootDir: string;

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'bot-custody-backend-'));
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

function createMockOriaCoreService() {
  const listeners = new Set<(event: OriaCoreHostEvent) => void>();
  let lastOwnerId = 0;
  let lastSessionId = '';
  const service = {
    activateSession: vi.fn(async (ownerId: number, sessionId: string) => {
      lastOwnerId = ownerId;
      lastSessionId = sessionId;
    }),
    createSession: vi.fn(async (ownerId: number) => {
      lastOwnerId = ownerId;
      lastSessionId = 'created-session-1';
      return {
        sessionId: 'created-session-1',
        profile: null,
        workspaceKind: 'projectless' as const,
        cwd: null,
      };
    }),
    submitPrompt: vi.fn(async () => ({ accepted: true, admissionId: 'adm-1' })),
    steer: vi.fn(async () => ({ accepted: true, status: 'queued' as const })),
    interrupt: vi.fn(async (ownerId: number, sessionId: string) => {
      for (const listener of listeners) {
        listener({
          ownerId,
          session_id: sessionId,
          type: 'turn.interrupted',
          payload: {},
        } as unknown as OriaCoreHostEvent);
      }
      return { accepted: true, status: 'interrupted' as const };
    }),
    respondApproval: vi.fn(async () => ({ ok: true })),
    listApprovals: vi.fn(async () => []),
    onEvent: vi.fn((cb: (event: OriaCoreHostEvent) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    onStatus: vi.fn(() => () => {}),
    getStatus: vi.fn(() => ({ state: 'ready' as const })),
    initialize: vi.fn(async () => ({ state: 'ready' as const })),
    upsertProjectPath: vi.fn(async () => ({ id: 'proj-1' })),
    closeSession: vi.fn(async () => {}),
    emitComplete(text: string) {
      for (const listener of listeners) {
        listener({
          ownerId: lastOwnerId,
          session_id: lastSessionId,
          type: 'message.complete',
          payload: { text, status: 'complete' },
        } as unknown as OriaCoreHostEvent);
      }
    },
  };
  return service;
}

describe('Bot custody backend alignment (shared session, native attachments, live steer)', () => {
  it('attaches to an existing conversation session via activateSession, passes native attachmentIds once, and supports live steerTask', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const oriaService = createMockOriaCoreService();
    const executor = new OriaCoreBotTaskExecutor({ service: oriaService as never });
    const runner = new BotTaskRunnerService(ledger, { oriaCore: executor });

    try {
      const task = await runner.submitAndRun({
        botId: 'engineer',
        backend: 'oriaCore',
        sessionId: 'existing-chat-session',
        prompt: '修复鉴权刷新竞态并补全回归测试',
        tier: 'long-running',
        metadata: {
          profileId: 'engineer',
          custodyMode: true,
          attachmentIds: [VALID_SHA, VALID_SHA_2, 'invalid-id'],
        },
      });

      await vi.waitFor(() => expect(oriaService.submitPrompt).toHaveBeenCalledTimes(1));

      // Shared session: must attach via activateSession instead of opening a blank session
      expect(oriaService.createSession).not.toHaveBeenCalled();
      expect(oriaService.activateSession).toHaveBeenCalledWith(
        expect.any(Number),
        'existing-chat-session',
        { expectedProfile: 'engineer' }
      );
      expect(oriaService.submitPrompt).toHaveBeenCalledWith(
        expect.any(Number),
        expect.objectContaining({
          sessionId: 'existing-chat-session',
          attachmentIds: [VALID_SHA, VALID_SHA_2],
        })
      );

      // Live steering injects directly without interrupting the active session
      const steered = await runner.steerTask(task.id, '顺便检查一下离线降级路径');
      expect(steered.deliveredLive).toBe(true);
      expect(steered.task.resumeHint).toContain('顺便检查一下离线降级路径');
      expect(oriaService.steer).toHaveBeenCalledWith(expect.any(Number), {
        sessionId: 'existing-chat-session',
        text: '顺便检查一下离线降级路径',
      });

      const events = await ledger.getTaskEvents(task.id);
      expect(events.some((event) => event.type === 'task.steered')).toBe(true);

      // Complete cleanly and ensure closeSession only releases the bot owner handle
      oriaService.emitComplete('所有测试已修复并通过');
      await vi.waitFor(async () =>
        expect((await ledger.getTask(task.id))?.status).toBe('completed')
      );
      expect(oriaService.closeSession).toHaveBeenCalledWith(
        expect.any(Number),
        'existing-chat-session'
      );
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it('fails closed when activateSession rejects a cross-profile session mismatch instead of silently creating an empty session', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const oriaService = createMockOriaCoreService();
    oriaService.activateSession.mockRejectedValueOnce(
      new Error('Oria session profile does not match expected owner profile')
    );
    const executor = new OriaCoreBotTaskExecutor({ service: oriaService as never });
    const runner = new BotTaskRunnerService(ledger, { oriaCore: executor });

    try {
      const task = await runner.submitAndRun({
        botId: 'engineer',
        backend: 'oriaCore',
        sessionId: 'chief-session',
        prompt: '不应跨 profile 执行',
        tier: 'long-running',
        budget: { maxRetries: 0 },
        metadata: { profileId: 'engineer', custodyMode: true },
      });

      await vi.waitFor(async () => expect((await ledger.getTask(task.id))?.status).toBe('failed'));
      expect(oriaService.createSession).not.toHaveBeenCalled();
      expect(oriaService.submitPrompt).not.toHaveBeenCalled();
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it('does not duplicate attachmentIds when resuming a paused custody task from checkpoint', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const oriaService = createMockOriaCoreService();
    const executor = new OriaCoreBotTaskExecutor({ service: oriaService as never });
    const runner = new BotTaskRunnerService(ledger, { oriaCore: executor });

    try {
      const task = await runner.submitAndRun({
        botId: 'engineer',
        backend: 'oriaCore',
        sessionId: 'shared-resume-session',
        prompt: '检查附件日志并修复',
        tier: 'long-running',
        metadata: {
          profileId: 'engineer',
          custodyMode: true,
          attachmentIds: [VALID_SHA],
        },
      });
      await vi.waitFor(() => expect(oriaService.submitPrompt).toHaveBeenCalledTimes(1));
      expect(oriaService.submitPrompt.mock.calls[0]?.[1]).toHaveProperty('attachmentIds', [
        VALID_SHA,
      ]);

      await runner.pauseTask(task.id);
      await runner.resumeTask(task.id);
      await vi.waitFor(() => expect(oriaService.submitPrompt).toHaveBeenCalledTimes(2));
      expect(oriaService.submitPrompt.mock.calls[1]?.[1]).not.toHaveProperty('attachmentIds');
      oriaService.emitComplete('恢复后执行完毕');
      await vi.waitFor(async () =>
        expect((await ledger.getTask(task.id))?.status).toBe('completed')
      );
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it('reuses the Bot CLI session key in CliBotTaskExecutor when provided', async () => {
    let capturedSender: { send: (ch: string, value: unknown) => void } | undefined;
    const cliRun = vi.fn(
      async (_input: unknown, sender: { send: (ch: string, value: unknown) => void }) => {
        capturedSender = sender;
        return { ok: true as const, runId: 'cli-run-1' };
      }
    );
    const cliCancel = vi.fn(async () => {
      capturedSender?.send('cli-agent-bot:event', {
        runId: 'cli-run-1',
        sessionKey: 'cli-bot:codex',
        engine: 'codex-cli',
        type: 'done',
      });
      return { ok: true as const };
    });
    const executor = new CliBotTaskExecutor({
      mode: 'codex-cli',
      service: { run: cliRun, cancel: cliCancel },
    });
    const ledger = new BotTaskLedgerService({ rootDir });
    const runner = new BotTaskRunnerService(ledger, { 'codex-cli': executor });

    try {
      await runner.submitAndRun({
        botId: 'codex',
        backend: 'codex-cli',
        sessionId: 'cli-bot:codex',
        prompt: '继续刚才的重构',
        tier: 'long-running',
        metadata: { profileId: 'codex', cliSessionKey: 'cli-bot:codex', custodyMode: true },
      });

      await vi.waitFor(() => expect(cliRun).toHaveBeenCalledTimes(1));
      expect(cliRun.mock.calls[0]?.[0]).toMatchObject({
        sessionKey: 'cli-bot:codex',
        engine: 'codex-cli',
      });
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it('never hangs steerTask when Oria Engine is still warming up and forwards queued guidance at submit', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const statusListeners = new Set<(status: { state: string }) => void>();
    let ready = false;
    const base = createMockOriaCoreService();
    const coldService = {
      ...base,
      getStatus: vi.fn(() => ({ state: ready ? 'ready' : 'starting' })),
      onStatus: vi.fn((cb: (status: { state: string }) => void) => {
        statusListeners.add(cb);
        return () => statusListeners.delete(cb);
      }),
    };
    const executor = new OriaCoreBotTaskExecutor({ service: coldService as never });
    const runner = new BotTaskRunnerService(ledger, { oriaCore: executor });

    try {
      const task = await runner.submitAndRun({
        botId: 'engineer',
        backend: 'oriaCore',
        sessionId: 'cold-boot-session',
        prompt: '排查冷启动连接问题',
        tier: 'overnight',
        metadata: { profileId: 'engineer', custodyMode: true },
      });

      // Steer while engine is still starting — must return immediately without deadlocking on waitForReady!
      const t0 = Date.now();
      const steered = await runner.steerTask(task.id, '优先检查环境变量注入');
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(steered.deliveredLive).toBe(false);
      expect(steered.task.resumeHint).toContain('优先检查环境变量注入');

      // Once engine becomes ready, submitPrompt carries the queued pre-submit guidance.
      ready = true;
      for (const cb of statusListeners) cb({ state: 'ready' });
      await vi.waitFor(() => expect(coldService.submitPrompt).toHaveBeenCalledTimes(1));
      expect(coldService.submitPrompt.mock.calls[0]?.[1]?.text).toContain('优先检查环境变量注入');

      base.emitComplete('完成');
      await vi.waitFor(async () =>
        expect((await ledger.getTask(task.id))?.status).toBe('completed')
      );
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it('clamps abusive budget overrides and classifies stringified POSIX network/timeout codes as retryable', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const high = await ledger.createTask({
      botId: 'engineer',
      backend: 'oriaCore',
      prompt: 'High retries test',
      tier: 'long-running',
      budget: { maxRetries: 999_999 },
    });
    const neg = await ledger.createTask({
      botId: 'engineer',
      backend: 'oriaCore',
      prompt: 'Negative retries test',
      tier: 'long-running',
      budget: { maxRetries: -5 },
    });
    expect(high.budget.maxRetries).toBe(20);
    expect(neg.budget.maxRetries).toBe(5);

    expect(classifyRetryableError(new Error('ETIMEDOUT transient network failure'))).toMatchObject({
      retryable: true,
      reason: 'timeout',
    });
    expect(classifyRetryableError(new Error('read ECONNRESET from gateway'))).toMatchObject({
      retryable: true,
      reason: 'network',
    });
  });

  it('clamps oversized live steer payloads to 8,000 chars and preserves resumeHint without a checkpoint', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const steerSpy = vi.fn(async () => true);
    let resolveRun!: () => void;
    const executor = {
      mode: 'oriaCore' as const,
      start: vi.fn(async (_task, sink) => {
        const done = new Promise<void>((resolve) => {
          resolveRun = resolve;
        });
        void done.then(() =>
          sink.settled({
            status: 'completed',
            summary: 'Done',
            artifacts: [],
            tokenUsage: { input: 1, output: 1, total: 2 },
          })
        );
        return {
          cancel: async () => resolveRun(),
          steer: steerSpy,
        };
      }),
    };
    const runner = new BotTaskRunnerService(ledger, { oriaCore: executor });
    try {
      const created = await runner.submitAndRun({
        botId: 'default',
        backend: 'oriaCore',
        prompt: 'Long running auth fix',
        tier: 'overnight',
      });
      const oversized = 'A'.repeat(12_000);
      const steered = await runner.steerTask(created.id, oversized);
      expect(steered.deliveredLive).toBe(true);
      expect(steerSpy).toHaveBeenCalledWith('A'.repeat(8000));
      expect(steered.task.resumeHint?.length).toBe(8000);
      // Even without a checkpoint, botTaskPrompt retains resumeHint for non-live/CLI resume
      expect(botTaskPrompt({ ...steered.task, checkpoint: undefined })).toContain(
        'Additional steering / resume note:'
      );
      resolveRun();
    } finally {
      await runner.shutdownForRestart();
    }
  });

  it('refuses attaching a shared session whose workspace cwd mismatches the requested task cwd', async () => {
    const ledger = new BotTaskLedgerService({ rootDir });
    const oriaService = createMockOriaCoreService();
    const otherCwd = await mkdtemp(join(tmpdir(), 'bot-custody-other-cwd-'));
    try {
      const mockedService = {
        ...oriaService,
        createSession: vi.fn(
          async (
            _ownerId: number,
            input: { profile?: string; workspaceKind: 'project' | 'projectless'; cwd?: string }
          ) => {
            await oriaService.createSession(_ownerId);
            return {
              sessionId: 'created-session-1',
              profile: input.profile ?? null,
              workspaceKind: input.workspaceKind,
              cwd: input.cwd ?? null,
            };
          }
        ),
        activateSession: vi.fn(
          async (
            _ownerId: number,
            _sessionId: string,
            options?: { expectedProfile?: string | null; expectedCwd?: string | null }
          ) => {
            if (options?.expectedCwd) {
              throw new Error('Oria session workspace does not match expected task cwd');
            }
          }
        ),
      };
      const executor = new OriaCoreBotTaskExecutor({ service: mockedService as never });
      const runner = new BotTaskRunnerService(ledger, { oriaCore: executor });
      try {
        const task = await runner.submitAndRun({
          botId: 'engineer',
          sessionId: 'stale-wrong-cwd-session',
          backend: 'oriaCore',
          prompt: 'Verify cwd isolation',
          tier: 'long-running',
          cwd: otherCwd,
          metadata: { profileId: 'engineer', custodyMode: true },
        });
        await vi.waitFor(() => expect(mockedService.submitPrompt).toHaveBeenCalledTimes(1));
        expect(mockedService.activateSession).toHaveBeenCalledWith(
          expect.any(Number),
          'stale-wrong-cwd-session',
          expect.objectContaining({
            expectedProfile: 'engineer',
            expectedCwd: expect.any(String),
          })
        );
        // Fell through to fresh session in requested cwd rather than attaching mismatched workspace
        expect(mockedService.submitPrompt).toHaveBeenCalledWith(
          expect.any(Number),
          expect.objectContaining({ sessionId: 'created-session-1' })
        );
        oriaService.emitComplete('Isolated cleanly');
        await vi.waitFor(async () => {
          expect((await ledger.getTask(task.id))?.status).toBe('completed');
        });
      } finally {
        await runner.shutdownForRestart();
      }
    } finally {
      await rm(otherCwd, { recursive: true, force: true });
    }
  });
});
