import { expect, test } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';

test('keeps thinking, interim tails and collapsed tools visible throughout a turn', async () => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'streaming-tools-visibility',
    },
  });
  try {
    const { page } = launched;
    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    const composer = page.locator('[data-composer-input]');
    await composer.fill('Inspect the workspace');
    // The next live tail can settle within one Playwright polling interval.
    // Capture both rendered segments in the same DOM update before settlement.
    const stream = await page.evaluateHandle(() => {
      const frames: string[][] = [];
      const observer = new MutationObserver(() => {
        const rows = document.querySelectorAll<HTMLElement>(
          '[data-live-assistant-turn] [data-turn-segment="text"]'
        );
        if (rows.length === 2) frames.push(Array.from(rows, (row) => row.innerText));
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return { frames, observer };
    });
    await composer.press('Enter');

    const live = page.locator('[data-live-assistant-turn]');
    await expect(live).toBeVisible({ timeout: 15_000 });
    await expect(live).toContainText(/思考|Thinking|Inspecting|thinking/u);

    const tool = page.locator('[data-tool-activity-card]').first();
    await expect(tool).toBeVisible({ timeout: 15_000 });
    await expect(tool.locator('[aria-expanded]')).toHaveAttribute('aria-expanded', 'false');

    // Incremental streaming (visible stream-fade + optional sr-only mirror)
    await expect(live.locator('.stream-fade').filter({ hasText: 'Checking' }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(live).toContainText('Checking the files', { timeout: 15_000 });
    // The closed thinking and tool rows move into a disclosure, while both
    // the sealed interim and the next live tail remain in the same timeline.
    await expect(live).toHaveCount(0, { timeout: 15_000 });
    const frames = await stream.evaluate(({ frames, observer }) => {
      observer.disconnect();
      return frames;
    });
    expect(frames).toContainEqual([
      expect.stringContaining('Checking the files'),
      expect.stringContaining('The workspace is ready.'),
    ]);
    for (const [, tail] of frames) expect(tail).not.toContain('Checking the files');
    const final = page.locator('[data-message-role="assistant"]');
    await expect(final).toContainText('The workspace is ready.');
    await expect(final).not.toContainText('Checking the files', { useInnerText: true });
    const process = page.locator('[data-oria-core-process-block]');
    await expect(process).toHaveJSProperty('open', false);
    await expect(tool).toBeHidden();
    await process.locator(':scope > summary').click();
    await expect(process).toContainText('Checking the files');
    await expect(tool).toBeVisible();
    await expect(tool.locator('[aria-expanded]')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('[data-turn-timestamp]')).toHaveCount(0);
    await expect(page.locator('[data-message-timestamp]')).toHaveCount(1);

    await tool.locator('[aria-expanded]').click();
    await expect(tool).toContainText('README.md');
    await expect(tool).toContainText('Workspace contents');
  } finally {
    await launched.cleanup();
  }
});
