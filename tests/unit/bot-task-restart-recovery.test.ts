import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotTaskLedgerService, type BotTaskRecord } from '../../electron/modules/bot-task-ledger';
import {
  BotTaskRunnerService,
  probeOriaCoreAdmission,
} from '../../electron/modules/bot-task-runner';

const input = {
  botId: 'default',
  backend: 'oriaCore' as const,
  prompt: 'Rebuild the report overnight',
  tier: 'overnight' as const,
};

describe('overnight restart recovery with a recorded admission', () => {
  let rootDir: string;
  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'bot-restart-recovery-'));
  });
  afterEach(() => rm(rootDir, { recursive: true, force: true }));

  async function gracefullyShutDownWithAdmission() {
    const before = new BotTaskLedgerService({ rootDir });
    const task = await before.createTask(input);
    await before.transitionTask(task.id, 'running');
    await before.bindSession(task.id, 'session-1', 'adm-1');
    // The graceful shutdown path of the runner: overnight tasks become `retrying`.
    await before.transitionTask(task.id, 'retrying', {
      reason: 'interrupted_by_restart',
      resumeReason: 'interrupted_by_restart',
    });
    return task.id;
  }

  it('pauses (never replays) when nothing can verify the admission', async () => {
    const id = await gracefullyShutDownWithAdmission();
    const after = new BotTaskLedgerService({ rootDir });
    const report = await after.recoverOnStartup();
    expect(report.resumable).toEqual([]);
    expect(report.paused.map((task) => task.id)).toEqual([id]);
    expect(report.paused[0]).toMatchObject({
      status: 'paused',
      resumeReason: 'interrupted_by_restart',
    });
    expect(report.paused[0].resumeHint).toMatch(/Could not verify native receipt/);
    expect(report.paused[0].resumeHint).toMatch(/Continue/);
  });

  it('keeps pausing when the probe cannot tell or throws', async () => {
    for (const probeAdmission of [
      async () => null,
      async () => Promise.reject(new Error('down')),
    ]) {
      const id = await gracefullyShutDownWithAdmission();
      const report = await new BotTaskLedgerService({ rootDir }).recoverOnStartup({
        probeAdmission,
      });
      expect(report.paused.map((task) => task.id)).toContain(id);
      await new BotTaskLedgerService({ rootDir }).transitionTask(id, 'cancelled');
    }
  });

  it('settles a task the native runtime proves finished, without re-running it', async () => {
    const id = await gracefullyShutDownWithAdmission();
    const probeAdmission = vi.fn(async (task: BotTaskRecord) => ({
      admissionId: String(task.metadata?.admissionId),
      status: 'completed' as const,
    }));
    const after = new BotTaskLedgerService({ rootDir });
    const report = await after.recoverOnStartup({ probeAdmission });
    expect(report.resumable).toEqual([]);
    expect(report.paused).toEqual([]);
    const settled = await after.getTask(id);
    expect(settled).toMatchObject({ status: 'completed' });
    expect(settled?.delivery?.summary).toMatch(/not re-run|finished/);
    expect(settled?.delivery?.acknowledgedAt).toBeNull();
    // Idempotent: a second start does not probe or change a terminal task.
    await after.recoverOnStartup({ probeAdmission });
    expect(probeAdmission).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['still running natively', { status: 'running' as const }],
    ['failed natively', { status: 'failed' as const, error: 'boom' }],
    ['not found', { status: 'not_found' as const }],
    ['unknown', { status: 'unknown' as const }],
  ])('pauses when the receipt says %s', async (_label, receipt) => {
    const id = await gracefullyShutDownWithAdmission();
    const report = await new BotTaskLedgerService({ rootDir }).recoverOnStartup({
      probeAdmission: async () => ({ admissionId: 'adm-1', ...receipt }),
    });
    expect(report.paused.map((task) => task.id)).toEqual([id]);
  });

  it('still auto-resumes an overnight task that was never admitted', async () => {
    const before = new BotTaskLedgerService({ rootDir });
    const task = await before.createTask(input);
    await before.transitionTask(task.id, 'running');
    const probeAdmission = vi.fn(async () => null);
    const report = await new BotTaskLedgerService({ rootDir }).recoverOnStartup({
      probeAdmission,
    });
    expect(report.resumable.map((item) => item.id)).toEqual([task.id]);
    expect(probeAdmission).not.toHaveBeenCalled();
  });

  it('the runner passes its probe to startup recovery', async () => {
    const id = await gracefullyShutDownWithAdmission();
    const ledger = new BotTaskLedgerService({ rootDir });
    const probeAdmission = vi.fn(async () => ({
      admissionId: 'adm-1',
      status: 'completed' as const,
    }));
    const runner = new BotTaskRunnerService(ledger, {}, { probeAdmission });
    await runner.start();
    try {
      expect((await ledger.getTask(id))?.status).toBe('completed');
    } finally {
      await runner.shutdownForRestart();
    }
  });
});

describe('probeOriaCoreAdmission', () => {
  const task = {
    id: 't',
    botId: 'default',
    backend: 'oriaCore',
    sessionId: 'session-1',
    metadata: { admissionId: 'adm-1' },
  } as unknown as BotTaskRecord;
  const service = (receipt: unknown) => ({
    activateSession: vi.fn(async () => undefined),
    getPromptReceipt: vi.fn(async () => receipt as never),
    closeSession: vi.fn(async () => undefined),
  });

  it('maps only an exact admission match', async () => {
    expect(
      await probeOriaCoreAdmission(
        service({
          submissionId: 's',
          admissionId: 'adm-1',
          status: 'terminal',
          outcome: 'completed',
        }),
        task
      )
    ).toEqual({ admissionId: 'adm-1', status: 'completed' });
    expect(
      await probeOriaCoreAdmission(
        service({
          submissionId: 's',
          admissionId: 'other',
          status: 'terminal',
          outcome: 'completed',
        }),
        task
      )
    ).toBeNull();
    expect(
      await probeOriaCoreAdmission(
        service({ submissionId: 's', admissionId: 'adm-1', status: 'unknown' }),
        task
      )
    ).toBeNull();
    expect(
      await probeOriaCoreAdmission(
        service({
          submissionId: 's',
          admissionId: 'adm-1',
          status: 'terminal',
          outcome: 'interrupted',
        }),
        task
      )
    ).toMatchObject({ status: 'failed' });
    expect(await probeOriaCoreAdmission(service(null), task)).toBeNull();
  });

  it('leaves a natively running session open and closes the rest', async () => {
    const running = service({ submissionId: 's', admissionId: 'adm-1', status: 'started' });
    expect(await probeOriaCoreAdmission(running, task)).toEqual({
      admissionId: 'adm-1',
      status: 'running',
    });
    expect(running.closeSession).not.toHaveBeenCalled();
    const done = service({
      submissionId: 's',
      admissionId: 'adm-1',
      status: 'terminal',
      outcome: 'completed',
    });
    await probeOriaCoreAdmission(done, task);
    expect(done.closeSession).toHaveBeenCalled();
  });

  it('answers null on engine errors and timeouts', async () => {
    const broken = service(null);
    broken.activateSession.mockRejectedValue(new Error('gone'));
    expect(await probeOriaCoreAdmission(broken, task)).toBeNull();
    const hung = service(null);
    hung.activateSession.mockReturnValue(new Promise(() => undefined));
    expect(await probeOriaCoreAdmission(hung, task, 20)).toBeNull();
    expect(
      await probeOriaCoreAdmission(service(null), {
        ...task,
        backend: 'codex-cli',
      } as BotTaskRecord)
    ).toBeNull();
  });
});
