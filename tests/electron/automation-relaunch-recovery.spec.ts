import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { execFile } from 'child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { promisify } from 'util';
import type { AutomationItem, AutomationRegistry } from '../../electron/modules/automations/types';
import type { createAutomationsApi } from '../../electron/preload-api/automations';
import type { createDatabaseApi } from '../../electron/preload-api/database';
import type { createToolApi } from '../../electron/preload-api/tool';
import { launchElectronApp } from './electron-launch';
import { resolvePackagedExecutable } from './packaged-test-gate';

const execFileAsync = promisify(execFile);

type ElectronTestWindow = Window & {
  electronAPI: {
    automations: ReturnType<typeof createAutomationsApi>;
    database: ReturnType<typeof createDatabaseApi>;
    tool: ReturnType<typeof createToolApi>;
  };
};

// Chromium can release its SQLite handles just after Windows signals process exit.
// Only retry the disposable directory removal, never the recovery assertions.
async function removeAutomationProfile(userDataDir: string) {
  await rm(userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}

function readAutomationRegistry(userDataDir: string): AutomationRegistry {
  const registryPath = join(userDataDir, 'automations.json');
  if (!existsSync(registryPath)) return { automations: [] };
  return JSON.parse(readFileSync(registryPath, 'utf8')) as AutomationRegistry;
}

function itemById(userDataDir: string, id: string): AutomationItem | undefined {
  return readAutomationRegistry(userDataDir).automations.find((item) => item.id === id);
}

function forceAutomationDue(userDataDir: string, id: string): void {
  const registryPath = join(userDataDir, 'automations.json');
  const registry = readAutomationRegistry(userDataDir);
  const automation = registry.automations.find((item) => item.id === id);
  if (!automation) throw new Error(`Automation ${id} not found in persisted registry.`);
  automation.nextRunAt = '2000-01-01T00:00:00.000Z';
  writeFileSync(registryPath, JSON.stringify(registry, null, 2), 'utf8');
}

function writeNodeFixture(directory: string, name: string, source: string): string {
  const filePath = join(directory, name);
  writeFileSync(filePath, source, 'utf8');
  if (process.platform === 'win32') {
    // The automation runs in its project workspace. Avoid JSON escaping a cmd.exe argument.
    return `node ./${name}`;
  }
  return `node ${JSON.stringify(filePath)}`;
}

async function createAutomationSession(
  page: Page,
  suffix: string,
  workspaceRoot: string
): Promise<string> {
  const projectId = `automation-${suffix}-project`;
  const sessionId = `automation-${suffix}-session`;
  await page.evaluate(
    async ({ projectId: targetProjectId, sessionId: targetSessionId, workspaceRoot }) => {
      const database = (window as unknown as ElectronTestWindow).electronAPI.database;
      await database.createProject({
        id: targetProjectId,
        name: `Automation ${targetProjectId}`,
        rootPath: workspaceRoot,
        description: 'Electron automation recovery fixture',
      });
      await database.createSession({
        id: targetSessionId,
        title: `Automation ${targetSessionId}`,
        description: '',
        mode: 'agent',
        projectId: targetProjectId,
        workspaceRoot,
        workspaceKind: 'project',
      });
    },
    { projectId, sessionId, workspaceRoot }
  );
  await page.evaluate(async () => {
    await (window as unknown as ElectronTestWindow).electronAPI.tool?.setRunMode('free');
  });
  return sessionId;
}

test('recovers running automation attempts after a real Electron relaunch', async () => {
  const userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-electron-automation-relaunch-'));
  let firstCleanup: (() => Promise<void>) | undefined;
  let secondCleanup: (() => Promise<void>) | undefined;

  try {
    const workspaceRoot = join(userDataDir, 'workspace');
    mkdirSync(workspaceRoot);
    const command = writeNodeFixture(
      workspaceRoot,
      'long-running.mjs',
      'setTimeout(() => {}, 8_000);'
    );
    const first = await launchElectronApp({ userDataDir });
    firstCleanup = first.cleanup;
    const sessionId = await createAutomationSession(first.page, 'relaunch', workspaceRoot);

    const ids = await first.page.evaluate(
      async ({ command, sessionId: targetSessionId }) => {
        const api = (window as unknown as ElectronTestWindow).electronAPI.automations;
        if (!api) throw new Error('Automation API unavailable');
        const needsReview = await api.add({
          name: 'Relaunch needs review',
          command,
          recoveryPolicy: 'needs-review',
        } as Parameters<typeof api.add>[0] & { recoveryPolicy: 'needs-review' });
        const retrySafe = await api.add({
          name: 'Relaunch retry safe',
          command,
          recoveryPolicy: 'retry-safe',
        } as Parameters<typeof api.add>[0] & { recoveryPolicy: 'retry-safe' });
        void api.runNow(needsReview.id, targetSessionId);
        void api.runNow(retrySafe.id, targetSessionId);
        return { needsReviewId: needsReview.id, retrySafeId: retrySafe.id };
      },
      { command, sessionId }
    );

    await expect
      .poll(() => {
        const needsReview = itemById(userDataDir, ids.needsReviewId);
        const retrySafe = itemById(userDataDir, ids.retrySafeId);
        return {
          needsReview: needsReview?.runHistory?.[0]?.status,
          retrySafe: retrySafe?.runHistory?.[0]?.status,
        };
      })
      .toEqual({ needsReview: 'running', retrySafe: 'running' });

    await first.cleanup();
    firstCleanup = undefined;

    const second = await launchElectronApp({ userDataDir });
    secondCleanup = second.cleanup;

    await expect
      .poll(
        () => {
          const needsReview = itemById(userDataDir, ids.needsReviewId);
          const retrySafe = itemById(userDataDir, ids.retrySafeId);
          const needsReviewHistory = needsReview?.runHistory ?? [];
          const retrySafeHistory = retrySafe?.runHistory ?? [];
          return {
            needsReviewStatus: needsReview?.status,
            needsReviewInterrupted: needsReviewHistory.filter((run) => run.status === 'interrupted')
              .length,
            needsReviewRunning: needsReviewHistory.filter((run) => run.status === 'running').length,
            retrySafeInterrupted: retrySafeHistory.filter((run) => run.status === 'interrupted')
              .length,
            retrySafeRecoveryAttempts: retrySafeHistory.filter((run) => run.source === 'recovery')
              .length,
          };
        },
        { timeout: 15_000 }
      )
      .toEqual({
        needsReviewStatus: 'needs-review',
        needsReviewInterrupted: 1,
        needsReviewRunning: 0,
        retrySafeInterrupted: 1,
        retrySafeRecoveryAttempts: 1,
      });
  } finally {
    await secondCleanup?.();
    await firstCleanup?.();
    await removeAutomationProfile(userDataDir);
  }
});

test('recovers running automation attempts after the Electron main process is hard-killed', async () => {
  test.skip(process.platform === 'win32', 'Windows taskkill smoke is tracked separately.');

  const userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-electron-automation-hard-kill-'));
  let activeCleanup: (() => Promise<void>) | undefined;

  try {
    const workspaceRoot = join(userDataDir, 'workspace');
    mkdirSync(workspaceRoot);
    const command = writeNodeFixture(
      workspaceRoot,
      'long-running.mjs',
      'setTimeout(() => {}, 8_000);'
    );
    const first = await launchElectronApp({ userDataDir });
    activeCleanup = first.cleanup;
    const firstClosed = new Promise<void>((resolve) => first.app.once('close', resolve));
    const firstExited = new Promise<void>((resolve) =>
      first.app.process().once('exit', () => resolve())
    );
    const sessionId = await createAutomationSession(first.page, 'hard-kill', workspaceRoot);

    const ids = await first.page.evaluate(
      async ({ command, sessionId: targetSessionId }) => {
        const api = (window as unknown as ElectronTestWindow).electronAPI.automations;
        if (!api) throw new Error('Automation API unavailable');
        const needsReview = await api.add({
          name: 'Hard kill needs review',
          command,
          recoveryPolicy: 'needs-review',
        } as Parameters<typeof api.add>[0] & { recoveryPolicy: 'needs-review' });
        const retrySafe = await api.add({
          name: 'Hard kill retry safe',
          command,
          recoveryPolicy: 'retry-safe',
        } as Parameters<typeof api.add>[0] & { recoveryPolicy: 'retry-safe' });
        void api.runNow(needsReview.id, targetSessionId);
        void api.runNow(retrySafe.id, targetSessionId);
        return { needsReviewId: needsReview.id, retrySafeId: retrySafe.id };
      },
      { command, sessionId }
    );

    await expect
      .poll(() => {
        const needsReview = itemById(userDataDir, ids.needsReviewId);
        const retrySafe = itemById(userDataDir, ids.retrySafeId);
        return {
          needsReview: needsReview?.runHistory?.[0]?.status,
          retrySafe: retrySafe?.runHistory?.[0]?.status,
        };
      })
      .toEqual({ needsReview: 'running', retrySafe: 'running' });

    const mainProcessId = await first.app.evaluate(() => process.pid);
    expect(mainProcessId).toBeGreaterThan(0);
    process.kill(mainProcessId, 'SIGKILL');
    await Promise.all([firstClosed, firstExited]);
    activeCleanup = undefined;

    const second = await launchElectronApp({ userDataDir });
    activeCleanup = second.cleanup;

    await expect
      .poll(
        () => {
          const needsReview = itemById(userDataDir, ids.needsReviewId);
          const retrySafe = itemById(userDataDir, ids.retrySafeId);
          const needsReviewHistory = needsReview?.runHistory ?? [];
          const retrySafeHistory = retrySafe?.runHistory ?? [];
          return {
            needsReviewStatus: needsReview?.status,
            needsReviewInterrupted: needsReviewHistory.filter((run) => run.status === 'interrupted')
              .length,
            needsReviewRunning: needsReviewHistory.filter((run) => run.status === 'running').length,
            retrySafeInterrupted: retrySafeHistory.filter((run) => run.status === 'interrupted')
              .length,
            retrySafeRecoveryAttempts: retrySafeHistory.filter((run) => run.source === 'recovery')
              .length,
          };
        },
        { timeout: 15_000 }
      )
      .toEqual({
        needsReviewStatus: 'needs-review',
        needsReviewInterrupted: 1,
        needsReviewRunning: 0,
        retrySafeInterrupted: 1,
        retrySafeRecoveryAttempts: 1,
      });
  } finally {
    await activeCleanup?.();
    await removeAutomationProfile(userDataDir);
  }
});

test('recovers running automation attempts after Windows taskkill terminates the Electron tree', async () => {
  test.skip(process.platform !== 'win32', 'Windows taskkill smoke requires a Windows host.');

  const userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-electron-automation-taskkill-'));
  const executablePath =
    process.env.NEW_CC_E2E_TASKKILL_PACKAGED === '1' ? resolvePackagedExecutable() : undefined;
  let activeCleanup: (() => Promise<void>) | undefined;

  try {
    const workspaceRoot = join(userDataDir, 'workspace');
    mkdirSync(workspaceRoot);
    const command = writeNodeFixture(
      workspaceRoot,
      'long-running.mjs',
      "import { writeFileSync } from 'node:fs'; writeFileSync('started-' + process.pid, ''); setTimeout(() => {}, 8_000);"
    );
    const first = await launchElectronApp({ userDataDir, executablePath });
    activeCleanup = first.cleanup;
    const firstClosed = new Promise<void>((resolve) => first.app.once('close', resolve));
    const firstExited = new Promise<void>((resolve) =>
      first.app.process().once('exit', () => resolve())
    );
    const sessionId = await createAutomationSession(first.page, 'taskkill', workspaceRoot);

    const ids = await first.page.evaluate(
      async ({ command, sessionId: targetSessionId }) => {
        const api = (window as unknown as ElectronTestWindow).electronAPI.automations;
        if (!api) throw new Error('Automation API unavailable');
        const needsReview = await api.add({
          name: 'Taskkill needs review',
          command,
          recoveryPolicy: 'needs-review',
        } as Parameters<typeof api.add>[0] & { recoveryPolicy: 'needs-review' });
        const retrySafe = await api.add({
          name: 'Taskkill retry safe',
          command,
          recoveryPolicy: 'retry-safe',
        } as Parameters<typeof api.add>[0] & { recoveryPolicy: 'retry-safe' });
        void api.runNow(needsReview.id, targetSessionId);
        void api.runNow(retrySafe.id, targetSessionId);
        return { needsReviewId: needsReview.id, retrySafeId: retrySafe.id };
      },
      { command, sessionId }
    );

    await expect
      .poll(() => {
        const needsReview = itemById(userDataDir, ids.needsReviewId);
        const retrySafe = itemById(userDataDir, ids.retrySafeId);
        return {
          needsReview: needsReview?.runHistory?.[0]?.status,
          retrySafe: retrySafe?.runHistory?.[0]?.status,
        };
      })
      .toEqual({ needsReview: 'running', retrySafe: 'running' });

    // 'running' is persisted before spawn. Wait for both commands to enter
    // their fixture, so the test interrupts real work rather than process setup.
    const workerPids = () =>
      readdirSync(workspaceRoot)
        .filter((name) => /^started-\d+$/.test(name))
        .map((name) => Number(name.slice('started-'.length)));
    await expect.poll(workerPids).toHaveLength(2);
    const { mainProcessId, pids } = await first.app.evaluate(({ app }) => ({
      mainProcessId: process.pid,
      pids: app.getAppMetrics().map(({ pid }) => pid),
    }));
    expect(mainProcessId).toBeGreaterThan(0);
    expect(pids).toContain(mainProcessId);
    pids.push(...workerPids());
    try {
      await execFileAsync('taskkill', ['/PID', String(mainProcessId), '/T', '/F'], {
        windowsHide: true,
      });
    } catch (error) {
      // A short-lived child can disappear between taskkill's snapshot and
      // termination. Accept only "not found" with a successful main PID receipt.
      const failure = error as { code?: number; stdout?: string; stderr?: string };
      const reportedPids = (output = '') =>
        output.split(/\r?\n/).flatMap((line) => {
          const match = /\bPID\s+(\d+)/i.exec(line);
          return match ? [Number(match[1])] : [];
        });
      const missing = reportedPids(failure.stderr);
      if (
        failure.code !== 128 ||
        !reportedPids(failure.stdout).includes(mainProcessId) ||
        !missing.length ||
        missing.includes(mainProcessId)
      ) {
        throw error;
      }
      pids.push(...missing);
    }
    await Promise.all([firstClosed, firstExited]);
    activeCleanup = undefined;
    await expect
      .poll(() =>
        pids.filter((pid) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
            return false;
          }
        })
      )
      .toEqual([]);

    const second = await launchElectronApp({ userDataDir, executablePath });
    activeCleanup = second.cleanup;

    await expect
      .poll(
        () => {
          const needsReview = itemById(userDataDir, ids.needsReviewId);
          const retrySafe = itemById(userDataDir, ids.retrySafeId);
          const needsReviewHistory = needsReview?.runHistory ?? [];
          const retrySafeHistory = retrySafe?.runHistory ?? [];
          return {
            needsReviewStatus: needsReview?.status,
            needsReviewInterrupted: needsReviewHistory.filter((run) => run.status === 'interrupted')
              .length,
            needsReviewRunning: needsReviewHistory.filter((run) => run.status === 'running').length,
            retrySafeInterrupted: retrySafeHistory.filter((run) => run.status === 'interrupted')
              .length,
            retrySafeRecoveryAttempts: retrySafeHistory.filter((run) => run.source === 'recovery')
              .length,
          };
        },
        { timeout: 15_000 }
      )
      .toEqual({
        needsReviewStatus: 'needs-review',
        needsReviewInterrupted: 1,
        needsReviewRunning: 0,
        retrySafeInterrupted: 1,
        retrySafeRecoveryAttempts: 1,
      });
  } finally {
    await activeCleanup?.();
    await removeAutomationProfile(userDataDir);
  }
});

test('runs exactly once across 24 scheduled relaunch cycles with bounded durable history', async () => {
  const cycleCount = 24;
  // Each fresh Electron process has its own 15s scheduler deadline. A single
  // three-minute suite budget can expire even while every cycle meets it.
  const cycleTimeout = 15_000;
  test.setTimeout(60_000 + cycleCount * cycleTimeout);
  const userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-electron-automation-soak-'));
  let activeCleanup: (() => Promise<void>) | undefined;

  try {
    const workspaceRoot = join(userDataDir, 'workspace');
    mkdirSync(workspaceRoot);
    const command = writeNodeFixture(
      workspaceRoot,
      'scheduler-soak.mjs',
      "console.log('SCHEDULER-SOAK');"
    );
    const setup = await launchElectronApp({ userDataDir });
    activeCleanup = setup.cleanup;
    const sessionId = await createAutomationSession(setup.page, 'soak', workspaceRoot);
    const runModeAcknowledgement = await setup.page.evaluate(async () => {
      return (window as unknown as ElectronTestWindow).electronAPI.tool?.setRunMode('standard');
    });
    expect(runModeAcknowledgement).toMatchObject({
      runMode: 'standard',
      policyVersion: expect.any(String),
    });
    const setupAcknowledgement = await setup.page.evaluate(
      async ({ command: targetCommand, sessionId: targetSessionId }) => {
        const api = (window as unknown as ElectronTestWindow).electronAPI.automations;
        if (!api) throw new Error('Automation API unavailable');
        const automation = await api.add({
          name: 'Scheduled relaunch soak',
          command: targetCommand,
          schedule: 'interval',
          intervalMinutes: 1,
          recoveryPolicy: 'needs-review',
        });
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const preview = await api.previewUnattended({
          automationId: automation.id,
          sessionId: targetSessionId,
          capability: 'shell',
          expiresAt,
        });
        const grant = await api.grantUnattended({ previewId: preview.previewId, expiresAt });
        const enabled = await api.setEnabled(automation.id, true);
        return { automation, preview, grant, enabled };
      },
      { command, sessionId }
    );
    const automationId = setupAcknowledgement.automation.id;
    expect(setupAcknowledgement.preview).toMatchObject({
      automationId,
      sessionId,
      capability: 'shell',
    });
    expect(setupAcknowledgement.grant).toMatchObject({
      automationId,
      sessionId,
      capability: 'shell',
      active: true,
    });
    expect(setupAcknowledgement.enabled).toMatchObject({ id: automationId, enabled: true });
    await setup.cleanup();
    activeCleanup = undefined;

    for (let cycle = 1; cycle <= cycleCount; cycle += 1) {
      forceAutomationDue(userDataDir, automationId);
      const launched = await launchElectronApp({ userDataDir });
      activeCleanup = launched.cleanup;

      if (cycle === 1) {
        const reloadedGrants = await launched.page.evaluate(
          async ({ sessionId: targetSessionId, automationId: targetAutomationId }) => {
            const api = (window as unknown as ElectronTestWindow).electronAPI.automations;
            if (!api) throw new Error('Automation API unavailable');
            return api.listUnattendedGrants(targetSessionId, targetAutomationId);
          },
          { sessionId, automationId }
        );
        expect(reloadedGrants).toHaveLength(1);
        expect(reloadedGrants[0]).toMatchObject({
          automationId,
          sessionId,
          capability: 'shell',
          active: true,
        });
      }

      await expect
        .poll(
          () => {
            const automation = itemById(userDataDir, automationId);
            const latest = automation?.runHistory?.[0];
            if (latest?.status === 'error') {
              throw new Error(latest.error || 'Scheduled automation failed without an error.');
            }
            return {
              attempt: latest?.attempt,
              source: latest?.source,
              status: latest?.status,
              output: latest?.output?.trim(),
              activeRuns: (automation?.runHistory ?? []).filter(
                (run) => run.status === 'pending' || run.status === 'running'
              ).length,
            };
          },
          { timeout: cycleTimeout }
        )
        .toEqual({
          attempt: cycle,
          source: 'schedule',
          status: 'success',
          output: 'SCHEDULER-SOAK',
          activeRuns: 0,
        });

      await launched.cleanup();
      activeCleanup = undefined;
    }

    const finalAutomation = itemById(userDataDir, automationId);
    const history = finalAutomation?.runHistory ?? [];
    expect(finalAutomation?.status).toBe('success');
    expect(history).toHaveLength(20);
    expect(history.map((run) => run.attempt)).toEqual(
      Array.from({ length: 20 }, (_, index) => cycleCount - index)
    );
    expect(new Set(history.map((run) => run.id)).size).toBe(20);
    expect(history.every((run) => run.source === 'schedule' && run.status === 'success')).toBe(
      true
    );
  } finally {
    await activeCleanup?.();
    await removeAutomationProfile(userDataDir);
  }
});
