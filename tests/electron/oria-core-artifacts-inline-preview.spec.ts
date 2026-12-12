import { expect, test } from '@playwright/test';
import { resizeWorkbench } from './oria-core-accessibility';
import { launchElectronApp } from './electron-launch';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

test('shows tool outputs and inline artifact previews', async () => {
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'artifacts-inline-preview',
    },
  });
  try {
    const { page } = launched;
    await completeOriaCoreFirstRun(page);
    // This scenario checks the docked overview, independent of the host display size.
    await resizeWorkbench(launched.app, page, 1440, 900);
    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    await page.locator('[data-composer-input]').fill('Produce demo files');
    await page.locator('[data-composer-input]').press('Enter');
    const assistant = page.locator('[data-message-role="assistant"]');
    await expect(assistant.locator('[data-inline-file-chip][title$="demo-note.md"]')).toBeVisible();
    // Once the final inline links arrive, the thread removes duplicate cards.
    // All four deliverables must still be reachable through the overview.
    const overview = page.locator('[data-session-overview-surface]');
    for (const name of ['demo-note.md', 'demo.png', 'demo.html', 'demo.pdf']) {
      await expect(overview.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // The fixture can sit outside the session's bound workspace. In that case the
    // scoped image read must fall back to the specific image chip in markdown.
    const imagePreview = page.locator(
      '[data-inline-image-preview] img[src^="data:image"], [data-output-outcome-card] img[src^="data:image"]'
    );
    await expect(
      imagePreview.or(assistant.locator('[data-inline-file-chip][title$="demo.png"]')).first()
    ).toBeVisible();
    await assistant.locator('[data-inline-file-chip][title$="demo-note.md"]').click();
    const preview = page.locator('[data-oria-core-file-preview]');
    await expect(preview.getByRole('heading', { name: 'Demo note' })).toBeVisible();
    // The compact toolbar renders its secondary actions in a portal.
    const more = preview.locator('[data-oria-core-file-more]');
    const copyPath = /^(Copy path|复制路径)$/u;
    await expect(more.or(preview.getByRole('button', { name: copyPath }))).toBeVisible();
    let actions = preview;
    if (await more.isVisible()) {
      await more.click();
      actions = page.getByRole('dialog', { name: /^(More file actions|更多文件操作)$/u });
    }
    await expect(actions.getByRole('button', { name: copyPath })).toBeVisible();
    await expect(
      actions.getByRole('button', {
        name: /^(Reveal in Finder|在 Finder 中显示|Show in folder|在文件夹中显示)$/u,
      })
    ).toBeVisible();
    // Conversation/outcome must not load local files via file:// (avatars under out/renderer/assets are OK).
    await expect(
      page.locator(
        '[data-message-role="assistant"] img[src^="file:"], [data-output-outcome-card] img[src^="file:"], [data-inline-image-preview] img[src^="file:"]'
      )
    ).toHaveCount(0);
    await expect(page.locator('[data-usage-welcome], [data-oria-core-welcome]')).toHaveCount(0);
    await expect(page.getByText(/无法加载待发送消息|Could not load queued messages/u)).toHaveCount(
      0
    );
  } finally {
    await launched.cleanup();
  }
});
