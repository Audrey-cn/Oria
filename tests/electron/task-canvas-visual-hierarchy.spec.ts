import { assertAccessible, resizeWorkbench } from './oria-core-accessibility';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from 'playwright';
import { launchInitializedApp } from './electron-launch';
import { mkdir } from 'node:fs/promises';

test('Core conversation, live turn and queued follow-up retain visual hierarchy across themes and widths', async () => {
  const workspace = test.info().outputPath('project');
  await mkdir(workspace, { recursive: true });
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'turn-queue',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: test.info().outputPath('gateway-state.json'),
      NEW_CC_E2E_ORIA_CORE_PROJECT_REPO_ROOT: workspace,
    },
  });
  try {
    const { app, page, rendererErrors } = launched;
    await app.evaluate(() => {
      const mainErrors: string[] = [];
      (
        globalThis as typeof globalThis & { __taskCanvasMainErrors?: string[] }
      ).__taskCanvasMainErrors = mainErrors;
      process.on('uncaughtExceptionMonitor', (error) => mainErrors.push(String(error)));
    });
    await resizeWorkbench(app, page, 1440, 900);
    const sidebar = page.locator('[data-shell-sidebar]');
    const row = sidebar
      .locator('[data-sidebar-thread-row]')
      .filter({ hasText: 'Fixture conversation' });
    await row.click();
    const assistant = page
      .locator('[data-message-role="assistant"]')
      .filter({ hasText: 'Fixture conversation remains durable.' });
    await expect(assistant).toBeVisible();
    const input = page.locator('[data-composer-input]');
    await input.fill('Inspect the task [hold]');
    await input.press('Enter');
    const live = page.locator('[data-live-assistant-turn]');
    await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
    await input.fill('Verify the surface hierarchy');
    await input.press('Enter');
    const queued = page.locator('[data-oria-core-turn-queue-item-status="queued"]');
    await expect(queued).toContainText('Verify the surface hierarchy');
    await input.fill('Draft for next step');
    const composer = page.locator('[data-task-canvas-composer]');
    const user = page.locator('.task-canvas-user-turn');
    const queue = page.locator('[data-composer-action="queue"]');
    const stop = page.locator('[data-composer-action="stop"]');
    await expect(queue).toBeEnabled();
    await expect(user).toHaveText('Inspect the task [hold]');
    await expect(live).toContainText('Running Inspect the task [hold]');
    await expect(row.locator('[data-thread-task-status="running"]')).toBeVisible();
    await expect(row.locator('[data-sidebar-turn-queue-count]')).toHaveAttribute(
      'data-sidebar-turn-queue-count',
      '1'
    );
    const idle = sidebar
      .locator('[data-sidebar-thread-row]')
      .filter({ hasText: 'Cold queue hydration' });
    await expect(idle).toBeVisible();
    await expect(idle.locator('[data-thread-task-status="running"]')).toHaveCount(0);
    await expect(sidebar.locator('[data-sidebar-activity-trigger]')).toHaveCount(0);
    const themes = new Map<number, string>();
    for (const [theme, width, height] of [
      ['light', 1440, 900],
      ['dark', 1440, 900],
      ['light', 800, 700],
      ['dark', 800, 700],
    ] as const) {
      await setTheme(page, theme);
      await resizeWorkbench(app, page, width, height);

      const overview = page.locator('[data-session-overview-surface]');
      if (width === 1440) {
        await expect(overview).toBeInViewport();
        await assertSeparated(overview, composer);
      } else await expect(overview).toBeHidden();
      for (const surface of [user, assistant, live, queued, composer])
        await expect(surface).toBeInViewport();
      await assertSeparated(live, composer);
      await assertSeparated(assistant, composer);
      const [bubbleStyle, queuedStyle, composerStyle] = await Promise.all([
        user.evaluate(readSurfaceStyle),
        queued.evaluate(readSurfaceStyle),
        composer.evaluate(readSurfaceStyle),
      ]);
      expect(bubbleStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
      expect(hasPaintedBorder(queuedStyle)).toBe(true);
      expect(hasPaintedBorder(composerStyle)).toBe(true);
      expect(composerStyle.boxShadow).not.toBe('none');
      expect(queuedStyle.backgroundColor).not.toBe(composerStyle.backgroundColor);
      if (theme === 'light') themes.set(width, composerStyle.backgroundColor);
      else expect(composerStyle.backgroundColor).not.toBe(themes.get(width));
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: test.info().outputPath(`task-canvas-${theme}-${width}x${height}.png`),
        animations: 'disabled',
      });
      await assertAccessible(page, '[data-message-list-shell]');
      await assertAccessible(page, '[data-composer-shell]');
    }
    // Enter keyboard modality before checking :focus-visible, even on macOS.
    await input.press('Tab');
    const remove = queued.getByRole('button', { name: /Delete queued message|删除排队的消息/u });
    await assertFocusedCenterHit(remove, 'queue removal');
    await assertFocusedCenterHit(queue, 'queue control');
    await assertFocusedCenterHit(stop, 'primary stop control');
    expect(rendererErrors).toEqual([]);
    expect(
      await app.evaluate(
        () =>
          (globalThis as typeof globalThis & { __taskCanvasMainErrors?: string[] })
            .__taskCanvasMainErrors ?? []
      )
    ).toEqual([]);
  } finally {
    await launched.cleanup();
  }
});

function readSurfaceStyle(element: Element) {
  const style = getComputedStyle(element);
  return {
    borderColor: style.borderColor,
    borderStyle: style.borderStyle,
    borderWidth: style.borderWidth,
    backgroundColor: style.backgroundColor,
    boxShadow: style.boxShadow,
  };
}

function hasPaintedBorder(style: ReturnType<typeof readSurfaceStyle>) {
  return (
    style.borderStyle !== 'none' &&
    style.borderWidth.split(' ').some((width) => Number.parseFloat(width) > 0) &&
    style.borderColor !== 'rgba(0, 0, 0, 0)'
  );
}

async function assertSeparated(first: Locator, second: Locator) {
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([first.boundingBox(), second.boundingBox()]);
      return Boolean(
        a &&
        b &&
        (a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y)
      );
    })
    .toBe(true);
}

async function setTheme(targetPage: Page, theme: 'dark' | 'light') {
  await targetPage.evaluate((nextTheme) => {
    document.documentElement.setAttribute('data-mode', nextTheme);
    document.documentElement.style.colorScheme = nextTheme;
  }, theme);
}

async function assertFocusedCenterHit(locator: ReturnType<Page['locator']>, label: string) {
  await expect(locator).toBeVisible();
  const beforeFocus = await locator.evaluate(readFocusStyle);
  await locator.focus();
  await expect(locator).toBeFocused();
  const afterFocus = await locator.evaluate(readFocusStyle);
  const { hit, width, height } = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const point = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      hit: Boolean(point && (point === element || element.contains(point))),
      width: rect.width,
      height: rect.height,
    };
  });
  expect(width, `${label} width`).toBeGreaterThanOrEqual(28);
  expect(height, `${label} height`).toBeGreaterThanOrEqual(28);
  expect(afterFocus, `${label} must expose a visible focus delta`).not.toEqual(beforeFocus);
  expect(hit).toBe(true);
}

function readFocusStyle(element: Element) {
  const style = getComputedStyle(element);
  return {
    outlineColor: style.outlineColor,
    outlineStyle: style.outlineStyle,
    outlineWidth: style.outlineWidth,
    boxShadow: style.boxShadow,
    borderColor: style.borderColor,
  };
}
