import { expect, test } from '@playwright/test';

const fixture = '/tests/screenshots/fixtures/object-bots.html';

test('restores an open tool record after another Bot and a Workbench round trip', async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('oria-bot-show-process:v1', '1');
    sessionStorage.setItem(
      'preview-paper-boat',
      JSON.stringify([
        { role: 'user', rowId: 1, content: '查询笔记' },
        {
          role: 'assistant',
          rowId: 2,
          turnId: 'notes-turn',
          content: '已找到笔记。',
          toolCalls: [
            { id: 'notes-call', name: 'search', status: 'complete', summary: '查找河岸笔记' },
          ],
        },
      ])
    );
  });
  await page.goto(fixture);
  const rail = page.locator('.bot-rail .bot-card');
  const toggle = page.locator('.bot-turn-process-toggle:visible');
  const details = page.getByText('查找河岸笔记', { exact: true });
  await expect(rail).toHaveCount(9, { timeout: 15000 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(details).toBeVisible();
  await rail.nth(1).click();
  await expect(details).toBeHidden();
  await rail.first().click();
  await expect(details).toBeVisible();
  await page.locator('[data-shell-mode-toggle="workbench"]:visible').click();
  await expect(details).toBeHidden();
  await page.locator('[data-shell-mode-toggle="bots"]:visible').click();
  await expect(details).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
});

test('cold history keeps the destination composer usable without sending early', async ({
  page,
}) => {
  // Select the last conversation before the browser gets idle time to prefetch it.
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 1;
  });
  await page.goto(fixture);
  const rail = page.locator('.bot-rail .bot-card');
  const composer = page.locator('.bot-composer');
  const textarea = composer.locator('textarea');
  await expect(rail).toHaveCount(9);
  await expect(page.locator('.bot-turn-object-portrait:visible').first()).toBeVisible();
  await page.evaluate(() => {
    const core = window.electronAPI.oriaCore;
    const getHistory = core.getHistory.bind(core);
    const gate = new Promise<void>((resolve) => {
      window.addEventListener('test:release-history', () => resolve(), { once: true });
    });
    core.getHistory = async (id, ...options) => {
      await gate;
      return getHistory(id, ...options);
    };
  });
  await rail.last().click();
  await expect(rail.last()).toHaveAttribute('aria-current', 'true');
  await expect(textarea).toBeEditable();
  await expect(composer.locator('.bot-composer-attach')).toHaveCSS('opacity', '1');
  await expect(composer.locator('.bot-send--voice')).toHaveCSS('opacity', '1');
  await textarea.fill('只属于这个对话的草稿');
  const send = composer.locator('button[type="submit"]');
  await expect(send).toBeDisabled();
  await textarea.press('Enter');
  await expect(textarea).toHaveValue('只属于这个对话的草稿');
  await rail.first().click();
  await expect(textarea).toHaveValue('');
  await rail.last().click();
  await expect(textarea).toHaveValue('只属于这个对话的草稿');
  await page.evaluate(() => window.dispatchEvent(new Event('test:release-history')));
  await expect(send).toBeEnabled();
  await expect(textarea).toHaveValue('只属于这个对话的草稿');
});

test('restoring a Bot inspector keeps sidebar slots and the destination header stationary', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1380, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(fixture);
  const rail = page.locator('.bot-rail .bot-card');
  await expect(rail).toHaveCount(9);
  const second = rail.nth(1);
  const originalY = await second.evaluate((row) => row.getBoundingClientRect().top);
  await page.locator('.bot-header-identity:visible').click();
  const settings = page.locator('.bot-drawer:visible').getByRole('tab').last();
  await settings.click();
  await expect(settings).toHaveAttribute('aria-selected', 'true');
  expect(await second.evaluate((row) => row.getBoundingClientRect().top)).toBe(originalY);

  await second.click();
  await expect(second).toHaveAttribute('aria-current', 'true');
  const frames = await rail.first().evaluate(async (row) => {
    const header = document.querySelector<HTMLElement>('.bot-header-center')!;
    const samples: { x: number; flight: boolean; selected: boolean }[] = [];
    row.click();
    for (let i = 0; i < 20; i++) {
      await new Promise(requestAnimationFrame);
      samples.push({
        x: header.getBoundingClientRect().right,
        flight: !!document.querySelector('.bot-companion-portal'),
        selected: row.getAttribute('aria-current') === 'true',
      });
    }
    return samples;
  });
  expect(frames.every((frame) => frame.selected && !frame.flight)).toBe(true);
  expect(new Set(frames.map((frame) => frame.x)).size).toBe(1);
  await expect(settings).toHaveAttribute('aria-selected', 'true');
});
