import { test, expect } from '@playwright/test';
import type { ElectronApplication, Page } from 'playwright';
import { launchInitializedApp } from './electron-launch';
import { openDesktopLogs } from './desktop-settings';

let app: ElectronApplication;
let page: Page;
let cleanup: () => Promise<void>;
type ElectronTestWindow = Window & { electronAPI: NonNullable<Window['electronAPI']> };

test.beforeAll(async () => {
  const launched = await launchInitializedApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
  });
  app = launched.app;
  page = launched.page;
  cleanup = launched.cleanup;
});

test.afterAll(async () => {
  await cleanup?.();
});

test.describe('Electron Smoke Tests', () => {
  test('app launches and shows main window', async () => {
    expect(page).toBeDefined();
    const title = await page.title();
    expect(title).toBeTruthy();
  });

  test('main window has correct dimensions', async () => {
    const bounds = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((item) => {
        const url = item.webContents.getURL();
        return !url.startsWith('devtools://') && !url.startsWith('chrome-devtools://');
      });
      return window?.getBounds();
    });
    expect(bounds).toBeDefined();
    expect(bounds!.width).toBeGreaterThanOrEqual(800);
    expect(bounds!.height).toBeGreaterThanOrEqual(600);
  });

  test('electronAPI is exposed to renderer', async () => {
    const hasApi = await page.evaluate(() => {
      return typeof (window as ElectronTestWindow).electronAPI === 'object';
    });
    expect(hasApi).toBe(true);
  });

  test('sidebar control is available', async () => {
    const row = page.locator('[data-shell-sidebar-row]');
    await expect(row).toHaveAttribute('data-shell-sidebar-open', /^(true|false)$/);
    const open = (await row.getAttribute('data-shell-sidebar-open')) === 'true';
    const toggle = page.locator(
      open ? '[data-sidebar-toggle]' : '[data-shell-toggle-sidebar]:not([data-sidebar-toggle])'
    );
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAccessibleName(
      open ? /^(Hide sidebar|隐藏边栏)$/u : /^(Show sidebar|显示边栏)$/u
    );
  });

  test('input area is visible', async () => {
    const input = page.locator('[data-composer-input]');
    await expect(input).toBeVisible({ timeout: 10_000 });
  });

  test('can type in input area', async () => {
    const textarea = page.locator('[data-composer-input]').first();
    await textarea.fill('Hello, Electron!');
    const value = await textarea.inputValue();
    expect(value).toBe('Hello, Electron!');
  });

  test('IPC channels respond', async () => {
    const settings = await page.evaluate(() => window.electronAPI.modelSettings!.get());
    expect(settings).toBeDefined();
  });

  test('session store works', async () => {
    const sessions = await page.evaluate(() => window.electronAPI.store!.getSessions());
    expect(Array.isArray(sessions)).toBe(true);
  });

  test('notification system works', async () => {
    const supported = await page.evaluate(() => window.electronAPI.notifications!.isSupported());
    expect(typeof supported).toBe('boolean');
  });

  test('logger is accessible', async () => {
    await page.evaluate(() =>
      window.electronAPI.logger!.writeLog('info', 'test', 'Smoke test log message')
    );
  });

  test('Escape closes Settings when the progress summary is suppressed', async () => {
    await page.evaluate(async () => {
      const { logger, oriaCore } = window.electronAPI;
      const { sessionId } = await oriaCore.createSession({
        workspaceKind: 'projectless',
        title: 'Settings Escape fixture',
      });
      await oriaCore.submitPrompt({ sessionId, text: 'persist fixture' });
      await oriaCore.closeSession(sessionId);
      await logger!.writeLog('info', 'settings-regression', 'Visible settings log');
    });
    await page.reload();
    await page
      .locator('[data-sidebar-thread-row]')
      .filter({ hasText: 'Settings Escape fixture' })
      .locator('button')
      .first()
      .click();
    const overview = page.locator('[data-session-overview-trigger]');
    await expect(overview).toBeVisible();
    if ((await overview.getAttribute('aria-expanded')) === 'true') await overview.click();
    await expect(overview).toHaveAttribute('aria-expanded', 'false');

    const logs = await openDesktopLogs(page);
    const overlay = page.locator('[data-settings-overlay]');
    await expect(overlay).toBeVisible();
    await expect(logs.getByText('Visible settings log', { exact: true })).toBeVisible();
    await expect(
      page.locator('[data-session-overview-surface], [data-progress-dock], [data-status-inspector]')
    ).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
    await expect(page.locator('[data-composer-input]')).toBeVisible();
  });
});
