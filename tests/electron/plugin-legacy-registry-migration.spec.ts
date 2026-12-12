import { expect, test } from '@playwright/test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { launchInitializedApp } from './electron-launch';
import { openDesktopSettings } from './desktop-settings';

type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

const legacyPlugins = [
  {
    id: 'playwright-browser',
    name: 'Playwright Browser',
    description: 'Legacy metadata-only built-in entry.',
    source: 'local',
    enabled: true,
    status: 'available',
    version: '1.2.0',
    updatedAt: '2026-07-23T07:25:00.000Z',
  },
  {
    id: 'mcp-inspector',
    name: 'MCP Inspector',
    description: 'Legacy metadata-only catalog entry.',
    source: 'local',
    enabled: true,
    status: 'available',
    version: '0.6.0',
    updatedAt: '2026-07-23T07:25:00.000Z',
  },
];

let page: Page;
let cleanup: (() => Promise<void>) | undefined;
let userDataDir: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  userDataDir = await mkdtemp(join(tmpdir(), 'new-cc-plugin-legacy-'));
  await mkdir(userDataDir, { recursive: true });
  const registryPath = join(userDataDir, 'plugins.json');
  await writeFile(
    registryPath,
    JSON.stringify({ plugins: legacyPlugins, marketplaceSources: [] }, null, 2),
    'utf8'
  );
  await chmod(registryPath, 0o600);

  const launched = await launchInitializedApp({
    userDataDir,
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
  });
  page = launched.page;
  cleanup = launched.cleanup;
});

test.afterAll(async () => {
  await cleanup?.();
  await rm(userDataDir, { recursive: true, force: true });
});

test('migrates retired metadata-only plugins and keeps both plugin sources usable', async () => {
  const result = await page.evaluate(async () => {
    const api = (window as ElectronTestWindow).electronAPI.plugins;
    const installed = await api.list();
    const marketplace = await api.listMarketplace();
    const builtin = await api.listBuiltin();
    return { installed, marketplace, builtin };
  });

  expect(result.installed.plugins).toEqual([]);
  expect(Array.isArray(result.marketplace)).toBe(true);
  expect(result.builtin.some((plugin) => plugin.id === 'playwright-browser')).toBe(true);

  const migrated = JSON.parse(await readFile(join(userDataDir, 'plugins.json'), 'utf8')) as {
    schemaVersion: number;
    plugins: unknown[];
  };
  const backupPath = join(userDataDir, 'plugins.legacy-v1.backup.json');
  const backup = JSON.parse(await readFile(backupPath, 'utf8')) as {
    plugins: Array<{ id: string }>;
  };

  expect(migrated).toMatchObject({ schemaVersion: 2, plugins: [] });
  expect(backup.plugins.map(({ id }) => id)).toEqual(['playwright-browser', 'mcp-inspector']);
  expect((await stat(backupPath)).mode & 0o777).toBe(0o600);

  const settings = await openDesktopSettings(page);
  await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
  const extensions = settings.locator('[data-settings-extensions]');
  await extensions.getByRole('radio', { name: /^(Plugins|插件)$/u }).click();
  const browser = result.builtin.find((plugin) => plugin.id === 'playwright-browser')!;
  await expect(extensions.getByText(browser.name, { exact: true })).toBeVisible();
  await expect(extensions.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Plugin operation failed.');
});
