import { expect, test as base, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchInitializedApp } from './electron-launch';
import { assertAccessible, resizeWorkbench } from './oria-core-accessibility';
import { openDesktopSettings } from './desktop-settings';

type Workbench = Awaited<ReturnType<typeof launchInitializedApp>>;
const test = base.extend<{ workbench: Workbench }>({
  // Each test must run independently, even when another accessibility check fails.
  // eslint-disable-next-line no-empty-pattern
  workbench: async ({}, runTest, testInfo) => {
    const cwd = testInfo.outputPath('workspace');
    await mkdir(cwd, { recursive: true });
    const statePath = testInfo.outputPath('gateway-state.json');
    const title = 'Timeline evidence';
    const file = join(cwd, 'inspection.md');
    await writeFile(file, '# Inspection report\n');
    const todos = [
      { content: 'Inspect event flow', status: 'completed' },
      { content: 'Verify Electron output', status: 'in_progress' },
    ];
    const messages = [
      { role: 'user', content: 'Inspect the report' },
      ...Array.from({ length: 17 }, (_, i) => ({
        role: 'tool',
        tool_id: `check-${i}`,
        name: 'read_file',
        args: { path: `source-${i}.md` },
        result: i === 0 ? 'No such file' : `Checked source ${i}`,
        is_error: i === 0,
        status: i === 0 ? 'error' : 'complete',
      })),
      {
        role: 'tool',
        tool_id: 'plan',
        name: 'todo',
        args: { todos },
        result: { todos },
        status: 'complete',
      },
      {
        role: 'tool',
        tool_id: 'write',
        name: 'write_file',
        args: { path: file },
        result: {
          output: 'Wrote ' + file,
          turn_item: {
            itemId: 'report-file',
            type: 'artifact',
            phase: 'complete',
            title: 'Report',
            target: { type: 'file', value: file, title: 'inspection.md' },
          },
        },
        status: 'complete',
      },
      { role: 'assistant', content: 'Ready for review.' },
    ];
    await writeFile(
      statePath,
      JSON.stringify({
        projects: [
          { id: cwd, path: cwd, label: 'Review', profile: null, is_auto: true, visible: true },
        ],
        sessions: [
          {
            session_id: 'timeline-review',
            title,
            workspace_kind: 'project',
            project_id: cwd,
            cwd,
            profile: null,
            updated_at: new Date().toISOString(),
            archived: false,
            pinned: false,
            messages,
          },
        ],
      })
    );
    const launched = await launchInitializedApp({
      env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath },
    });
    try {
      const { app, page } = launched;
      await resizeWorkbench(app, page, 1440, 900);
      const row = page.locator('[data-sidebar-thread-row]').filter({ hasText: title });
      await expect(row).toHaveAttribute('data-sidebar-session-id', 'timeline-review');
      // The old Context toolbar and Progress dock are gone. Core still restores
      // both explorer tabs, and hydrates their contents from session history.
      await page.evaluate(() =>
        localStorage.setItem(
          'new-cc:workspace-topology:v1',
          JSON.stringify({
            'timeline-review': {
              right: { tabIds: ['context', 'timeline'], activeTabId: 'timeline' },
            },
          })
        )
      );
      await page.reload();
      await row.click();
      await expect(page.getByText('Ready for review.', { exact: true })).toBeVisible();
      const toggle = page.locator('[data-shell-toggle-right-panel]');
      if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
      await expect(page.locator('[data-timeline-explorer]')).toBeInViewport();
      await runTest(launched);
      expect(launched.rendererErrors).toEqual([]);
    } finally {
      await launched.cleanup();
    }
  },
});

async function selectExplorer(page: Page, kind: 'context' | 'timeline') {
  const tab = page.locator(`[role="tab"][data-oria-core-workspace-tab="${kind}"]`);
  await expect(tab).toHaveCount(1);
  await tab.press('Enter');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const panel = page.locator(`[role="tabpanel"][data-tab-id="${kind}"]`);
  await expect(panel).toBeInViewport();
  await expect(panel.locator(`[data-${kind}-explorer]`)).toBeVisible();
  await expect
    .poll(() =>
      panel.evaluate((element) =>
        [document.documentElement, document.body, element].every(
          (e) => e.scrollWidth <= e.clientWidth
        )
      )
    )
    .toBe(true);
  return panel;
}

test('Core restores singleton explorers, reports model capacity and adapts to compact windows', async ({
  workbench: { app, page },
}) => {
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ]) {
    await resizeWorkbench(app, page, width, height);
    const context = await selectExplorer(page, 'context');
    const model = context.locator('[data-current-model-context]');
    await expect(model).toContainText('fixture/default');
    await expect(model).toContainText('32000');
    await expect(model).toContainText('30400');
    await expect(context).toContainText(/No context snapshot|当前运行还没有上下文快照/u);
    await expect(context.getByRole('progressbar')).toHaveCount(0);
    await selectExplorer(page, 'timeline');
  }
  await resizeWorkbench(app, page, 800, 600);
  await expect(page.locator('[data-shell-toggle-right-panel]')).toBeHidden();
  // A zero-width panel at the viewport edge can still intersect with ratio 1.
  await expect(page.locator('[data-shell-right-surface-slot]')).toHaveJSProperty('inert', true);
  await expect(page.locator('[data-timeline-explorer]')).toBeHidden();
  await expect(page.locator('[data-composer-input]')).toBeInViewport();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBe(0);
  await resizeWorkbench(app, page, 1440, 900);
  await selectExplorer(page, 'context');
  await selectExplorer(page, 'timeline');
  await page.locator('[data-oria-core-workspace-add-tab]').click();
  const launcher = page.locator('[data-oria-core-new-tab-page]');
  await expect(launcher).toBeInViewport();
  await expect(launcher).not.toContainText(/out\/renderer\/index\.html|file:\/\//u);
  const settings = await openDesktopSettings(page);
  await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
  await expect(settings.locator('[data-settings-view="skills-plugins"]')).toBeVisible();
  await expect(settings.locator('[data-oria-core-hub-panel-mode="embedded"]')).toBeVisible();
});

test('Core retains all 19 events, restores detail focus and opens a structured file in the session workspace', async ({
  workbench: { page, app },
}) => {
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ]) {
    await resizeWorkbench(app, page, width, height);
    const panel = await selectExplorer(page, 'timeline');
    const rows = panel.locator('[data-timeline-event-key]');
    await expect(rows).toHaveCount(19);
    expect(
      await rows.evaluateAll((items) =>
        items.map((item) => item.getAttribute('data-timeline-event-key'))
      )
    ).toEqual([
      ...Array.from({ length: 17 }, (_, i) => `step:check-${i}`),
      'step:plan',
      'item:report-file',
    ]);
    await expect(rows.first()).toContainText(/失败|错误|Error|Failed/u);
    await expect(rows.nth(1)).toContainText(/已完成|Complete/u);
    const markerColors = await rows
      .locator('[data-timeline-status-marker]')
      .evaluateAll((markers) => markers.map((m) => getComputedStyle(m).backgroundColor));
    expect(markerColors[0]).not.toBe(markerColors[1]);
    const artifact = panel.locator('[data-timeline-event-key="item:report-file"]');
    const detail = panel.locator('[data-timeline-detail-key="item:report-file"]');
    await artifact.press('Enter');
    await expect(detail).toBeFocused();
    await detail.press('Escape');
    await expect(artifact).toBeFocused();
    await artifact.click();
    await expect(detail).toBeFocused();
    await panel
      .getByRole('button', { name: /Open inspection\.md file|打开\s*inspection\.md\s*文件/iu })
      .click();
    const preview = page.locator('[data-oria-core-file-preview]');
    await expect(preview.getByRole('heading', { name: 'Inspection report' })).toBeVisible();
    await expect(page.locator('[data-oria-core-workspace-tab^="file:"]')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(preview.locator('[data-oria-core-file-preview-open]')).toBeVisible();
    // Wait for the expanding pane to settle before choosing the inline or overflow action.
    await preview.locator('[data-oria-core-file-preview-open]').click({ trial: true });
    const more = preview.locator('[data-oria-core-file-more]');
    if (await more.isVisible()) await more.click();
    await expect(page.locator('[data-oria-core-file-preview-reveal]:visible')).toBeVisible();
    if (await more.isVisible()) await page.keyboard.press('Escape');
    await selectExplorer(page, 'timeline');
    await panel.getByRole('button', { name: /Back to timeline|返回时间线/u }).click();
    await expect(artifact).toBeFocused();
  }
});

test('Core applies reduced motion and forced colors to the active explorer', async ({
  workbench: { page },
}) => {
  for (const kind of ['timeline', 'context'] as const) {
    const panel = await selectExplorer(page, kind);
    const target = panel
      .locator(kind === 'timeline' ? '[data-timeline-event-key]' : '[data-current-model-context]')
      .first();
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'none' });
    expect(
      await target.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.transitionDuration, style.animationDuration, style.scrollBehavior];
      })
    ).toEqual(['0s', '0s', 'auto']);
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
    expect(
      await panel.locator(`[data-${kind}-explorer]`).evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.borderTopStyle, style.borderTopWidth, style.forcedColorAdjust];
      })
    ).toEqual(['solid', '1px', 'auto']);
    if (kind === 'timeline') {
      const marker = target.locator('[data-timeline-status-marker]');
      await expect(marker).toHaveCSS('forced-color-adjust', 'none');
      await expect(marker).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    }
    await page.emulateMedia({ forcedColors: 'none' });
  }
});

test('Core Context, Timeline list and detail and the restored deliverable have no serious or critical Axe violations', async ({
  workbench: { page },
}) => {
  await assertAccessible(page, '[data-timeline-explorer]');
  await page.locator('[data-timeline-event-key="item:report-file"]').click();
  await assertAccessible(page, '[data-timeline-explorer]');
  await selectExplorer(page, 'context');
  await assertAccessible(page, '[data-context-explorer]');
  await assertAccessible(page, '[data-deliverable-pill]');
});

test('Core restores task progress and the generated file alongside the answer after reload', async ({
  workbench: { page },
}) => {
  const process = page.locator('[data-oria-core-process-block]');
  await expect(process).toHaveAttribute('data-tool-count', '19');
  await expect(process).toHaveJSProperty('open', false);
  await process.locator(':scope > summary').press('Enter');
  await expect(process).toHaveJSProperty('open', true);
  const card = page.locator('[data-workbench-steps-card]');
  await expect(card).toContainText('1/2');
  const control = card.locator('[aria-expanded]');
  if ((await control.getAttribute('aria-expanded')) === 'false') await control.click();
  await expect(card.locator('[data-workbench-step-status="done"]')).toBeVisible();
  await expect(card.locator('[data-workbench-step-status]')).toHaveText([
    /Inspect event flow/u,
    /Verify Electron output/u,
  ]);
  const file = page.locator('[data-deliverable-pill][title$="inspection.md"]');
  await expect(file).toBeVisible();
  await file.click();
  await expect(
    page
      .locator('[data-oria-core-file-preview]')
      .getByRole('heading', { name: 'Inspection report' })
  ).toBeVisible();
  await page.reload();
  await page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Timeline evidence' }).click();
  await expect(file).toBeVisible();
  // Explicit disclosure choices survive renderer reload for the same turn.
  await expect(process).toHaveJSProperty('open', true);
  await expect(card).toBeVisible();
  await expect(control).toHaveAttribute('aria-expanded', 'true');
  await expect(card).toContainText('1/2');
});
