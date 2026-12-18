import { expect, test } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';

test('privacy mask preserves the avatar-only account button geometry', async () => {
  const { page, cleanup } = await launchInitializedApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' },
  });
  try {
    const account = page.locator('.shell-dock-user-button:visible');
    const avatar = account.locator('.shell-avatar-image');
    const toggle = page.locator('[data-privacy-mask-control]:visible [aria-pressed]');
    await expect(avatar).toBeVisible();
    // A workspace path can be plain inline text. It must still be masked without reflow.
    await page.evaluate(() => {
      const row = document.createElement('div');
      row.style.cssText =
        'position:fixed;top:100px;left:100px;z-index:9999;background:white;color:black;padding:20px';
      row.innerHTML = '<span data-sensitive data-test-path>example/workspace</span>';
      document.body.append(row);
    });
    const path = page.locator('[data-test-path]');
    const initialPath = await path.boundingBox();
    const readable = await path.screenshot();
    const initial = await avatar.boundingBox();
    for (const enabled of [true, false]) {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', String(enabled));
      expect(await avatar.boundingBox()).toEqual(initial);
      await expect(account.locator('.shell-dock-user-name')).toBeHidden();
      await expect(path).toHaveCSS('filter', enabled ? 'blur(7px)' : 'none');
      expect(await path.boundingBox()).toEqual(initialPath);
      expect((await path.screenshot()).equals(readable)).toBe(!enabled);
    }
  } finally {
    await cleanup();
  }
});
