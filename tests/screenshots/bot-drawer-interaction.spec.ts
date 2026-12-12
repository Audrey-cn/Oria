import { expect, test } from '@playwright/test';

test('a floating Bot drawer keeps a growing composer, Send and Stop reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 850, height: 620 });
  await page.goto('/tests/screenshots/fixtures/object-bots.html?review=timeline');
  const title = page.locator('.bot-header-identity:visible');
  const drawer = page.locator('.bot-drawer:visible');
  const form = page.locator('.bot-composer-area:visible');
  const input = form.locator('textarea');
  await title.click();
  await expect(drawer).toHaveCSS('position', 'absolute');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(title).toBeFocused();
  await title.click();
  const draft = '整理这周的笔记\n合并重复项\n列出待办';
  await input.fill(draft);
  await expect
    .poll(async () => {
      const [panel, composer] = await Promise.all([drawer.boundingBox(), form.boundingBox()]);
      return panel && composer && panel.y + panel.height <= composer.y + 1;
    })
    .toBe(true);
  await input.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
  await title.click();
  await form.locator('button[type="submit"]').click();
  const stop = form.locator('.bot-send--stop');
  await expect(drawer).toBeVisible();
  await stop.click();
  await expect(stop).toBeHidden();
  await expect(drawer).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(drawer).toHaveCSS('position', 'static');
  await drawer.getByRole('tab').first().press('Escape');
  await expect(title).toBeFocused();
});
