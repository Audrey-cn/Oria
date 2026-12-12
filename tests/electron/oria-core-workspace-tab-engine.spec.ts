import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

interface TabEngineFixture {
  fixtureRoot: string;
  statePath: string;
  userDataDir: string;
  projectPath: string;
  env: NodeJS.ProcessEnv;
}

async function createTabEngineFixture(
  outputPath: (relativePath: string) => string,
  slug: string
): Promise<TabEngineFixture> {
  const fixtureRoot = outputPath(`tab-engine-${slug}`);
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  const projectPath = path.join(fixtureRoot, 'tab-engine-project');
  await Promise.all([
    mkdir(userDataDir, { recursive: true }),
    mkdir(projectPath, { recursive: true }),
  ]);
  await writeFile(statePath, '{}\n', 'utf8');
  return {
    fixtureRoot,
    statePath,
    userDataDir,
    projectPath,
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
  };
}

async function expectOriaCoreShell(page: Page): Promise<void> {
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible({ timeout: 60000 });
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

async function seedProjectSession(page: Page, projectPath: string, title: string): Promise<void> {
  await page.evaluate(
    async ({ cwd, label }) => {
      const exactProject = await window.electronAPI.oriaCore.upsertProjectPath({
        path: cwd,
        profile: null,
      });
      const created = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'project',
        projectId: exactProject.id,
        cwd,
        title: label,
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: created.sessionId,
        text: 'persist fixture',
      });
      await window.electronAPI.oriaCore.closeSession(created.sessionId);
    },
    { cwd: projectPath, label: title }
  );
}

async function activateFixtureSession(page: Page, title: string): Promise<void> {
  await expectOriaCoreShell(page);
  const sidebarRow = page.locator('[data-shell-sidebar-row]');
  if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
    await page.locator('[data-shell-toggle-sidebar]').click();
  }
  await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
  const sessionRow = page.locator('[data-sidebar-thread-row]').filter({
    has: page.getByText(title, { exact: true }),
  });
  await sessionRow.locator('button').first().click();
  await expect(page.locator('[data-shell-header-title]')).toContainText(title);
}

async function openWorkspacePanel(page: Page): Promise<Locator> {
  const toggle = page.locator('[data-shell-toggle-right-panel]');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  const workspace = page.locator('[data-oria-core-desktop-workspace]');
  await expect(workspace).toBeVisible();
  return workspace;
}

function workspaceTab(workspace: Locator, tabId: string): Locator {
  return workspace.page().locator(`[data-oria-core-workspace-tab="${tabId}"]`);
}

function workspaceTabClose(workspace: Locator, tabId: string): Locator {
  return workspace.page().locator(`[data-oria-core-workspace-tab-close="${tabId}"]`);
}

async function closeWorkspaceTab(workspace: Locator, tabId: string): Promise<void> {
  const tab = workspaceTab(workspace, tabId);
  await tab.focus();
  await tab.press('Delete');
}

// Playwright's trace transform requires object destructuring for the fixture argument.
// eslint-disable-next-line no-empty-pattern
test('workspace tab strip switches and closes tabs, returning to the launcher', async ({}, testInfo) => {
  const fixture = await createTabEngineFixture(testInfo.outputPath.bind(testInfo), 'strip');
  const launched = await launchInitializedApp({
    env: fixture.env,
    userDataDir: fixture.userDataDir,
  });
  try {
    const page = launched.page;
    await expectOriaCoreShell(page);
    await setElectronViewport(launched.app, page, 1440, 900);
    await seedProjectSession(page, fixture.projectPath, 'Tab engine fixture');
    await page.reload();
    await activateFixtureSession(page, 'Tab engine fixture');
    const workspace = await openWorkspacePanel(page);

    const strip = page.locator('[data-oria-core-workspace-tab-strip]');
    await expect(strip).toBeVisible();
    await expect(strip.getByRole('tab')).toHaveCount(0);
    await expect(workspace.locator('[data-oria-core-new-tab-action]')).toHaveCount(5);
    await expect(workspaceTabClose(workspace, 'chat')).toHaveCount(0);

    await workspace.locator('[data-oria-core-new-tab-action="files"]').click();
    await expect(workspaceTab(workspace, 'files')).toHaveAttribute('aria-selected', 'true');
    for (const kind of ['changes', 'terminal']) {
      await page.locator('[data-oria-core-workspace-add-tab]').click();
      await page.locator(`[data-oria-core-new-tab-action="${kind}"]`).click();
      await expect(workspaceTab(workspace, kind)).toHaveAttribute('aria-selected', 'true');
    }
    await expect(strip.getByRole('tab')).toHaveCount(3);
    await expect(workspace.locator('[data-oria-core-new-terminal]')).toBeVisible();
    await expect(workspaceTab(workspace, 'files')).toHaveAttribute('aria-selected', 'false');
    await closeWorkspaceTab(workspace, 'files');
    await expect(workspaceTab(workspace, 'files')).toHaveCount(0);
    await expect(workspaceTab(workspace, 'terminal')).toHaveAttribute('aria-selected', 'true');
    await workspaceTab(workspace, 'changes').click();
    await closeWorkspaceTab(workspace, 'changes');
    await expect(workspaceTab(workspace, 'changes')).toHaveCount(0);
    await expect(workspaceTab(workspace, 'terminal')).toHaveAttribute('aria-selected', 'true');
    await closeWorkspaceTab(workspace, 'terminal');
    await expect(strip.getByRole('tab')).toHaveCount(0);
    await expect(workspace.locator('[data-oria-core-new-tab-page]')).toBeVisible();

    const screenshotPath = testInfo.outputPath('tab-engine-strip.png');
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach('tab-engine-strip.png', { path: screenshotPath });
  } finally {
    await launched.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});

// Playwright's trace transform requires object destructuring for the fixture argument.
// eslint-disable-next-line no-empty-pattern
test('restarts restore the tab topology and the proportional panel width', async ({}, testInfo) => {
  const fixture = await createTabEngineFixture(testInfo.outputPath.bind(testInfo), 'restart');
  const env = fixture.env;
  let first: Awaited<ReturnType<typeof launchInitializedApp>> | null = null;
  let second: Awaited<ReturnType<typeof launchInitializedApp>> | null = null;
  try {
    first = await launchInitializedApp({ env, userDataDir: fixture.userDataDir });
    const page = first.page;
    await expectOriaCoreShell(page);
    await setElectronViewport(first.app, page, 1440, 900);
    await seedProjectSession(page, fixture.projectPath, 'Tab engine fixture');
    await page.reload();
    await activateFixtureSession(page, 'Tab engine fixture');
    const workspace = await openWorkspacePanel(page);

    await workspace.locator('[data-oria-core-new-tab-action="files"]').click();
    await expect(workspaceTab(workspace, 'files')).toHaveAttribute('aria-selected', 'true');
    await page.locator('[data-oria-core-workspace-add-tab]').click();
    await page.locator('[data-oria-core-new-tab-action="terminal"]').click();
    await expect(workspace.locator('[data-oria-core-new-terminal]')).toBeVisible();
    await closeWorkspaceTab(workspace, 'files');
    await expect(workspaceTab(workspace, 'files')).toHaveCount(0);
    await expect(workspaceTab(workspace, 'terminal')).toHaveAttribute('aria-selected', 'true');
    const handle = workspace.locator('[data-workspace-resize-handle="right"]');
    await handle.focus();
    const resizedWidth = Number(await handle.getAttribute('aria-valuenow')) - 10;
    const panelWidth = (target: Page) =>
      target
        .locator('[data-shell-right-surface-row]')
        .evaluate((row) =>
          parseFloat(getComputedStyle(row).gridTemplateColumns.split(' ').at(-1)!)
        );
    await handle.press('ArrowRight');
    await expect.poll(() => panelWidth(page)).toBeCloseTo(resizedWidth, 0);
    const persisted = await page.evaluate(() => {
      const id = document
        .querySelector('[data-oria-core-chat-shell]')!
        .getAttribute('data-oria-core-active-session-id')!;
      return {
        topology: JSON.parse(localStorage.getItem('new-cc:workspace-topology:v1') ?? '{}')[id],
        width: Number(localStorage.getItem('new-cc:right-panel-width-ratio:v2')) * innerWidth,
      };
    });
    expect(persisted.width).toBeCloseTo(resizedWidth, 0);
    expect(persisted.topology.right).toMatchObject({
      tabIds: ['terminal'],
      activeTabId: 'terminal',
    });

    const screenshotPath = testInfo.outputPath('tab-engine-restored-before-restart.png');
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach('tab-engine-restored-before-restart.png', { path: screenshotPath });
    await first.cleanup();
    first = null;

    second = await launchInitializedApp({ env, userDataDir: fixture.userDataDir });
    const secondPage = second.page;
    await expectOriaCoreShell(secondPage);
    await setElectronViewport(second.app, secondPage, 1440, 900);
    await activateFixtureSession(secondPage, 'Tab engine fixture');
    const restoredWorkspace = await openWorkspacePanel(secondPage);

    await expect(secondPage.locator('[data-oria-core-workspace-tab-item]')).toHaveCount(1);
    await expect(workspaceTab(restoredWorkspace, 'terminal')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(workspaceTabClose(restoredWorkspace, 'files')).toHaveCount(0);
    await expect.poll(() => panelWidth(secondPage)).toBeCloseTo(resizedWidth, 0);

    const restoredPath = testInfo.outputPath('tab-engine-restored-after-restart.png');
    await secondPage.screenshot({ path: restoredPath });
    await testInfo.attach('tab-engine-restored-after-restart.png', { path: restoredPath });
  } finally {
    if (second) await second.cleanup();
    if (first) await first.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});
