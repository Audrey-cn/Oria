import { randomUUID } from 'node:crypto';
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotTaskLedgerService, type BotTaskRecord } from '../../electron/modules/bot-task-ledger';
import {
  BotTaskRunnerService,
  probeOriaCoreAdmission,
} from '../../electron/modules/bot-task-runner';
import { OriaCoreBotTaskExecutor } from '../../electron/modules/bot-task-runner/oria-core-adapter';
import { CliBotTaskExecutor } from '../../electron/modules/bot-task-runner/cli-adapter';
import { RoutedBotTaskExecutor } from '../../electron/modules/bot-task-runner/routing-adapter';
import type {
  CliAgentBotService,
  CliAgentBotSender,
} from '../../electron/modules/cli-agent-bot/service';
import type { BotCliRunInput } from '../../electron/modules/cli-agent-bot/types';
import { withOriaCorePromptAttachments } from '../../electron/modules/oria-engine/prompt-attachments';
import type {
  OriaCoreHostEvent,
  OriaCorePromptReceipt,
} from '../../electron/modules/oria-engine/service-types';

let rootDir: string;
vi.mock('../../electron/modules/attachments/service', () => ({
  isLocalAttachmentId: () => true,
  getLocalAttachmentStore: () => ({ get: async () => null, getBytes: async () => null }),
}));
const attachment = 'sha256:' + 'f'.repeat(64);
const input = {
  botId: 'default',
  backend: 'oriaCore' as const,
  prompt: 'Review this report',
  tier: 'overnight' as const,
  metadata: { submissionId: randomUUID(), attachmentIds: [attachment], profileId: null },
};
const ledgers: BotTaskLedgerService[] = [];
const runners: BotTaskRunnerService[] = [];

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'bot-delivery-'));
});
afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.shutdownForRestart();
  for (const ledger of ledgers.splice(0)) ledger.dispose();
  await rm(rootDir, { recursive: true, force: true });
});

function ledgerAtRoot(directory = rootDir) {
  const ledger = new BotTaskLedgerService({
    rootDir: directory,
    config: { backoff: { baseMs: 5, maxMs: 5, jitter: 0 } },
  });
  ledgers.push(ledger);
  return ledger;
}

// Opening another ledger would run startup cleanup in the active writer's directory.
async function readDispatchedTask(directory = rootDir) {
  const { tasks } = JSON.parse(await readFile(join(directory, 'tasks.json'), 'utf8')) as {
    tasks: Record<string, BotTaskRecord>;
  };
  return Object.values(tasks)[0];
}

type Submit = { submissionId: string; sessionId: string; text: string; attachmentIds?: string[] };
function harness() {
  const listeners = new Set<(event: OriaCoreHostEvent) => void>();
  const emit = (type: string) => {
    for (const cb of listeners)
      cb({
        ownerId: -98,
        session_id: 'session',
        receivedAt: 0,
        type,
        payload: { status: 'reconnecting' },
      } as OriaCoreHostEvent);
  };
  const service = {
    getStatus: () => ({ state: 'ready' }),
    onEvent: (cb: (event: OriaCoreHostEvent) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    createSession: vi.fn(async () => ({ sessionId: 'session' })),
    activateSession: vi.fn(async () => undefined),
    interrupt: async () => {
      emit('turn.interrupted');
      return { accepted: true };
    },
    submitPrompt: vi.fn(
      async (
        _owner: number,
        _args: Submit
      ): Promise<{ accepted: true; admissionId: string; receipt?: unknown }> => ({
        accepted: true,
        admissionId: 'adm',
      })
    ),
    getPromptReceipt: vi.fn(
      async (
        _owner: number,
        _args: { sessionId: string; submissionId?: string }
      ): Promise<OriaCorePromptReceipt | null> => null
    ),
    steer: vi.fn(async () => ({ accepted: false })),
  };
  const ledger = ledgerAtRoot();
  const executor = new OriaCoreBotTaskExecutor({ service: service as never, ownerId: -98 });
  const runner = new BotTaskRunnerService(
    ledger,
    { oriaCore: executor },
    { pollIntervalMs: 10, probeAdmission: (task) => probeOriaCoreAdmission(service as never, task) }
  );
  runners.push(runner);
  return { ledger, runner, service, emit };
}

async function strand() {
  const ledger = ledgerAtRoot();
  const task = await ledger.createTask(input);
  await ledger.transitionTask(task.id, 'running');
  await ledger.bindSession(task.id, 'session');
  const prompt = await ledger.prepareNativePrompt(task.id, 'session', 'Original input', [
    attachment,
  ]);
  return { task, prompt, ledger };
}

describe('Bot delivery identity and restart recovery', () => {
  it('persists an independent input ID before submission and pauses a disconnected turn even with retries left', async () => {
    const { ledger, runner, service, emit } = harness();
    let beforeSubmit;
    service.submitPrompt.mockImplementationOnce(async () => {
      beforeSubmit = (await readDispatchedTask()).nativePrompt;
      return { accepted: true, admissionId: 'adm' };
    });
    const task = await runner.submitAndRun(input);
    await vi.waitFor(async () =>
      expect((await ledger.getTask(task.id))?.nativePrompt?.state).toBe('accepted')
    );
    const { submissionId } = service.submitPrompt.mock.calls[0][1];
    expect(submissionId).toBeTruthy();
    expect(submissionId).not.toBe(input.metadata.submissionId);
    expect(beforeSubmit).toMatchObject({ state: 'pending', submissionId, sessionId: 'session' });
    service.getPromptReceipt.mockResolvedValue({
      submissionId,
      admissionId: 'adm',
      status: 'started',
    });
    emit('host.runtime-exit');
    await vi.waitFor(async () => expect((await ledger.getTask(task.id))?.status).toBe('paused'));
    expect(service.getPromptReceipt).toHaveBeenCalledWith(expect.any(Number), {
      sessionId: 'session',
      submissionId,
    });
    expect(service.submitPrompt).toHaveBeenCalledTimes(1);
    expect((await ledger.getTask(task.id))?.resumeHint).toMatch(/Continue/);
  });

  it.each(['finished', 'other-input', 'missing', 'unknown', 'rejected', 'absent'] as const)(
    'recovers a missing submit ACK using the exact input (%s)',
    async (mode) => {
      const { task, prompt } = await strand();
      const { ledger, runner, service } = harness();
      const submissionId = prompt.submissionId;
      const receipt: OriaCorePromptReceipt | null =
        mode === 'missing'
          ? null
          : mode === 'absent'
            ? { submissionId, status: 'absent' }
            : {
                submissionId: mode === 'other-input' ? randomUUID() : submissionId,
                admissionId: 'adm',
                status: mode === 'unknown' ? 'unknown' : 'terminal',
                outcome: mode === 'rejected' ? 'rejected' : 'completed',
              };
      service.getPromptReceipt.mockResolvedValue(receipt);
      await runner.start();
      expect(service.getPromptReceipt).toHaveBeenCalledWith(expect.any(Number), {
        sessionId: 'session',
        submissionId,
      });
      if (mode === 'absent') {
        await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(1));
        expect(service.submitPrompt.mock.calls[0][1]).toEqual({
          submissionId,
          sessionId: 'session',
          text: 'Original input',
          attachmentIds: [attachment],
        });
      } else {
        expect((await ledger.getTask(task.id))?.status).toBe(
          mode === 'finished' ? 'completed' : 'paused'
        );
        expect(service.submitPrompt).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['unknown', 'started'] as const)(
    'Continue after %s excludes old attachments and frozen guidance but preserves unsent notes',
    async (mode) => {
      const before = ledgerAtRoot();
      const task = await before.createTask(input);
      await before.transitionTask(task.id, 'running');
      await before.bindSession(task.id, 'session');
      await before.recordSteer(task.id, 'Included before send');
      const old = await before.prepareNativePrompt(task.id, 'session', task.prompt, [attachment]);
      expect(old.text).toContain('Included before send');
      await before.recordSteer(task.id, 'Later unsent note');
      const { ledger, runner, service } = harness();
      if (mode === 'started')
        service.getPromptReceipt.mockResolvedValue({
          submissionId: old.submissionId,
          admissionId: 'adm',
          status: 'started',
        });
      await runner.start();
      const paused = await ledger.getTask(task.id);
      expect(paused?.status).toBe('paused');
      expect(paused?.resumeHint).toMatch(/attachments and previous guidance/);
      expect(service.submitPrompt).not.toHaveBeenCalled();
      await runner.resumeTask(task.id);
      await vi.waitFor(async () =>
        expect((await ledger.getTask(task.id))?.nativePrompt?.state).toBe('accepted')
      );
      const continued = service.submitPrompt.mock.calls[0][1];
      expect(continued.submissionId).not.toBe(old.submissionId);
      expect(continued.attachmentIds).toBeUndefined();
      expect(continued.text).not.toContain('Included before send');
      expect(continued.text.match(/Later unsent note/g)).toHaveLength(1);
      expect(
        (await ledger.getTaskEvents(task.id))
          .filter((event) => event.type === 'task.steered')
          .map((event) => event.data?.text)
      ).toEqual(['Included before send', 'Later unsent note']);
      await runner.pauseTask(task.id);
      await runner.resumeTask(task.id);
      await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(2));
      expect(service.submitPrompt.mock.calls[1][1].text).not.toContain('Later unsent note');
    }
  );
  it('does not treat lookalike remote error text as evidence of a local attachment failure', async () => {
    const { runner, ledger, service } = harness();
    service.submitPrompt.mockRejectedValueOnce(
      new Error('A selected attachment is unavailable. Select it again.')
    );
    const task = await runner.submitAndRun(input);
    await vi.waitFor(async () => expect((await ledger.getTask(task.id))?.status).toBe('paused'));
    expect(service.getPromptReceipt).toHaveBeenCalledTimes(1);
    await runner.resumeTask(task.id);
    await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(2));
    expect(service.submitPrompt.mock.calls[1][1].attachmentIds).toBeUndefined();
  });
  it('does not trust a stale negative on the next restart', async () => {
    const { task, prompt, ledger } = await strand();
    await ledger.recoverOnStartup({
      probeAdmission: async () => ({ submissionId: prompt.submissionId, status: 'absent' }),
    });
    const after = ledgerAtRoot();
    await after.recoverOnStartup({ probeAdmission: async () => null });
    expect((await after.getTask(task.id))?.status).toBe('paused');
  });
  it.each(['unknown', 'cancelled', 'other-input'] as const)(
    'discards a stale negative on a live recovery (%s)',
    async (mode) => {
      const { task, prompt, ledger } = await strand();
      await ledger.recoverOnStartup({
        probeAdmission: async () => ({ submissionId: prompt.submissionId, status: 'absent' }),
      });
      await ledger.transitionTask(task.id, 'running');
      if (mode === 'cancelled') await ledger.transitionTask(task.id, 'cancelled');
      const receipt =
        mode === 'unknown'
          ? null
          : {
              submissionId: mode === 'other-input' ? randomUUID() : prompt.submissionId,
              status: 'absent' as const,
            };
      const after = await ledger.recoverNativeFailure(
        task.id,
        receipt,
        new Error('connection reset')
      );
      expect(after.status).toBe(mode === 'cancelled' ? 'cancelled' : 'paused');
      expect(after.retryCount).toBe(0);
    }
  );
  it('pauses legacy running tasks without enough evidence to decide if a prompt was submitted', async () => {
    const { task } = await strand();
    const path = join(rootDir, 'tasks.json');
    const old = JSON.parse(await readFile(path, 'utf8'));
    delete old.tasks[task.id].nativePrompt;
    await writeFile(path, JSON.stringify(old));
    const { ledger, runner, service } = harness();
    await runner.start();
    expect((await ledger.getTask(task.id))?.status).toBe('paused');
    expect(service.getPromptReceipt).not.toHaveBeenCalled();
    expect(service.submitPrompt).not.toHaveBeenCalled();
  });
  it('retries only a proven absence with identical input and accepts an immediate terminal acknowledgement', async () => {
    const { ledger, runner, service } = harness();
    service.submitPrompt
      .mockRejectedValueOnce(new Error('ORIA_CORE_ADMISSION_UNKNOWN'))
      .mockResolvedValueOnce({
        accepted: true,
        admissionId: 'adm',
        receipt: { status: 'terminal', outcome: 'completed' },
      });
    service.getPromptReceipt.mockImplementation(async (_owner, request) => ({
      submissionId: request.submissionId!,
      status: 'absent',
    }));
    // Subscribe before dispatch so an immediate receipt cannot race the durable delivery event.
    const delivered: string[] = [];
    const unsubscribe = ledger.subscribe(({ event }) => {
      if (event.type === 'task.delivered') delivered.push(event.taskId);
    });
    try {
      const task = await runner.submitAndRun(input);
      await vi.waitFor(() => expect(delivered).toContain(task.id), { timeout: 4_000 });
      expect((await ledger.getTask(task.id))?.status).toBe('completed');
      expect(service.submitPrompt).toHaveBeenCalledTimes(2);
      expect(service.submitPrompt.mock.calls[0][1]).toEqual(service.submitPrompt.mock.calls[1][1]);
    } finally {
      unsubscribe();
    }
  });

  it('retains initial attachments when session creation failed before dispatch', async () => {
    const { runner, service } = harness();
    service.createSession.mockRejectedValueOnce(
      Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
    );
    await runner.submitAndRun(input);
    await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(1));
    expect(service.createSession).toHaveBeenCalledTimes(2);
    expect(service.submitPrompt.mock.calls[0][1].attachmentIds).toEqual([attachment]);
  });
  it('does not dispatch a text-only prompt when the original attachment is unavailable after a retry', async () => {
    const { runner, service, ledger } = harness();
    const dispatch = vi.fn(async () => ({ accepted: true as const, admissionId: 'adm' }));
    service.createSession.mockRejectedValueOnce(new Error('connection reset'));
    service.submitPrompt.mockImplementation(async (_owner, args) =>
      withOriaCorePromptAttachments(args.attachmentIds ?? [], undefined, null, dispatch)
    );
    const task = await runner.submitAndRun(input);
    await vi.waitFor(async () => expect((await ledger.getTask(task.id))?.status).toBe('paused'));
    expect(service.submitPrompt.mock.calls[0][1].attachmentIds).toEqual([attachment]);
    expect((await ledger.getTask(task.id))?.lastError?.message).toMatch(
      /attachment is unavailable/
    );
    expect((await ledger.getTask(task.id))?.resumeReason).toBe('attachment_unavailable');
    expect((await ledger.getTask(task.id))?.resumeHint).toContain('Restore the attachment');
    expect(service.getPromptReceipt).not.toHaveBeenCalled();
    await runner.resumeTask(task.id);
    await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(2));
    expect(service.submitPrompt.mock.calls[1][1].attachmentIds).toEqual([attachment]);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('does not replay live steering acknowledged during a pause and resume', async () => {
    const { runner, service, ledger } = harness();
    let acknowledge!: (value: { accepted: boolean }) => void;
    service.steer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        })
    );
    const task = await runner.submitAndRun(input);
    await vi.waitFor(async () =>
      expect((await ledger.getTask(task.id))?.nativePrompt?.state).toBe('accepted')
    );
    const steering = runner.steerTask(task.id, 'Late live note');
    await vi.waitFor(() => expect(service.steer).toHaveBeenCalledTimes(1));
    await runner.pauseTask(task.id);
    await runner.resumeTask(task.id);
    acknowledge({ accepted: true });
    expect((await steering).deliveredLive).toBe(true);
    await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(2));
    expect(service.submitPrompt.mock.calls[1][1].text).not.toContain('Late live note');
  });

  it('carries only undelivered steering across pause and consumes it once', async () => {
    const { runner, service, ledger } = harness();
    const task = await runner.submitAndRun(input);
    const submitted = async (count: number) =>
      vi.waitFor(async () => {
        expect(service.submitPrompt).toHaveBeenCalledTimes(count);
        expect((await ledger.getTask(task.id))?.nativePrompt?.state).toBe('accepted');
      });
    await submitted(1);
    service.steer.mockResolvedValueOnce({ accepted: true });
    expect((await runner.steerTask(task.id, 'Already delivered')).deliveredLive).toBe(true);
    expect((await runner.steerTask(task.id, 'Check only B')).deliveredLive).toBe(false);
    await runner.pauseTask(task.id);
    await runner.resumeTask(task.id);
    await submitted(2);
    const resumed = service.submitPrompt.mock.calls[1][1];
    expect(resumed.text).not.toContain('Already delivered');
    expect(resumed.text.match(/Check only B/g)).toHaveLength(1);
    expect(resumed.submissionId).not.toBe(service.submitPrompt.mock.calls[0][1].submissionId);
    expect(resumed.attachmentIds).toBeUndefined();
    await runner.pauseTask(task.id);
    await runner.resumeTask(task.id);
    await submitted(3);
    expect(service.submitPrompt.mock.calls[2][1].text).not.toContain('Check only B');
  });
});

const cliBackends = ['oriaCore', 'codex-cli', 'claude-code', 'worktree'] as const;
function cliHarness(backend: (typeof cliBackends)[number]) {
  const cli = {
    resolveTaskRoute: () => ({ engine: 'grok-cli' as const, model: 'api:xai/grok-4' as const }),
    run: vi
      .fn<
        (input: BotCliRunInput, sender: CliAgentBotSender) => ReturnType<CliAgentBotService['run']>
      >()
      .mockResolvedValue({ ok: true, runId: 'cli-1' }),
    stop: vi.fn(async () => {}),
    cancel: vi.fn(),
  };
  const core = { start: vi.fn(async () => ({ cancel: async () => {} })) };
  const ledger = ledgerAtRoot();
  const executor =
    backend === 'oriaCore'
      ? new RoutedBotTaskExecutor(core, cli)
      : new CliBotTaskExecutor({ service: cli, mode: backend });
  const runner = new BotTaskRunnerService(ledger, { [backend]: executor }, { pollIntervalMs: 10 });
  runners.push(runner);
  const request = {
    ...input,
    backend,
    metadata: { profileId: null, permissionMode: 'workspace-write' },
  };
  return { ledger, runner, cli, core, request };
}

describe('CLI task delivery without a durable receipt', () => {
  it.each(cliBackends)(
    'records %s dispatch before run and pauses a crash snapshot',
    async (backend) => {
      const { runner, cli, request } = cliHarness(backend);
      const snapshot = await mkdtemp(join(rootDir, 'crash-'));
      let atLaunch: string | undefined;
      cli.run.mockImplementationOnce(async () => {
        // Capture the committed files before the CLI response starts binding the live session.
        await copyFile(join(rootDir, 'tasks.json'), join(snapshot, 'tasks.json'));
        await cp(join(rootDir, 'events'), join(snapshot, 'events'), { recursive: true });
        atLaunch = (await readDispatchedTask(snapshot)).cliDispatch?.id;
        return { ok: true, runId: 'cli-1' };
      });
      const task = await runner.submitAndRun(request);
      await vi.waitFor(() => expect(atLaunch).toBeTruthy());
      const after = ledgerAtRoot(snapshot);
      const probeAdmission = vi.fn(async () => null);
      await after.recoverOnStartup({ probeAdmission });
      expect(await after.getTask(task.id)).toMatchObject({
        status: 'paused',
        resumeReason: 'cli_unconfirmed',
        retryCount: 0,
        cliDispatch: { id: atLaunch },
      });
      expect(probeAdmission).not.toHaveBeenCalled();
      expect(cli.run).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['oriaCore', 'codex-cli'] as const)(
    'pauses %s after CLI output and carries only later guidance on Continue',
    async (backend) => {
      const { runner, ledger, cli, core, request } = cliHarness(backend);
      const task = await ledger.createTask(request);
      await ledger.recordSteer(task.id, 'Use file A');
      await runner.start();
      await vi.waitFor(() => expect(cli.run).toHaveBeenCalledTimes(1));
      const [args, sender] = cli.run.mock.calls[0];
      expect(args.prompt.match(/Use file A/g)).toHaveLength(1);
      await runner.steerTask(task.id, 'Then read B');
      const event = { engine: args.engine, sessionKey: args.sessionKey, runId: 'cli-1' };
      sender.send('cli-agent-bot:event', { ...event, type: 'delta', text: 'working' });
      sender.send('cli-agent-bot:event', { ...event, type: 'error', error: 'connection reset' });
      await vi.waitFor(async () =>
        expect(await ledger.getTask(task.id)).toMatchObject({ status: 'paused', retryCount: 0 })
      );
      expect(core.start).not.toHaveBeenCalled();
      expect(cli.run).toHaveBeenCalledTimes(1);
      await runner.resumeTask(task.id);
      await vi.waitFor(() => expect(cli.run).toHaveBeenCalledTimes(2));
      const prompt = cli.run.mock.calls[1][0].prompt;
      expect(prompt).not.toContain('Use file A');
      expect(prompt.match(/Then read B/g)).toHaveLength(1);
    }
  );

  it('falls back to Core only on a confirmed pre-launch refusal', async () => {
    const { runner, cli, ledger, core, request } = cliHarness('oriaCore');
    cli.run.mockResolvedValueOnce({ ok: false, error: 'missing binary' });
    const task = await runner.submitAndRun(request);
    await vi.waitFor(() => expect(core.start).toHaveBeenCalledOnce());
    expect((await ledger.getTask(task.id))?.cliDispatch).toBeNull();
  });

  it('does not fall back when stdin fails after spawning the CLI', async () => {
    const { runner, cli, ledger, core, request } = cliHarness('oriaCore');
    cli.run.mockResolvedValueOnce({ ok: false, error: 'stdin closed', mayHaveStarted: true });
    const task = await runner.submitAndRun(request);
    await vi.waitFor(async () => expect((await ledger.getTask(task.id))?.status).toBe('paused'));
    expect(core.start).not.toHaveBeenCalled();
    expect(cli.run).toHaveBeenCalledOnce();
  });

  it('refuses text-only CLI execution before dropping native attachments', async () => {
    const { runner, cli, ledger, core } = cliHarness('oriaCore');
    const task = await runner.submitAndRun(input);
    await vi.waitFor(async () =>
      expect((await ledger.getTask(task.id))?.lastError?.message).toContain('attachments')
    );
    expect(core.start).not.toHaveBeenCalled();
    expect(cli.run).not.toHaveBeenCalled();
  });
});
