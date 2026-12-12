import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  APPROVED_VERSION,
  CUA_CARD_ID,
  CUA_PLUGIN_ID,
  cuaConnection,
  cuaPlugin,
  expectManagedAndOwned,
  externalRuntimeSnapshot,
  openSkillsAndPlugins,
  pathExists,
  readProfile,
} from './cua-driver-lifecycle-fixture';
import { launchElectronApp } from './electron-launch';
import { packagedSkipReason, resolvePackagedExecutable } from './packaged-test-gate';

test('packaged profile replaces a discovered system CUA with managed 0.19.2 through the plugin lifecycle', async () => {
  const executablePath = resolvePackagedExecutable();
  const skipReason = packagedSkipReason({ executablePath });
  test.skip(Boolean(skipReason), skipReason ?? 'Packaged Electron E2E is enabled.');
  test.skip(
    process.env.NEW_CC_E2E_LIVE_CUA !== '1',
    'The real pinned trycua download is an explicit opt-in live test.'
  );
  test.setTimeout(10 * 60_000);

  const root = await mkdtemp(join(tmpdir(), 'newcc-packaged-cua-live-'));
  const userDataDir = join(root, 'user-data');
  const managedRoot = join(userDataDir, 'runtimes', CUA_PLUGIN_ID);
  const managedParent = join(userDataDir, 'runtimes');
  const externalBefore = await externalRuntimeSnapshot();
  await mkdir(userDataDir, { recursive: true });

  let first: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  let restarted: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    first = await launchElectronApp({ executablePath, userDataDir });
    expect(await first.app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    await openSkillsAndPlugins(first.page);

    await expect
      .poll(async () => cuaPlugin(first!.page))
      .toMatchObject({
        id: CUA_PLUGIN_ID,
        installed: true,
        installationSource: 'system',
        approvedVersion: APPROVED_VERSION,
        updatePolicy: 'application',
      });
    const update = first.page.locator(`[data-codex-plugin-update="${CUA_CARD_ID}"]`);
    await expect(update).toHaveCount(0);
    const managedInstall = first.page.locator(
      `[data-codex-plugin-install-managed="${CUA_CARD_ID}"]`
    );
    await expect(managedInstall).toBeVisible();
    await managedInstall.click();
    const managedBinary = await expectManagedAndOwned(first.page, userDataDir);

    const firstProcess = first.app.process();
    await first.app.close();
    await expect
      .poll(() => firstProcess.exitCode !== null || firstProcess.signalCode !== null)
      .toBe(true);
    first = undefined;
    restarted = await launchElectronApp({ executablePath, userDataDir });
    expect(await restarted.app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    await openSkillsAndPlugins(restarted.page);
    expect(await expectManagedAndOwned(restarted.page, userDataDir)).toBe(managedBinary);

    const card = restarted.page.locator(`[data-codex-plugin-card="${CUA_CARD_ID}"]`);
    await card.locator('[data-codex-plugin-toggle-action="Disable"]').click();
    await expect(card.locator('[data-codex-plugin-toggle-action="Enable"]')).toBeVisible();
    await expect
      .poll(
        async () => {
          const [profile, plugin, connection] = await Promise.all([
            readProfile(userDataDir),
            cuaPlugin(restarted!.page),
            cuaConnection(restarted!.page),
          ]);
          return {
            settingsPresent: Object.prototype.hasOwnProperty.call(
              profile.settings.mcpServers ?? {},
              CUA_PLUGIN_ID
            ),
            connectionPresent: connection !== undefined,
            enabled: profile.builtins[CUA_PLUGIN_ID]?.enabled,
            ownershipActive: profile.builtins[CUA_PLUGIN_ID]?.mcpOwnership?.active,
            healthStatus: plugin?.runtimeHealth?.status,
            healthToolCount: plugin?.runtimeHealth?.toolCount,
          };
        },
        { timeout: 60_000 }
      )
      .toEqual({
        settingsPresent: false,
        connectionPresent: false,
        enabled: false,
        ownershipActive: false,
        healthStatus: 'available',
        healthToolCount: 0,
      });

    await card.locator('[data-codex-plugin-toggle-action="Enable"]').click();
    await expect(card.locator('[data-codex-plugin-toggle-action="Disable"]')).toBeVisible();
    await expectManagedAndOwned(restarted.page, userDataDir);

    await card.locator(`[data-codex-plugin-uninstall="${CUA_CARD_ID}"]`).click();
    await expect(restarted.page.locator('[data-codex-uninstall-dialog]')).toBeVisible();
    await restarted.page.locator('[data-codex-confirm-uninstall]').click();
    await expect(restarted.page.locator('[data-codex-uninstall-dialog]')).toBeHidden();
    await expect
      .poll(
        async () => {
          const [profile, plugin, connection] = await Promise.all([
            readProfile(userDataDir),
            cuaPlugin(restarted!.page),
            cuaConnection(restarted!.page),
          ]);
          return {
            settingsPresent: Object.prototype.hasOwnProperty.call(
              profile.settings.mcpServers ?? {},
              CUA_PLUGIN_ID
            ),
            connectionPresent: connection !== undefined,
            ownershipPresent: Object.prototype.hasOwnProperty.call(profile.builtins, CUA_PLUGIN_ID),
            plugin: plugin
              ? {
                  installed: plugin.installed,
                  installationSource: plugin.installationSource,
                  enabled: plugin.enabled,
                  healthStatus: plugin.runtimeHealth?.status,
                  healthToolCount: plugin.runtimeHealth?.toolCount,
                }
              : undefined,
          };
        },
        { timeout: 60_000 }
      )
      .toEqual({
        settingsPresent: false,
        connectionPresent: false,
        ownershipPresent: false,
        plugin: {
          installed: true,
          installationSource: 'system',
          enabled: false,
          healthStatus: 'available',
          healthToolCount: 0,
        },
      });
    await expect
      .poll(
        async () => ({
          managedRootPresent: await pathExists(managedRoot),
          quarantineEntries: (await pathExists(managedParent))
            ? (await readdir(managedParent)).filter((entry) =>
                entry.startsWith(`${CUA_PLUGIN_ID}.remove-`)
              )
            : [],
        }),
        { timeout: 60_000 }
      )
      .toEqual({ managedRootPresent: false, quarantineEntries: [] });
    await expect(card.locator('[data-codex-plugin-update]')).toHaveCount(0);
    await expect(
      card.locator(`[data-codex-plugin-install-managed="${CUA_CARD_ID}"]`)
    ).toBeVisible();
    expect(await externalRuntimeSnapshot()).toEqual(externalBefore);
  } finally {
    await first?.cleanup();
    await restarted?.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});
