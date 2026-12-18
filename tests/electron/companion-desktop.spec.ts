import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';
test('real Electron orb, composer, escape, reopening and restore', async () => {
  test.setTimeout(105000);
  const home = await mkdtemp(join(tmpdir(), 'oria-companion-test-'));
  try {
    const { page, app, cleanup, rendererErrors } = await launchInitializedApp({
      env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', ORIA_CORE_HOME: home },
    });
    try {
      const main = await app.browserWindow(page);
      const getSurface = async (mode: string) => {
        const find = () =>
          app
            .windows()
            .find(
              (w) => URL.canParse(w.url()) && new URL(w.url()).searchParams.get('mode') === mode
            );
        await expect.poll(() => !!find(), { timeout: 12000 }).toBe(true);
        return find()!;
      };
      const origin = await page.evaluate(() => {
        const api = window.electronAPI.companion;
        if (api?.surface !== 'main') throw new Error('Missing main companion API');
        api.onHomeDive(() => {
          const root = document.documentElement;
          root.dataset.arrivals = String(Number(root.dataset.arrivals ?? 0) + 1);
        });
        return performance.timeOrigin;
      });
      await main.evaluate((w) => w.close());
      const orb = await getSurface('companion');
      const pop = await getSurface('companion-popover');
      const nativePop = await app.browserWindow(pop);
      await expect.poll(() => main.evaluate((w) => w.isVisible())).toBe(false);
      await expect(orb.locator('.companion-orb')).toBeVisible({ timeout: 10000 });
      await orb.locator('.companion-orb').click();
      await expect.poll(() => nativePop.evaluate((w) => w.isVisible())).toBe(true);
      const field = pop.getByRole('textbox');
      await expect(field).toBeVisible();
      const switcher = pop.locator('.companion-target-pill');
      if (await switcher.count()) {
        await switcher.click();
        const menu = pop.getByRole('listbox');
        await expect(menu).toBeVisible();
        await expect
          .poll(() =>
            menu.evaluate((node) => {
              const rect = node.getBoundingClientRect();
              return rect.top >= 0 && rect.bottom <= window.innerHeight;
            })
          )
          .toBe(true);
        await pop.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        expect(await nativePop.evaluate((w) => w.isVisible())).toBe(true);
      }
      await field.fill('不发送的临时草稿');
      await pop.keyboard.press('Escape');
      await expect.poll(() => nativePop.evaluate((w) => w.isVisible())).toBe(false);
      await orb.locator('.companion-orb').click();
      await expect.poll(() => nativePop.evaluate((w) => w.isVisible())).toBe(true);
      await expect(field).toHaveValue('不发送的临时草稿');
      await pop
        .getByRole('button', { name: /回到主窗口|Open main window/i })
        .click({ timeout: 3500 });
      await expect.poll(() => main.evaluate((w) => w.isVisible()), { timeout: 6000 }).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-arrivals', '1');
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);

      const nativeOrb = await app.browserWindow(orb);
      await main.evaluate((w) => w.minimize());
      await expect.poll(() => nativeOrb.evaluate((w) => w.isVisible())).toBe(true);
      await orb.locator('.companion-orb').click();
      await expect.poll(() => nativePop.evaluate((w) => w.isVisible())).toBe(true);
      await pop.getByRole('button', { name: /回到主窗口|Open main window/i }).click();
      await expect.poll(() => main.evaluate((w) => w.isVisible() && !w.isMinimized())).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-arrivals', '2');
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
      await expect.poll(() => nativeOrb.evaluate((w) => w.isVisible())).toBe(false);
      expect(rendererErrors).toEqual([]);
    } finally {
      await cleanup();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
