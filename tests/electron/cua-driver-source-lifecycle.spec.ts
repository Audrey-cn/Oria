import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  APPROVED_VERSION,
  CUA_CARD_ID,
  CUA_PLUGIN_ID,
  EXTERNAL_MACOS_BUNDLE,
  cuaConnection,
  cuaPlugin,
  openSkillsAndPlugins,
  pathExists,
  readProfile,
} from './cua-driver-lifecycle-fixture';
import { launchElectronApp } from './electron-launch';

test('source profile converges legacy CUA plugin and MCP status without update buttons', async () => {
  test.skip(process.platform !== 'darwin', 'The verified system CUA fixture is macOS-specific.');
  test.skip(
    !(await pathExists(join(EXTERNAL_MACOS_BUNDLE, 'Contents', 'MacOS', 'cua-driver'))),
    'The verified system CUA runtime is not installed.'
  );
  test.setTimeout(120_000);

  const root = await mkdtemp(join(tmpdir(), 'newcc-source-cua-convergence-'));
  const userDataDir = join(root, 'user-data');
  const binary = join(EXTERNAL_MACOS_BUNDLE, 'Contents', 'MacOS', 'cua-driver');
  const managedConfig = {
    type: 'stdio',
    command: binary,
    args: ['mcp', '--host-bundle-id', 'cc.newcc.app'],
  };
  await mkdir(userDataDir, { recursive: true });
  await Promise.all([
    writeFile(
      join(userDataDir, 'builtin-plugins.json'),
      JSON.stringify({
        [CUA_PLUGIN_ID]: { enabled: true, installed: true },
        superpowers: {
          enabled: true,
          installed: true,
          installationSource: 'bundled',
        },
      })
    ),
    writeFile(
      join(userDataDir, 'mcp-settings.json'),
      JSON.stringify({ mcpServers: { [CUA_PLUGIN_ID]: managedConfig } })
    ),
  ]);

  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    launched = await launchElectronApp({ userDataDir });
    await openSkillsAndPlugins(launched.page);

    await expect
      .poll(async () => {
        const [plugin, connection, profile] = await Promise.all([
          cuaPlugin(launched!.page),
          cuaConnection(launched!.page),
          readProfile(userDataDir),
        ]);
        return {
          plugin,
          connectionStatus: connection?.status,
          connectionCommand: connection?.server.config.command,
          ownershipActive: profile.builtins[CUA_PLUGIN_ID]?.mcpOwnership?.active,
        };
      })
      .toMatchObject({
        plugin: {
          enabled: true,
          installed: true,
          version: APPROVED_VERSION,
          updatePolicy: 'application',
          runtimeHealth: { status: expect.stringMatching(/^(?:ready|degraded)$/) },
        },
        connectionStatus: 'connected',
        connectionCommand: binary,
        ownershipActive: true,
      });

    const cuaCard = launched.page.locator(`[data-codex-plugin-card="${CUA_CARD_ID}"]`);
    await expect(cuaCard.locator('[data-codex-update-policy="application"]')).toContainText(
      /Updated with New CC|随 New CC 更新/
    );
    await expect(cuaCard.locator('[data-codex-plugin-update]')).toHaveCount(0);
    const superpowersCard = launched.page.locator('[data-codex-plugin-card="builtin:superpowers"]');
    await expect(superpowersCard).toBeVisible();
    await expect(superpowersCard.locator('[data-codex-update-policy="application"]')).toContainText(
      /Updated with New CC|随 New CC 更新/
    );
    await expect(superpowersCard.locator('[data-codex-plugin-update]')).toHaveCount(0);
  } finally {
    await launched?.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});
