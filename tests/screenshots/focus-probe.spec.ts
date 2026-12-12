import { expect, test, type Page } from '@playwright/test';

async function openSettings(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('new-cc-settings', JSON.stringify({ language: 'zh', reduceMotion: true }));
    localStorage.setItem('new-cc-language-default-migrated-v1', '1');
  });
  await page.goto('/?mockOriaCore=1');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.locator('[data-settings-shell][data-settings-layout="page"]');
  await expect(settings).toBeVisible();
  return settings;
}

test('compatibility toolset dialog restores focus after Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.goto('/tests/screenshots/fixtures/compatibility-probes.html?toolsets');
  const trigger = page.locator('[data-toolset-detail-trigger="browser"]');
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: '浏览器工具' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Fixture Pro');
  await expect
    .poll(() => dialog.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('unsaved chat preferences show the discard confirmation before leaving', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  const settings = await openSettings(page);
  await settings.locator('[data-settings-nav-item="general"]').click();
  const reasoning = settings.locator('[data-chat-field="showReasoning"]').getByRole('switch');
  await expect(reasoning).toBeEnabled();
  const initial = await reasoning.isChecked();
  await reasoning.click();
  await expect(reasoning).toBeChecked({ checked: !initial });
  await settings.locator('[data-settings-tab="appearance"]').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('放弃更改？', { exact: true })).toBeVisible();
  await expect(dialog.getByText('放弃未保存的更改')).toHaveCount(0);
});
