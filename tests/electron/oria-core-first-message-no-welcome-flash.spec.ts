import { expect, test } from '@playwright/test';

import { launchElectronApp } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

test('keeps the first turn surface visible without a welcome-dashboard flash', async () => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'first-message-welcome-flash',
    },
  });

  try {
    const { page } = launched;
    await completeOriaCoreFirstRun(page);

    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();

    const composer = page.locator('[data-composer-input]');
    await composer.fill('Keep this first turn visible');
    await composer.press('Enter');

    await expect(
      page.locator('[data-message-role="user"], [data-first-turn-pending]').first()
    ).toBeVisible();

    // 观察完整的延迟窗口（创建 200ms、历史 500ms、消息 700ms、完成 900ms），
    // 确保欢迎页不会在首轮提交与历史回填之间闪现。
    const deadline = Date.now() + 2_500;
    while (Date.now() < deadline) {
      expect(await page.locator('[data-usage-welcome], [data-oria-core-welcome]').count()).toBe(0);
      await page.waitForTimeout(50);
    }

    await expect(page.locator('[data-message-role="user"]')).toHaveCount(1);
    await expect(page.locator('[data-usage-welcome], [data-oria-core-welcome]')).toHaveCount(0);
    await expect(page.getByText(/无法加载待发送消息|Could not load queued messages/u)).toHaveCount(
      0
    );
  } finally {
    await launched.cleanup();
  }
});
