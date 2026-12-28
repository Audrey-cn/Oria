import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  launchPackagedRenderer,
  stopIsolatedStandardGateway,
  usesStandardGatewayForE2E,
} from './electron-launch';
import { verifyInstalledUpgrade } from './installed-upgrade';
import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

test('boots the real packaged Oria Core Gateway and renderer shell', async () => {
  const installed = process.env.ORIA_INSTALLED_EXE;
  if (process.env.ORIA_UPGRADE_PROFILE) {
    const translatedCold =
      process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      process.env.ORIA_UPGRADE_TRANSLATED_COLD === '1';
    // Rosetta also cold-starts the bundled Python runtime during first setup.
    // Advance only on an observed endpoint and a confirmed fresh initialization.
    // A stalled phase cannot renew its budget. Existing checks keep their limits.
    const started = performance.now();
    let endpointSeen = false;
    test.setTimeout(translatedCold ? 250_000 : 210_000);
    if (!installed || !process.env.ORIA_UPGRADE_VERSION)
      throw new Error('Missing installation target');
    await verifyInstalledUpgrade(
      installed,
      process.env.ORIA_UPGRADE_PROFILE,
      process.env.ORIA_UPGRADE_VERSION,
      process.env.ORIA_UPGRADE_SEED === 'true',
      (elapsedMs) => {
        if (!translatedCold || endpointSeen) return;
        endpointSeen = true;
        test.setTimeout(210_000 + Math.min(240_000, elapsedMs));
      },
      () => {
        if (!translatedCold || !endpointSeen) return;
        endpointSeen = false;
        test.setTimeout(Math.min(600_000, Math.ceil(performance.now() - started) + 150_000));
      }
    );
    return;
  }
  const viaWizard = installed !== undefined && process.env.ORIA_TEST_ONBOARDING === '1';
  const executablePath = installed ?? resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  if (installed !== undefined) {
    expect(process.platform).toBe('win32');
    expect(process.arch).toBe('x64');
    expect(skipReason).toBeUndefined();
  }
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');
  test.skip(
    process.platform !== 'darwin' &&
      !(process.platform === 'win32' && (process.arch === 'arm64' || installed !== undefined)),
    'Packaged Oria Core desktop smoke covers macOS, Windows ARM64 and installed Windows x64.'
  );
  const verifyRestart = process.platform === 'win32' || process.arch === 'x64';
  if (verifyRestart) test.setTimeout(150_000);
  // Match the absolute profile identity used by Python even when Windows
  // exposes TEMP through an 8.3 alias.
  const temporary = await realpath(tmpdir());
  if (installed) console.log('Canonicalized temporary root:', temporary !== tmpdir());
  const userDataDir = await mkdtemp(join(temporary, 'oria-core-packaged-'));
  const launch = () =>
    launchPackagedRenderer(executablePath, userDataDir, { NEW_CC_ORIA_CORE_REQUIRE_REAL: '1' });
  const verify = async (page: Awaited<ReturnType<typeof launch>>['page']) => {
    const result = await page.evaluate(async () => ({
      authority: await window.electronAPI.oriaCore.getAuthority(),
      status: await window.electronAPI.oriaCore.getStatus(),
      sessions: await window.electronAPI.oriaCore.listSessions(),
    }));
    expect(result.authority).toBe('oriaCore');
    expect(result.status).toMatchObject({ state: 'ready' });
    expect(result.status.version).toEqual(expect.any(String));
    expect(Array.isArray(result.sessions)).toBe(true);
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  };
  try {
    const launched = await launch();
    try {
      if (viaWizard) {
        const { page } = launched;
        await page.getByRole('button', { name: /^(Next|下一步)$/u }).click();
        await page
          .getByRole('button', { name: /^(Explore first, configure later|先体验界面，稍后配置)$/u })
          .click();
        await page.getByRole('button', { name: /^(Enter Workbench|进入工作台)$/u }).click();
        await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible({ timeout: 60000 });
        await expect(
          page.evaluate(() => window.electronAPI.oriaCoreInitialization.status('launch'))
        ).resolves.toMatchObject({ initialized: true, onboardingPending: false });
      }
      await completeOriaCoreFirstRun(launched.page, { waitReady: true });
      await verify(launched.page);
      const instanceDirectories = (await readdir(userDataDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      expect(instanceDirectories).toEqual(
        expect.arrayContaining(['oria-core', 'oria-core-control'])
      );
      expect(instanceDirectories.filter((name) => /hermes/i.test(name))).toEqual([]);
      const { page } = launched;
      const sidebar = page.locator('[data-shell-sidebar-row]');
      await expect(sidebar).toBeAttached();
      if ((await sidebar.getAttribute('data-shell-sidebar-open')) !== 'true') {
        await page.locator('[data-shell-toggle-sidebar]').click();
      }
      await sidebar.getByRole('button', { name: /^(Automations|自动化)$/u }).click();
      const hub = page.locator('[data-settings-view="automations"] [data-oria-core-hub-panel]');
      await expect(
        hub.getByRole('button', { name: /^(Refresh cron jobs|刷新定时任务)$/u })
      ).toBeEnabled({ timeout: 35_000 });
      await hub.locator('[data-oria-core-cron-create-toggle]').click();
      const policy = hub.locator('[data-oria-core-cron-field-approval]');
      await expect(policy).toHaveValue('inherit');
      await policy.selectOption('deny');
      await hub.locator('[data-oria-core-cron-field-name]').fill('Packaged approval verification');
      await hub.locator('[data-oria-core-cron-field-prompt]').fill('Return the word fixture.');
      await hub.locator('[data-cron-schedule-mode="daily"]').click();
      await hub.locator('[data-cron-schedule-time]').fill('09:00');
      const save = hub.locator('[data-oria-core-cron-save]');
      await save.click();
      const readPolicy = () =>
        page.evaluate(async () => {
          const jobs = await window.electronAPI.oriaCore.listHubCronJobs({ profile: null });
          const job = jobs.find((item) => item.name === 'Packaged approval verification');
          return job ? (job.approvalPolicy ?? 'inherit') : 'missing';
        });
      await expect.poll(readPolicy).toBe('deny');
      await hub.locator('[data-oria-core-cron-edit]').click();
      await expect(policy).toHaveValue('deny');
      await policy.selectOption('inherit');
      await save.click();
      await expect.poll(readPolicy).toBe('inherit');
    } finally {
      await launched.cleanup();
    }
    if (verifyRestart) {
      const relaunched = await launch();
      try {
        expect(
          await relaunched.page.evaluate(() => window.electronAPI.oriaCoreInitialization.status())
        ).toMatchObject({ initialized: true });
        // The packaged launcher terminates its child without flushing renderer
        // storage. Check the durable checkpoint before any initialization helper.
        if (viaWizard) {
          await expect(
            relaunched.page.evaluate(() =>
              window.electronAPI.oriaCoreInitialization.status('launch')
            )
          ).resolves.toMatchObject({ initialized: true, onboardingPending: false });
        }
        await completeOriaCoreFirstRun(relaunched.page, { waitReady: true });
        await verify(relaunched.page);
      } finally {
        await relaunched.cleanup();
      }
    }
  } finally {
    if (usesStandardGatewayForE2E())
      await stopIsolatedStandardGateway(join(userDataDir, 'oria-core'), executablePath);
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
