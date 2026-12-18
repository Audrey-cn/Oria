import { expect, test } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';

test('background mode without companion keeps the workbench and draft on return', async () => {
  const { app, page, cleanup } = await launchInitializedApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' },
  });
  try {
    const main = await app.browserWindow(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    const enabled = await page.evaluate(async () => {
      const result = await window.electronAPI.store?.syncPreferences(
        { closeToCompanion: false, windowCloseBehavior: 'keep_daemon' },
        false
      );
      return result?.ok && result.settings.closeToCompanion === false;
    });
    expect(enabled).toBe(true);
    await expect(page.locator('.app-boot-splash')).toHaveCount(0);
    const input = page.locator('[data-composer-input]:visible').first();
    await input.fill('保留这个草稿');
    const origin = await page.evaluate(() => {
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (
              node instanceof Element &&
              (node.matches('.app-boot-splash') || node.querySelector('.app-boot-splash'))
            ) {
              document.documentElement.dataset.rebooted = 'true';
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
      return performance.timeOrigin;
    });
    const actions = process.platform === 'darwin' ? ['restore', 'activate', 'close'] : ['restore'];
    for (const action of actions) {
      if (action === 'close') {
        await main.evaluate((w) => w.close());
      } else {
        await main.evaluate((w) => w.minimize());
        await expect.poll(() => main.evaluate((w) => w.isMinimized())).toBe(true);
      }
      await expect.poll(() => main.evaluate((w) => w.isDestroyed() || !w.isVisible())).toBe(true);
      expect(await main.evaluate((w) => w.isDestroyed()), action).toBe(false);
      if (action === 'restore') await main.evaluate((w) => w.restore());
      else await app.evaluate(({ app }) => app.emit('activate'));
      await expect
        .poll(() => main.evaluate((w) => !w.isDestroyed() && w.isVisible() && !w.isMinimized()), {
          message: action,
        })
        .toBe(true);
      await expect(input).toHaveValue('保留这个草稿');
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
      await expect(page.locator('html')).not.toHaveAttribute('data-rebooted', 'true');
    }
  } finally {
    await cleanup();
  }
});
