import AxeBuilder from '@axe-core/playwright';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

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
    await page.getByRole('button', { name: /^(显示边栏|Show sidebar)$/iu }).click();
  }
  await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
  const sessionRow = page.locator('[data-sidebar-thread-row]').filter({
    has: page.getByText(title, { exact: true }),
  });
  await sessionRow.locator('button').first().click();
  await expect(page.locator('[data-shell-header-title]')).toContainText(title);
}

async function withSubagents(
  run: (page: Page, app: ElectronApplication, project: string) => Promise<void>
) {
  const fixtureRoot = test.info().outputPath('subagents-panel');
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  const projectPath = path.join(fixtureRoot, 'subagents-project');
  await Promise.all([
    mkdir(userDataDir, { recursive: true }),
    mkdir(projectPath, { recursive: true }),
  ]);
  await writeFile(statePath, '{}\n', 'utf8');
  const launched = await launchInitializedApp({
    env: {
      HOME: fixtureRoot,
      USERPROFILE: fixtureRoot,
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
    userDataDir,
  });
  try {
    await expectOriaCoreShell(launched.page);
    await run(launched.page, launched.app, projectPath);
  } finally {
    await launched.cleanup();
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

test('session overview restores subagent snapshots with timeline detail navigation', async () => {
  const testInfo = test.info();
  await withSubagents(async (page, app, projectPath) => {
    await setElectronViewport(app, page, 1440, 900);
    await seedProjectSession(page, projectPath, 'Subagents fixture');
    await page.reload();
    await activateFixtureSession(page, 'Subagents fixture');

    const sessionRow = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Subagents fixture', { exact: true }),
    });
    const sessionId = (await sessionRow.getAttribute('data-sidebar-session-id'))!;
    expect(sessionId).toBeTruthy();

    // Restore a legacy tab choice and the current session's persisted projection.
    // A reload must mark orphaned live agents stopped and keep completed results.
    await page.evaluate((session) => {
      localStorage.setItem(
        'new-cc:workspace-topology:v1',
        JSON.stringify({
          [session]: { right: { tabIds: ['chat', 'subagents'], activeTabId: 'subagents' } },
        })
      );
      localStorage.setItem(
        'oria:subagent-snapshot:' + session,
        JSON.stringify({
          open: [
            {
              id: 'subagents-fixture-part-1',
              displayName: 'Subagents fixture worker',
              objective: 'Verify fixture behavior',
              status: 'active',
              startedAt: '2026-08-24T03:00:00.000Z',
            },
            {
              id: 'subagents-fixture-part-2',
              displayName: 'Subagents fixture reviewer',
              objective: 'Review fixture behavior',
              status: 'done',
              result: 'Review completed successfully',
              startedAt: '2026-08-24T03:00:00.000Z',
              completedAt: '2026-08-24T03:03:00.000Z',
            },
          ],
          groups: [],
        })
      );
    }, sessionId);
    await page.reload();
    await activateFixtureSession(page, 'Subagents fixture');
    const overview = page.locator('[data-session-overview-surface]');
    const toggle = page.locator('[data-session-overview-trigger]');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const subagents = overview.getByRole('button', { name: /^(子智能体|Subagents) 2/u });
    await expect(subagents).toBeVisible();
    if ((await subagents.getAttribute('aria-expanded')) === 'false') await subagents.click();
    const worker = overview.getByRole('button', { name: /Verify fixture behavior/u });
    await expect(worker).toContainText(/已中断|Stopped/u);
    await expect(overview.getByRole('button', { name: /Review fixture behavior/u })).toBeVisible();
    await worker.click();
    await expect(page.locator('[data-oria-core-workspace-tab="subagents"]')).toHaveCount(0);
    const timeline = page.locator('[data-timeline-explorer]');
    await expect(
      timeline.locator('[data-timeline-detail-key="item:subagent:subagents-fixture-part-1"]')
    ).toBeVisible();
    await expect(timeline).toContainText('Verify fixture behavior');
    await expect(timeline).toContainText('Subagents fixture worker');
    const back = timeline.getByRole('button', { name: /返回时间线|Back to timeline/u });
    await back.click();
    await timeline
      .locator('[data-timeline-event-key="item:subagent:subagents-fixture-part-2"]')
      .click();
    await expect(timeline).toContainText('Review completed successfully');
    await back.click();
    await expect(timeline.locator('[data-timeline-event-key^="item:subagent:"]')).toHaveCount(2);

    const screenshotPath = testInfo.outputPath('subagents-panel.png');
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach('subagents-panel.png', { path: screenshotPath });
  });
});

for (const [width, height, layout] of [
  [1440, 900, 'docked'],
  [800, 700, 'popover'],
] as const) {
  test(`overview keeps same-name children distinct and opens the failed result at ${width}×${height}`, async () => {
    await withSubagents(async (page, app, projectPath) => {
      await setElectronViewport(app, page, width, height);
      await seedProjectSession(page, projectPath, 'Failed check');
      await seedProjectSession(page, projectPath, 'Independent check');
      await page.reload();
      await activateFixtureSession(page, 'Failed check');
      const sidebarId = (title: string) =>
        page
          .locator('[data-sidebar-thread-row]')
          .filter({ has: page.getByText(title, { exact: true }) })
          .getAttribute('data-sidebar-session-id');
      const owner = await sidebarId('Failed check');
      const other = await sidebarId('Independent check');
      if (!owner || !other) throw new Error('Missing session IDs');
      expect(owner).not.toBe(other);
      await page.evaluate((id) => {
        const common = {
          displayName: 'Same worker',
          objective: 'Check result',
          startedAt: '2026-08-24T03:00:00.000Z',
          completedAt: '2026-08-24T03:03:00.000Z',
        };
        localStorage.setItem(
          'oria:subagent-snapshot:' + id,
          JSON.stringify({
            open: [
              { ...common, id: 'success', status: 'done', result: 'Successful sibling output' },
              {
                ...common,
                id: 'failed',
                status: 'error',
                result: 'Verification failed on item 17',
              },
            ],
            groups: [],
          })
        );
      }, owner);
      await page.reload();
      await activateFixtureSession(page, 'Failed check');
      const overview = page.locator('[data-session-overview-surface]');
      const toggle = page.locator('[data-session-overview-trigger]');
      if (layout === 'popover') await toggle.click();
      await expect(overview).toHaveAttribute('data-session-overview-surface', layout);
      const group = overview.getByRole('button', { name: /^(子智能体|Subagents) 2$/u });
      await expect(group).toBeVisible();
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'true');
      const matching = overview.getByRole('button', { name: /^Check result/u });
      await expect(matching).toHaveCount(2);
      const failed = overview.getByRole('button', { name: /^Check result (失败|Error)$/u });
      await expect(failed).toBeVisible();
      await expect
        .poll(() =>
          overview.evaluate((surface) => {
            const box = surface.getBoundingClientRect();
            const composer = document
              .querySelector('[data-composer-input]')
              ?.getBoundingClientRect();
            const controls = [...surface.querySelectorAll('button')];
            return {
              inside:
                box.left >= 0 &&
                box.top >= 0 &&
                box.right <= innerWidth &&
                box.bottom <= innerHeight,
              overflow: Math.max(
                surface.scrollWidth - surface.clientWidth,
                document.documentElement.scrollWidth - innerWidth
              ),
              coversInput:
                !composer ||
                !(
                  box.bottom <= composer.top ||
                  box.left >= composer.right ||
                  box.right <= composer.left
                ),
              reachable:
                controls.length > 0 &&
                controls.every((button) => {
                  const rect = button.getBoundingClientRect();
                  return button.contains(
                    document.elementFromPoint(
                      rect.left + rect.width / 2,
                      rect.top + rect.height / 2
                    )
                  );
                }),
            };
          })
        )
        .toEqual({ inside: true, overflow: 0, coversInput: false, reachable: true });
      const axe = await new AxeBuilder({ page })
        .include('[data-session-overview-surface]')
        .setLegacyMode()
        .analyze();
      expect(
        axe.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
      ).toEqual([]);
      await failed.focus();
      await page.keyboard.press('Enter');
      const timeline = page.locator('[data-timeline-explorer]');
      const detail = timeline.locator('[data-timeline-detail-key="item:subagent:failed"]');
      await expect(detail).toBeVisible();
      await expect(page.locator('[data-shell-sidebar-row]')).toHaveAttribute(
        'data-shell-sidebar-open',
        String(layout === 'docked')
      );
      await expect(
        timeline.getByText('Verification failed on item 17', { exact: true })
      ).toBeVisible();
      await expect(timeline).not.toContainText('Successful sibling output');
      await timeline.getByRole('button', { name: /返回时间线|Back to timeline/u }).press('Enter');
      await timeline.locator('[data-timeline-event-key="item:subagent:success"]').press('Enter');
      await expect(timeline).toContainText('Successful sibling output');
      await activateFixtureSession(page, 'Independent check');
      await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
        'data-oria-core-active-session-id',
        other
      );
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await expect(overview).toBeVisible();
      await expect(overview.getByRole('button', { name: /^(子智能体|Subagents)/u })).toHaveCount(0);
      await expect(page.getByText('Verification failed on item 17')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(overview).toHaveCount(0);
    });
  });
}
