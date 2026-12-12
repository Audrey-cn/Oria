import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAutomationDaemonHandoff } from '../../electron/modules/automations/daemon-handoff';
import type { AutomationItem } from '../../electron/modules/automations/types';

const scheduler = vi.hoisted(() => ({
  userData: '',
  matchingShellGrant: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => scheduler.userData },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('../../electron/modules/agent-bridge', () => ({}));
vi.mock('../../electron/modules/automations/execution', () => ({}));
vi.mock('../../electron/modules/automations/unattended-binding', () => ({}));
vi.mock('../../electron/modules/automations/unattended-service', () => ({
  matchingShellGrant: scheduler.matchingShellGrant,
  unattendedAuthorizationService: {},
  migrateLegacyUnattendedGrants: async () => {},
}));
vi.mock('../../electron/modules/inbox/service', () => ({}));

import {
  automationService,
  configureAutomationDaemonHandoff,
} from '../../electron/modules/automations/service';

const midnight = '2026-12-11T00:00:00.000Z';
const job: AutomationItem = {
  id: 'nightly',
  name: 'Nightly job',
  description: '',
  command: 'node nightly.cjs',
  enabled: true,
  schedule: 'cron',
  cronExpression: '0 0 * * *',
  status: 'pending',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  nextRunAt: midnight,
};

describe('automation daemon handoff', () => {
  it('syncs future schedules and skips only occurrences acknowledged by the daemon', async () => {
    const local = { ...job, id: 'unclaimed' };
    const sync = vi.fn(async () => ['nightly']);
    const handoff = createAutomationDaemonHandoff(
      async () => ({ sync }),
      async () => true
    );
    const owned = await handoff.reconcile([job, local]);
    expect(owned).toEqual(new Set(['nightly']));
    expect(sync).toHaveBeenCalledWith(
      [
        { automationId: 'nightly', revision: job.updatedAt, nextRunAt: midnight },
        { automationId: 'unclaimed', revision: job.updatedAt, nextRunAt: midnight },
      ],
      expect.any(AbortSignal)
    );
  });

  it('leaves jobs local when the resident daemon is absent', async () => {
    const authorize = vi.fn(async () => true);
    const handoff = createAutomationDaemonHandoff(async () => null, authorize);
    expect(await handoff.reconcile([job])).toEqual(new Set());
    expect(authorize).not.toHaveBeenCalled();
  });

  it('excludes unapproved, manual, disabled, running and recovery jobs', async () => {
    const sync = vi.fn(async () => ['unauthorized', 'manual']);
    const authorize = vi.fn(async () => false);
    const handoff = createAutomationDaemonHandoff(async () => ({ sync }), authorize);
    expect(
      await handoff.reconcile([
        { ...job, id: 'unauthorized' },
        { ...job, id: 'manual', schedule: 'manual' },
        { ...job, id: 'disabled', enabled: false },
        { ...job, id: 'running', status: 'running' },
        {
          ...job,
          id: 'recovering',
          runHistory: [
            {
              id: 'old',
              source: 'recovery',
              recoveryPolicy: 'retry-safe',
              status: 'pending',
              startedAt: midnight,
              attempt: 2,
            },
          ],
        },
      ])
    ).toEqual(new Set());
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith([], expect.any(AbortSignal));
  });

  it('holds submitted jobs after an ambiguous failure until ownership is reconciled', async () => {
    const sync = vi.fn(async () => [] as string[]).mockRejectedValueOnce(new Error('receipt lost'));
    const handoff = createAutomationDaemonHandoff(
      async () => ({ sync }),
      async () => true
    );
    expect(await handoff.reconcile([job])).toEqual(new Set(['nightly']));
    expect(await handoff.reconcile([job])).toEqual(new Set());
  });

  it('coalesces overlapping scheduler ticks while a handoff is in progress', async () => {
    const sync = vi.fn(async () => ['nightly']);
    const handoff = createAutomationDaemonHandoff(
      async () => ({ sync }),
      async () => true
    );
    expect(await Promise.all([handoff.reconcile([job]), handoff.reconcile([job])])).toEqual([
      new Set(['nightly']),
      new Set(['nightly']),
    ]);
    expect(sync).toHaveBeenCalledTimes(1);
  });
});

it('routes an acknowledged occurrence through daemon ownership, then falls back through the local scheduler', async () => {
  scheduler.userData = mkdtempSync(join(tmpdir(), 'oria-automation-handoff-'));
  const run = vi.spyOn(automationService, 'run').mockResolvedValue(job);
  const sync = vi.fn(async () => [job.id]);
  const dueAt = '2020-01-01T00:00:00.000Z';
  const findDaemon = vi
    .fn<() => Promise<{ sync: typeof sync } | null>>()
    .mockResolvedValueOnce({ sync })
    .mockResolvedValueOnce(null);
  scheduler.matchingShellGrant.mockResolvedValue({ grant: { id: 'approved' } });
  try {
    writeFileSync(
      join(scheduler.userData, 'automations.json'),
      JSON.stringify({
        automations: [{ ...job, nextRunAt: dueAt }],
      })
    );
    configureAutomationDaemonHandoff(findDaemon);

    await automationService.tick();
    expect(sync).toHaveBeenCalledWith(
      [{ automationId: job.id, revision: job.updatedAt, nextRunAt: dueAt }],
      expect.any(AbortSignal)
    );
    expect(run).not.toHaveBeenCalled();

    await automationService.tick();
    expect(run).toHaveBeenCalledExactlyOnceWith(job.id, 'schedule');
  } finally {
    run.mockRestore();
    rmSync(scheduler.userData, { recursive: true, force: true });
  }
});
