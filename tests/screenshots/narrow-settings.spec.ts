import { expect, test, type Page } from '@playwright/test';

async function openGeneralSettings(page: Page) {
  await page.goto('/tests/screenshots/fixtures/settings-shell.html');
  const settings = page.locator('[data-settings-shell]');
  await settings.locator('[data-settings-nav-item="general"]').click();
  return settings;
}

test('Settings switches panes at its own available width', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  const settings = await openGeneralSettings(page);
  const directory = settings.locator('[data-settings-directory]');
  const detail = settings.locator('[data-settings-detail]');
  await expect(directory).toBeVisible();

  await settings.evaluate((element) => element.style.setProperty('width', '550px'));
  await expect(directory).toBeHidden();
  await expect(detail).toBeVisible();
  expect(await detail.evaluate((element) => element.offsetWidth)).toBe(550);

  await settings.evaluate((element) => element.style.setProperty('width', '560px'));
  await expect(directory).toBeVisible();
  await expect(detail).toBeVisible();
  expect(await detail.evaluate((element) => element.offsetWidth)).toBe(320);
});

test('narrow Settings keeps the detail scrollable and restores keyboard search', async ({
  page,
}) => {
  await page.setViewportSize({ width: 559, height: 300 });
  const settings = await openGeneralSettings(page);
  const directory = settings.locator('[data-settings-directory]');
  const detail = settings.locator('[data-settings-detail]');
  const search = directory.getByRole('searchbox');

  await expect(detail).toBeFocused();
  const dimensions = await detail.evaluate((element) => ({
    pane: element.clientHeight,
    shell: element.parentElement!.clientHeight,
    content: element.scrollHeight,
  }));
  expect(dimensions.pane).toBe(dimensions.shell);
  expect(dimensions.content).toBeGreaterThan(dimensions.pane);

  await page.keyboard.press('Control+f');
  await expect(search).toBeFocused();
  await expect(detail).toBeHidden();
  await search.fill('archive');
  await directory.getByRole('button', { name: 'Archived chats' }).first().click();
  await expect(detail).toBeFocused();
  await expect(directory).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('archive');
  await expect(detail).toBeHidden();
});
