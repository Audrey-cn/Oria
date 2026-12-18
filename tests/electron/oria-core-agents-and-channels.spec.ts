import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { launchElectronApp } from './electron-launch';
import { completeOriaCoreFirstRun, selectDraftProfile } from './oria-core-first-run';

interface FixtureRequest {
  sequence: number;
  method: string;
  params: Record<string, unknown>;
}

interface FixtureState {
  rpcCalls: FixtureRequest[];
}

const CHANNEL_SECRET = 'fixture-channel-value-must-not-render';

test.describe.serial('Hermes visible Agents and Profile channels', () => {
  // Playwright's trace transform requires the fixture argument to use object destructuring.
  // eslint-disable-next-line no-empty-pattern
  test('manages Agents, immutable conversation identity, and Profile channels', async ({}) => {
    const launched = await launchAgentsAndChannelsApp();
    let page = launched.page;

    try {
      await completeOriaCoreFirstRun(page, { waitReady: true });
      await mkdir(path.join(launched.userDataDir, 'oria-core', 'profiles', 'research'), {
        recursive: true,
      });
      await test.step('select the draft profile and retain its identity across a switch', async () => {
        await expect(page).toHaveTitle('Oria');
        const sidebar = page.locator('[data-shell-sidebar]');
        await expect(
          sidebar.locator('[data-sidebar-brand-row], [data-agent-quick-switch-trigger]')
        ).toHaveCount(0);
        await expect(sidebar.locator('[data-sidebar-search-trigger]')).toBeVisible();
        await sidebar
          .locator('[data-shell-sidebar-header]')
          .getByRole('button', { name: '新对话', exact: true })
          .click();
        await selectDraftProfile(page, 'research');
        const composer = page.locator('[data-composer-input]');
        await composer.fill('Immutable research conversation');
        await composer.press('Enter');
        const badge = sidebar.locator('[data-sidebar-agent-badge="research"]');
        await expect(badge).toBeVisible();
        await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
          'data-oria-core-active-session-id',
          /^fake-live-\d+$/u
        );
        await expect(page.locator('[data-oria-core-workspace-trigger]')).toHaveCount(0);
        // The workbench has no global Profile picker. Verify the native catalog
        // independently of the per-draft command, including the immutable row.
        for (const profile of ['research', 'work']) {
          expect(
            await page.evaluate(
              (name) => window.electronAPI.oriaCore.setActiveProfile({ profile: name }),
              profile
            )
          ).toMatchObject({ activeProfile: profile });
          await expect(badge).toBeVisible();
        }
      });

      await test.step('clone, edit, rename, export, delete and re-import a Profile via the desktop bridge', async () => {
        const receipt = await page.evaluate(async () => {
          const api = window.electronAPI.oriaCore;
          const created = await api.createProfile({
            name: 'writer',
            cloneSource: { kind: 'profile', profile: 'work' },
          });
          const saved = await api.setProfileSoul({
            profile: 'writer',
            content: 'Writer fixture identity',
          });
          const renamed = await api.renameProfile({ profile: 'writer', newName: 'author' });
          const exported = await api.exportProfile({ profile: 'author' });
          const deleted = await api.deleteProfile({ profile: 'author' });
          const removed = !(await api.getProfileCatalog()).profiles.some(
            (item) => item.profile === 'author'
          );
          const imported = await api.importProfile();
          return { created, saved, renamed, exported, deleted, removed, imported };
        });
        expect(receipt).toMatchObject({
          created: { profile: 'writer' },
          saved: { ok: true },
          renamed: { profile: 'author' },
          exported: { cancelled: false, filePath: launched.fixtureExportPath },
          deleted: { deletedProfile: 'author' },
          removed: true,
          imported: { cancelled: false, profile: { profile: 'author' } },
        });
        expect(await launched.readFixtureRequests()).toContainEqual(
          expect.objectContaining({
            method: 'newcc.profiles.export',
            params: { profile: 'author', output_path: launched.fixtureExportPath },
          })
        );
      });

      await test.step('channel save requires a real Gateway restart before Test can pass', async () => {
        const center = await openWorkChannels(page, 'zh');
        const feishu = center.locator('[data-channel-detail="feishu"]');
        await expect(feishu).toBeVisible();
        const secretInput = feishu.getByLabel('App Secret', { exact: true });
        await secretInput.fill(CHANNEL_SECRET);
        await feishu.getByRole('button', { name: '保存频道', exact: true }).click();
        await expect(secretInput).toHaveValue('');
        await expect(page.locator('body')).not.toContainText(CHANNEL_SECRET);
        await expect.poll(() => launched.readFixtureText()).not.toContain(CHANNEL_SECRET);

        await feishu.getByRole('button', { name: '启用', exact: true }).click();
        await expect(feishu).toContainText('待重启生效');
        await feishu.getByRole('button', { name: '测试频道', exact: true }).click();
        await expect(center.getByRole('alert')).toContainText('频道操作失败。');
        await expect(center.getByText('频道测试通过。', { exact: true })).toHaveCount(0);

        await feishu.getByRole('button', { name: '重启频道', exact: true }).click();
        await expect(feishu).toContainText('已连接');
        await feishu.getByRole('button', { name: '测试频道', exact: true }).click();
        await expect(center.getByText('频道测试通过。', { exact: true })).toBeVisible();
      });

      await test.step('approve pairing in Chinese and preserve it across relaunch', async () => {
        const center = page.locator('[data-settings-view="agent-channels"]');
        const feishu = center.locator('[data-channel-detail="feishu"]');
        const pending = feishu.getByRole('region', { name: '待处理配对' });
        await expect(pending).toContainText('Fixture requester');
        await pending.getByRole('button', { name: '批准', exact: true }).click();
        await expect(pending).toHaveCount(0);
        await expect(feishu.getByRole('region', { name: '已批准用户' })).toContainText(
          'Fixture requester'
        );

        page = await launched.relaunchOriaCoreWindow();
        const researchSessions = await page.evaluate(() =>
          window.electronAPI.oriaCore.listSessions({ profile: 'research' })
        );
        expect(researchSessions).toContainEqual(
          expect.objectContaining({ profile: 'research', title: 'Immutable research conversation' })
        );
        await expect(page.locator('[data-sidebar-agent-badge="research"]')).toHaveCount(0);
        expect(
          await page.evaluate(() =>
            window.electronAPI.oriaCore.setActiveProfile({ profile: 'author' })
          )
        ).toMatchObject({ activeProfile: 'author' });
        expect(
          await page.evaluate(() =>
            window.electronAPI.oriaCore.getProfileSoul({ profile: 'author' })
          )
        ).toMatchObject({ exists: true, content: 'Writer fixture identity' });
        const relaunchedChannels = await openWorkChannels(page, 'zh');
        const relaunchedFeishu = relaunchedChannels.locator('[data-channel-detail="feishu"]');
        await expect(relaunchedFeishu).toContainText('已连接');
        await expect(relaunchedFeishu.getByText('已有已配置的值。')).toHaveCount(2);
        await relaunchedFeishu.getByRole('button', { name: '测试频道', exact: true }).click();
        await expect(relaunchedChannels.getByText('频道测试通过。', { exact: true })).toBeVisible();
        await expect(relaunchedFeishu.getByRole('region', { name: '已批准用户' })).toContainText(
          'Fixture requester'
        );
      });

      await test.step('localize pairing management to English and revoke', async () => {
        await page.locator('[data-settings-back-button]').click();
        await page.locator('.shell-dock-user-button:visible').click();
        const settings = page.locator('[data-settings-shell]');
        await expect(settings).toBeVisible();
        await settings.locator('[data-settings-nav-item="appearance"]').click();
        const english = settings
          .locator('[data-settings-row-id="appearance.language"]')
          .getByRole('switch');
        await expect(english).not.toBeChecked();
        await english.click();
        await expect(english).toBeChecked();
        await settings.locator('[data-settings-back-button]').click();
        await expect(settings).toHaveCount(0);

        page = await launched.relaunchOriaCoreWindow();
        const center = await openWorkChannels(page, 'en');
        const feishu = center.locator('[data-channel-detail="feishu"]');
        const approved = feishu.getByRole('region', { name: 'Approved users' });
        await expect(approved).toContainText('Fixture requester');
        await approved.getByRole('button', { name: 'Revoke', exact: true }).click();
        await expect(approved).toHaveCount(0);
        await expect(center.getByText('Pairing revoked.', { exact: true })).toBeVisible();
      });

      await test.step('record exact RPC identities without secret-bearing state', async () => {
        const requests = await launched.readFixtureRequests();
        expect(requests).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              method: 'profiles.create',
              params: { name: 'writer', clone_from: 'work' },
            }),
            expect.objectContaining({
              method: 'newcc.profiles.soul.set',
              params: { profile: 'writer', content: 'Writer fixture identity' },
            }),
            expect.objectContaining({
              method: 'newcc.profiles.rename',
              params: { profile: 'writer', new_name: 'author' },
            }),
            expect.objectContaining({
              method: 'newcc.profiles.import',
              params: { archive_path: launched.fixtureExportPath, name: null },
            }),
            expect.objectContaining({
              method: 'newcc.profiles.delete',
              params: { profile: 'author' },
            }),
            expect.objectContaining({
              method: 'messaging.platforms.update',
              params: {
                profile: 'work',
                platform_id: 'feishu',
                enabled: null,
                fields: { app_secret: '[redacted]' },
                clear_fields: [],
              },
            }),
            expect.objectContaining({
              method: 'messaging.gateway.restart',
              params: {
                profile: 'work',
                platform_id: 'feishu',
                generation: expect.stringMatching(/^[0-9a-f]{16}$/),
              },
            }),
            expect.objectContaining({
              method: 'messaging.platforms.update',
              params: {
                profile: 'work',
                platform_id: 'feishu',
                enabled: true,
                fields: {},
                clear_fields: [],
              },
            }),
            expect.objectContaining({
              method: 'messaging.pairing.approve',
              params: {
                profile: 'work',
                platform: 'feishu',
                request_id: 'a1b2c3d4e5f60718',
                user_id: 'fixture-user',
              },
            }),
            expect.objectContaining({
              method: 'messaging.pairing.revoke',
              params: {
                profile: 'work',
                platform: 'feishu',
                user_id: 'fixture-user',
              },
            }),
          ])
        );
        expect(
          requests
            .filter((request) => request.method === 'messaging.platforms.test')
            .map((request) => request.params)
        ).toEqual([
          { profile: 'work', platform_id: 'feishu' },
          { profile: 'work', platform_id: 'feishu' },
          { profile: 'work', platform_id: 'feishu' },
        ]);
        await expect(activeProfileRequests(async () => requests)).resolves.toEqual([
          { profile: 'research' },
          { profile: 'work' },
          { profile: 'author' },
        ]);
        expect(await launched.readFixtureText()).not.toContain(CHANNEL_SECRET);
        expect(launched.rendererErrors).toEqual([]);
      });
    } finally {
      await launched.cleanup();
    }
  });
});

test('saves Bot identity in its settings panel and restores it after reload', async () => {
  const launched = await launchAgentsAndChannelsApp();
  try {
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    const openEditor = async () => {
      await page.locator('[data-shell-mode-toggle=bots]:visible').click();
      await page.getByRole('button', { name: '选择 Bot work', exact: true }).click();
      const tab = page.getByRole('tab', { name: '设置', exact: true });
      if (!(await tab.isVisible())) await page.getByRole('button', { name: 'Bot 面板' }).click();
      await tab.click();
      return page.getByLabel('人格设定', { exact: true });
    };
    const editor = await openEditor();
    await expect(editor).toHaveValue('Work fixture identity');
    await editor.fill('Combined settings identity receipt');
    await page.getByRole('button', { name: '保存资料', exact: true }).click();
    await expect(page.getByText('资料已保存。', { exact: true })).toBeVisible();
    await page.locator('[data-shell-mode-toggle=workbench]:visible').click();
    await page.reload();
    await expect(await openEditor()).toHaveValue('Combined settings identity receipt');
  } finally {
    await launched.cleanup();
  }
});

test('creates a Bot from a compact window without clipping the dialog', async () => {
  const launched = await launchAgentsAndChannelsApp();
  try {
    const { page } = launched;
    await completeOriaCoreFirstRun(page, { waitReady: true });
    await page.locator('[data-shell-mode-toggle=bots]:visible').click();
    await launched.setViewportSize(640, 480);
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([640, 480]);
    await page.getByRole('button', { name: '新建 Bot / 群聊' }).click();
    await page.getByRole('menuitem', { name: '新建 Bot', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '创建 Bot' });
    const create = dialog.getByRole('button', { name: '创建 Bot', exact: true });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const name = dialog.getByLabel('Bot ID');
    await name.fill('compact-fixture');
    await create.scrollIntoViewIfNeeded();
    await expect(create).toBeInViewport({ ratio: 1 });
    await create.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: /选择 Bot compact-fixture/ })).toBeVisible();
  } finally {
    await launched.cleanup();
  }
});

async function activeProfileRequests(
  readFixtureRequests: () => Promise<FixtureRequest[]>
): Promise<Array<{ profile: unknown }>> {
  return (await readFixtureRequests())
    .filter((request) => request.method === 'newcc.profiles.active.set')
    .map((request) => ({ profile: request.params.profile }));
}

async function openWorkChannels(page: Page, language: 'en' | 'zh') {
  const shell = page.locator('[data-settings-shell]');
  if (!(await shell.isVisible())) {
    await page.locator('.shell-dock-user-button:visible').click();
  }
  await shell.locator('[data-settings-nav-item="agent-channels"]').click();
  const channels = shell.locator('[data-settings-view="agent-channels"]');
  const picker = channels
    .locator('[data-channels-profile-select]')
    .getByRole('combobox', { name: language === 'zh' ? '代理' : 'Agent' });
  await picker.selectOption({ label: 'work' });
  await expect(picker).toHaveValue(JSON.stringify('work'));
  return channels;
}

async function installArchiveDialogSeam(
  app: ElectronApplication,
  paths: { fixtureExportPath: string }
): Promise<void> {
  await app.evaluate(({ dialog }, fixturePaths) => {
    const mutableDialog = dialog as unknown as {
      showOpenDialog(): Promise<{ canceled: boolean; filePaths: string[] }>;
      showSaveDialog(): Promise<{ canceled: boolean; filePath: string }>;
    };
    mutableDialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [fixturePaths.fixtureExportPath],
    });
    mutableDialog.showSaveDialog = async () => ({
      canceled: false,
      filePath: fixturePaths.fixtureExportPath,
    });
  }, paths);
}

async function launchAgentsAndChannelsApp() {
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-agents-channels-'));
  const fixtureStatePath = path.join(fixtureRoot, 'gateway-state.json');
  const fixtureExportPath = path.join(fixtureRoot, 'author-export.tar.gz');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  await mkdir(userDataDir, { recursive: true });

  const env = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
  };
  let current = await launchElectronApp({ env, userDataDir });
  let page = current.page;
  const rendererErrorRuns = [current.rendererErrors];
  await installArchiveDialogSeam(current.app, { fixtureExportPath });

  const readFixtureText = () => readFile(fixtureStatePath, 'utf8');
  const readFixtureRequests = async () => {
    const state = JSON.parse(await readFixtureText()) as FixtureState;
    return state.rpcCalls;
  };

  return {
    get page() {
      return page;
    },
    userDataDir,
    fixtureExportPath,
    get rendererErrors() {
      return rendererErrorRuns.flat();
    },
    readFixtureText,
    readFixtureRequests,
    async setViewportSize(width: number, height: number) {
      await current.app.evaluate(
        ({ BrowserWindow }, size) => {
          const window = BrowserWindow.getAllWindows().find(
            (candidate) => !candidate.isDestroyed()
          );
          if (!window) throw new Error('Renderer window is unavailable');
          window.setMinimumSize(0, 0);
          window.setContentSize(size.width, size.height, false);
          window.webContents.setZoomFactor(1);
        },
        { width, height }
      );
    },
    async relaunchOriaCoreWindow() {
      await current.cleanup();
      current = await launchElectronApp({ env, userDataDir });
      page = current.page;
      rendererErrorRuns.push(current.rendererErrors);
      await installArchiveDialogSeam(current.app, { fixtureExportPath });
      return page;
    },
    async cleanup() {
      await current.cleanup();
      await rm(fixtureRoot, { recursive: true, force: true });
    },
  };
}
