import { expect, test, type Page } from '@playwright/test';
import type { ElectronApplication } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { launchInitializedApp } from './electron-launch';

async function createFixtureRepository(userDataDir: string) {
  const root = await mkdtemp(join(userDataDir, 'overview-project-'));
  execFileSync('git', ['init', '--quiet', root]);
  return root;
}

async function setElectronViewport(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number
) {
  await app.evaluate(
    ({ BrowserWindow }, requested) => {
      const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
      if (!window) throw new Error('Renderer window is unavailable');
      window.setMinimumSize(0, 0);
      window.setContentSize(requested.width, requested.height, false);
      window.webContents.setZoomFactor(1);
    },
    { width, height }
  );
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
}

async function createFixtureSession(page: Page, cwd: string, title: string): Promise<string> {
  return page.evaluate(
    async ({ fixtureCwd, fixtureTitle }) => {
      const exactProject = await window.electronAPI.oriaCore.upsertProjectPath({
        path: fixtureCwd,
        profile: null,
      });
      const created = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'project',
        projectId: exactProject.id,
        cwd: fixtureCwd,
        title: fixtureTitle,
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: created.sessionId,
        text: 'persist fixture',
      });
      await window.electronAPI.oriaCore.closeSession(created.sessionId);
      return created.sessionId;
    },
    { fixtureCwd: cwd, fixtureTitle: title }
  );
}

async function activateFixtureSession(page: Page, title: string) {
  await page.reload();
  await page
    .locator('[data-sidebar-thread-row]')
    .filter({ hasText: title })
    .locator('button')
    .first()
    .click();
  await expect(page.locator('[data-shell-header-title]')).toContainText(title);
}

async function openOverview(page: Page) {
  const toggle = page.locator('[data-session-overview-trigger]');
  await expect(toggle).toHaveAccessibleName(/^(概览|Overview)$/u);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const overview = page.locator('[data-session-overview-surface]');
  await expect(overview).toBeVisible();
  return { toggle, overview };
}

test('header overview supports the popover and docked layouts without duplicate panels', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'ready',
    },
  });
  try {
    const page = launched.page;
    await createFixtureSession(
      page,
      await createFixtureRepository(launched.userDataDir),
      'Summary digest fixture'
    );
    await activateFixtureSession(page, 'Summary digest fixture');
    await setElectronViewport(launched.app, page, 1024, 720);

    const { toggle, overview } = await openOverview(page);
    await expect(overview).toHaveAttribute('data-session-overview-surface', 'popover');
    await expect(overview.getByRole('button', { name: /^(文件|Files)$/u })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overview).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(overview).toHaveCount(1);
    await setElectronViewport(launched.app, page, 1440, 900);
    await expect(overview).toHaveAttribute('data-session-overview-surface', 'docked');
    await expect(overview).toHaveCount(1);
    await expect(page.locator('[data-oria-core-workspace-tab="digest"]')).toHaveCount(0);
  } finally {
    await launched.cleanup();
  }
});

test('usage is available through model settings with daily and model totals', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'ready',
    },
  });
  try {
    const page = launched.page;
    await createFixtureSession(
      page,
      await createFixtureRepository(launched.userDataDir),
      'Summary usage fixture'
    );
    await activateFixtureSession(page, 'Summary usage fixture');
    // Usage moved out of the retired digest tab and into Settings > Models.
    await launched.app.evaluate(({ ipcMain }) => {
      const channel = 'oria-engine:get-hub-usage-analytics';
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, input: { profile: string | null; days: number }) => {
        if (input.profile !== null || input.days !== 30) return null;
        const now = new Date();
        const day = [
          now.getFullYear(),
          String(now.getMonth() + 1).padStart(2, '0'),
          String(now.getDate()).padStart(2, '0'),
        ].join('-');
        const counts = {
          inputTokens: 1250,
          outputTokens: 512,
          cacheReadTokens: 300,
          sessions: 1,
          apiCalls: 1,
          estimatedCost: 0.00042,
        };
        return {
          totals: {
            totalInput: 1250,
            totalOutput: 512,
            totalCacheRead: 300,
            totalSessions: 1,
            totalEstimatedCost: 0.00042,
          },
          daily: [{ ...counts, day }],
          byModel: [{ ...counts, model: 'usage-fixture-model' }],
        };
      });
    });
    await page.locator('.shell-dock-user-button').click();
    await page.locator('[data-settings-nav-item="models"]').click();
    await page.locator('[data-settings-tab="usage"]').click();
    const dashboard = page.locator('[data-usage-dashboard]');
    await expect(dashboard.locator('[data-usage-summary]')).toContainText('300');
    await expect(dashboard.locator('[data-usage-model="usage-fixture-model"]')).toContainText(
      '100.0%'
    );
    await expect(
      dashboard.locator('g[aria-label$="1,250 input, 512 output, 300 cache, 1 sessions"]')
    ).toHaveCount(1);
  } finally {
    await launched.cleanup();
  }
});

test('overview degrades gracefully when the workspace is not a git repository', async () => {
  const nonGitRoot = await mkdtemp(join(tmpdir(), 'new-cc-non-git-'));
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'ready',
    },
  });
  try {
    const page = launched.page;
    await createFixtureSession(page, nonGitRoot, 'Non-repo summary fixture');
    await activateFixtureSession(page, 'Non-repo summary fixture');
    await setElectronViewport(launched.app, page, 1024, 720);

    const { overview } = await openOverview(page);
    await expect(overview.getByRole('button', { name: /拉取请求|Pull requests/u })).toHaveCount(0);
    await overview.getByRole('button', { name: /^(变更|Changes)$/u }).click();
    const workspace = page.locator('[data-oria-core-desktop-workspace]');
    await expect(workspace).toBeVisible();
    await expect(workspace).toContainText(/No file changes|暂无文件变更/iu);
    await expect(launched.rendererErrors).toEqual([]);
  } finally {
    await launched.cleanup();
    await rm(nonGitRoot, { recursive: true, force: true });
  }
});
