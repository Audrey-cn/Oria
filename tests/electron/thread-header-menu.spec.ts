import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

const PROJECT_ID = 'fixture-header-project';
const PROJECT_THREAD = 'fixture-header-project-thread';
const PLAIN_THREAD = 'fixture-header-plain-thread';
const PROJECT_LABEL = 'Fixture project';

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

function shell(page: Page): Locator {
  return page.locator('[data-oria-core-chat-shell]');
}

function headerTitleMenuButton(page: Page): Locator {
  return shell(page).locator('[data-shell-header-actions-trigger]');
}

function headerAction(page: Page, actionId: string): Locator {
  return page.locator(`[data-thread-header-action="${actionId}"]`);
}

function menuItem(page: Page, itemId: string): Locator {
  return page.locator(`[data-thread-header-menu-item="${itemId}"]`);
}

async function expectActiveSession(page: Page, sessionId: string): Promise<void> {
  await expect
    .poll(() => shell(page).getAttribute('data-oria-core-active-session-id'))
    .toBe(sessionId);
}

async function activateProjectThread(page: Page): Promise<void> {
  await expect(shell(page)).toBeVisible();
  const projectRow = page.locator('[data-sidebar-project-row]').filter({ hasText: PROJECT_LABEL });
  await expect(projectRow).toBeVisible();
  // The project label toggles expansion. Select by stable id across renames.
  await page
    .locator(`[data-sidebar-session-id="${PROJECT_THREAD}"]`)
    .locator('button')
    .first()
    .click();
  await expectActiveSession(page, PROJECT_THREAD);
  await expect(headerTitleMenuButton(page)).toBeVisible();
}

async function openTitleMenu(page: Page): Promise<void> {
  await headerTitleMenuButton(page).click();
  await expect(menuItem(page, 'pin-thread')).toBeVisible();
}

interface StateFixture {
  fixtureRoot: string;
  statePath: string;
  userDataDir: string;
  env: NodeJS.ProcessEnv;
}

async function createStateFixture(testInfo: { outputPath: (relativePath: string) => string }) {
  const fixtureRoot = testInfo.outputPath('thread-header-menu');
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const projectPath = path.join(fixtureRoot, 'fixture-project');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  await mkdir(projectPath, { recursive: true });
  // The action creates a real managed worktree. Use a standalone repository
  // so that Git cannot walk into the checkout containing the Playwright output.
  execFileSync('git', ['init', projectPath]);
  execFileSync('git', [
    '-C',
    projectPath,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'baseline',
  ]);
  await mkdir(userDataDir, { recursive: true });
  await writeFile(
    statePath,
    `${JSON.stringify({
      nextSession: 30,
      projects: [
        {
          id: PROJECT_ID,
          path: projectPath,
          label: PROJECT_LABEL,
          profile: null,
          is_auto: false,
          visible: true,
        },
      ],
      sessions: [
        {
          session_id: PROJECT_THREAD,
          title: 'Project thread',
          cwd: projectPath,
          workspace_kind: 'project',
          project_id: PROJECT_ID,
          profile: null,
          updated_at: '2026-08-24T03:00:00.000Z',
          archived: false,
          pinned: false,
          messages: [{ role: 'assistant', content: 'Project thread history.' }],
        },
        {
          session_id: PLAIN_THREAD,
          title: 'Plain thread',
          cwd: null,
          workspace_kind: 'projectless',
          project_id: null,
          profile: null,
          updated_at: '2026-08-24T02:00:00.000Z',
          archived: false,
          pinned: false,
          messages: [{ role: 'assistant', content: 'Plain thread history.' }],
        },
      ],
    })}\n`,
    'utf8'
  );
  const env: NodeJS.ProcessEnv = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
  };
  return { fixtureRoot, statePath, userDataDir, env };
}

// eslint-disable-next-line no-empty-pattern
test('registry header actions replace the legacy fixed stack and drive both surfaces', async ({}, testInfo) => {
  const fixture: StateFixture = await createStateFixture(testInfo);
  const launched = await launchInitializedApp({
    env: fixture.env,
    userDataDir: fixture.userDataDir,
  });
  try {
    const page = launched.page;
    await expect(shell(page)).toBeVisible();
    await activateProjectThread(page);
    await expect(page.locator('[data-session-overview-trigger]')).toBeVisible();
    await expect(headerAction(page, 'thread-panel-toggles')).toHaveAttribute(
      'data-thread-header-slot',
      'right'
    );
    await expect(page.locator('[data-shell-fixed-action-stack]')).toHaveCount(0);

    await setElectronViewport(launched.app, page, 1024, 720);
    const overview = page.locator('[data-session-overview-trigger]');
    await overview.click();
    await expect(page.locator('[data-session-overview-surface]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-session-overview-surface]')).toHaveCount(0);
    const toggle = page.locator('[data-shell-toggle-right-panel]');
    await toggle.click();
    await expect(page.locator('[data-oria-core-desktop-workspace]')).toBeVisible();
    await toggle.click();
    await expect(page.locator('[data-oria-core-desktop-workspace]')).toBeHidden();
  } finally {
    await launched.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});

// eslint-disable-next-line no-empty-pattern
test('title menu mirrors Codex groups and pin state persists across relaunch', async ({}, testInfo) => {
  const fixture: StateFixture = await createStateFixture(testInfo);
  let launched = await launchInitializedApp({ env: fixture.env, userDataDir: fixture.userDataDir });
  try {
    const page = launched.page;
    await activateProjectThread(page);
    await openTitleMenu(page);
    for (const group of ['primary', 'copy', 'continuation', 'window']) {
      await expect(page.locator(`[data-thread-header-menu-group="${group}"]`)).toBeVisible();
    }
    await expect(menuItem(page, 'rename-thread')).toBeVisible();
    await expect(menuItem(page, 'archive-thread')).toBeVisible();
    await expect(menuItem(page, 'new-chat-in-worktree')).toBeVisible();
    await expect(menuItem(page, 'copy-actions')).toBeVisible();
    await expect(menuItem(page, 'continue-in')).toBeVisible();
    await expect(menuItem(page, 'scheduled-task')).toBeVisible();
    await expect(menuItem(page, 'open-in-new-window')).toBeVisible();
    await expect(menuItem(page, 'delete-thread')).toBeVisible();

    await menuItem(page, 'pin-thread').click();
    await expect(menuItem(page, 'pin-thread')).toHaveCount(0);

    await openTitleMenu(page);
    await expect(menuItem(page, 'pin-thread')).toContainText(/Unpin|取消置顶/u);
  } finally {
    await launched.cleanup();
  }

  launched = await launchInitializedApp({ env: fixture.env, userDataDir: fixture.userDataDir });
  try {
    const page = launched.page;
    await activateProjectThread(page);
    await openTitleMenu(page);
    await expect(menuItem(page, 'pin-thread')).toContainText(/Unpin|取消置顶/u);
  } finally {
    await launched.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});

// eslint-disable-next-line no-empty-pattern
test('rename from the title menu updates the header title and persists', async ({}, testInfo) => {
  const fixture: StateFixture = await createStateFixture(testInfo);
  let launched = await launchInitializedApp({ env: fixture.env, userDataDir: fixture.userDataDir });
  try {
    const page = launched.page;
    await activateProjectThread(page);
    await expect(page.locator('[data-shell-header-title]')).toContainText('Project thread');

    await openTitleMenu(page);
    await menuItem(page, 'rename-thread').click();
    const dialog = page.getByRole('dialog', {
      name: /重命名对话|Rename thread|Rename conversation/u,
    });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole('textbox');
    await input.fill('Renamed fixture thread');
    await dialog.getByRole('button', { name: /^(Save|保存)$/u }).click();

    await expect(page.locator('[data-shell-header-title]')).toContainText('Renamed fixture thread');
    await expect(dialog).toHaveCount(0);
  } finally {
    await launched.cleanup();
  }

  launched = await launchInitializedApp({ env: fixture.env, userDataDir: fixture.userDataDir });
  try {
    const page = launched.page;
    await activateProjectThread(page);
    await expect(page.locator('[data-shell-header-title]')).toContainText('Renamed fixture thread');
  } finally {
    await launched.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});

// eslint-disable-next-line no-empty-pattern
test('new chat in worktree activates the managed session without a ghost sidebar row', async ({}, testInfo) => {
  const fixture: StateFixture = await createStateFixture(testInfo);
  const launched = await launchInitializedApp({
    env: fixture.env,
    userDataDir: fixture.userDataDir,
  });
  try {
    const page = launched.page;
    await activateProjectThread(page);
    await expect(page.locator('[data-sidebar-thread-row]')).toHaveCount(2);

    await openTitleMenu(page);
    await menuItem(page, 'new-chat-in-worktree').click();

    const managed = page
      .locator('[data-sidebar-thread-row]')
      .filter({ has: page.locator('[data-sidebar-worktree-badge]') });
    await expect(managed).toHaveCount(1, { timeout: 15_000 });
    await expect(managed).toHaveAttribute('data-sidebar-thread-active', 'true');
    await expect(managed).toHaveAttribute('data-sidebar-session-id', /.+/u);
    const id = await managed.getAttribute('data-sidebar-session-id');
    expect([PROJECT_THREAD, PLAIN_THREAD]).not.toContain(id);
    await expectActiveSession(page, id!);
    await expect(page.locator('[data-composer-input]')).toBeVisible();
    await expect(page.locator('[data-sidebar-thread-row]')).toHaveCount(3);
  } finally {
    await launched.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});
