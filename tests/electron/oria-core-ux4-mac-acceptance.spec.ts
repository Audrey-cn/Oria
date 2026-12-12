import { expect, test, type Page, type ElectronApplication } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';

async function openCompactPreview(page: Page, app: ElectronApplication) {
  const chip = page.locator('[data-inline-file-chip][title$="demo-note.md"]');
  await expect(chip).toBeVisible({ timeout: 15000 });
  const sideToggle = page.locator('[data-shell-toggle-right-panel]');
  if ((await sideToggle.getAttribute('aria-pressed')) !== 'true') await sideToggle.click();
  const workspace = page.locator('[data-oria-core-desktop-workspace]');
  await expect(workspace).toBeVisible();
  // Compact layouts route previews to Quick Look. Wide layouts use the workspace.
  const resize = async (width: number) => {
    await app.evaluate(({ BrowserWindow }, w) => {
      const win =
        BrowserWindow.getAllWindows().find((candidate) => candidate.isVisible()) ??
        BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(0, 0);
      win.setContentSize(w, 800, false);
      win.webContents.setZoomFactor(1);
    }, width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  };

  await resize(540);
  await expect(sideToggle).toBeHidden();
  await chip.click();
  const overlay = page.locator('[data-artifact-quick-look]');
  await expect(overlay).toBeVisible();
  // Restore the dock under the open portal to check clipping and hit testing.
  await resize(1440);
  await expect(workspace).toBeVisible();
  await expect(overlay).toBeVisible();
  return overlay;
}

test('Quick Look portals above the right panel; denied open shows an error', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'artifacts-inline-preview',
    },
  });
  try {
    const { page, app } = launched;

    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    await page.locator('[data-composer-input]').fill('Produce demo files');
    await page.locator('[data-composer-input]').press('Enter');

    const overlay = await openCompactPreview(page, app);
    const parentIsBody = await overlay.evaluate((el) => el.parentElement === document.body);
    expect(parentIsBody).toBe(true);

    const box = await overlay.boundingBox();
    expect(box).toBeTruthy();
    const viewport = await page.evaluate(() => innerWidth);
    expect(box!.width).toBeGreaterThan(viewport * 0.85);

    await page.screenshot({
      path: test.info().outputPath('ux4-mac-quicklook-above-panel.png'),
      fullPage: true,
    });

    // Force openPath denial with structured code; UI localizes to Chinese / English.
    await app.evaluate(({ ipcMain }) => {
      const channel = 'app:open-file-path';
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({
        ok: false,
        code: 'outside-workspace',
        error: 'Path is outside the session workspace or products.',
      }));
    });
    await page.locator('[data-quick-look-open-default]').click();
    await expect(page.locator('[data-quick-look-action-error]')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('[data-quick-look-action-error]')).toContainText(
      /该文件不在本会话的工作区或产物中，已拦截|outside the session workspace or products/i
    );

    await page.locator('[data-quick-look-close]').click();
  } finally {
    await launched.cleanup();
  }
});

test('open-file-path denial localizes missing-file code', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'artifacts-inline-preview',
    },
  });
  try {
    const { page, app } = launched;
    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    await page.locator('[data-composer-input]').fill('Produce demo files');
    await page.locator('[data-composer-input]').press('Enter');
    await openCompactPreview(page, app);

    await app.evaluate(({ ipcMain }) => {
      const channel = 'app:open-file-path';
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({
        ok: false,
        code: 'missing',
        error: 'File is missing or was moved.',
      }));
    });
    await page.locator('[data-quick-look-open-default]').click();
    await expect(page.locator('[data-quick-look-action-error]')).toContainText(
      /文件不存在或已被移动|missing or was moved/i
    );
  } finally {
    await launched.cleanup();
  }
});
