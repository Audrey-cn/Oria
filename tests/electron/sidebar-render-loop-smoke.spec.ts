import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import { launchInitializedApp } from './electron-launch';
import { openDesktopLogs } from './desktop-settings';

let page: Page;
let cleanup: () => Promise<void>;
let rendererErrors: string[];

test.beforeAll(async () => {
  const launched = await launchInitializedApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore', NEW_CC_E2E_ORIA_CORE_MODE: 'ready' },
  });
  page = launched.page;
  cleanup = launched.cleanup;
  rendererErrors = launched.rendererErrors;
});

test.afterAll(async () => {
  await cleanup?.();
});

test.describe('R5-1 sidebar render-loop real-machine smoke (Battle C fix)', () => {
  test('expands the sidebar, churns state and opens the settings shell with zero render-loop errors', async () => {
    // R5-1 回归（登记册 docs/codex-alignment/2026-08-27-settings-shell-gap-registry.md）：
    // 修复前 mock 预览每秒 ~25 次 "Maximum update depth exceeded"（定位栈 =
    // dispatchSetState ← commitHookPassiveMountEffects）。本冒烟在真机 Electron
    // （生产 bundle + 真实 preload API，含 2026-08-30 Battle C 修复）驱动侧栏
    // 展开/新建会话/设置 overlay 开合，并在被动 effect 结算窗口后断言整个会话
    // 渲染器 console 零深度错误、零 pageerror。
    const row = page.locator('[data-shell-sidebar-row]');
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    if ((await row.getAttribute('data-shell-sidebar-open')) === 'true') {
      await row.locator('[data-sidebar-toggle]').click();
      await expect(row).toHaveAttribute('data-shell-sidebar-open', 'false');
    }
    await page.locator('[data-shell-toggle-sidebar]:not([data-sidebar-toggle])').click();
    await expect(row).toHaveAttribute('data-shell-sidebar-open', 'true');
    const sidebar = page.locator('[data-shell-sidebar]');
    await expect(sidebar).toBeVisible();
    await sidebar
      .locator('[data-shell-sidebar-header]')
      .getByRole('button', { name: /^(新对话|New chat)$/u })
      .click();
    await expect(page.locator('[data-composer-input]')).toBeVisible();

    const logs = await openDesktopLogs(page);
    await expect(logs).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-settings-overlay]')).toBeHidden();
    await expect(page.locator('[data-composer-input]')).toBeVisible();

    // 留出 React 被动 effect 结算窗口：修复前渲染循环在此窗口内必然复现。
    await page.waitForTimeout(5_000);

    const depthErrors = rendererErrors.filter((entry) =>
      entry.includes('Maximum update depth exceeded')
    );
    expect(depthErrors).toEqual([]);
    expect(rendererErrors.filter((entry) => entry.startsWith('pageerror:'))).toEqual([]);
  });
});
