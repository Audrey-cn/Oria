import { expect, type Page } from '@playwright/test';

export async function openDesktopSettings(page: Page) {
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await page.locator('.shell-dock-user-button:visible').click();
  const settings = page.locator('[data-settings-shell][data-settings-layout="page"]');
  await expect(settings).toBeVisible();
  return settings;
}

export async function openDesktopLogs(page: Page) {
  const settings = await openDesktopSettings(page);
  await settings.locator('[data-settings-utility-item="about"]').click();
  await settings.locator('[data-settings-tab="diagnostics"]').click();
  const diagnostics = settings.locator('[data-settings-view="diagnostics"]');
  const logs = diagnostics
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^(Application Logs|应用日志)$/u }) });
  await logs.locator('summary').click();
  await expect(logs).toHaveAttribute('open', '');
  return logs;
}
