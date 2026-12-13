import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function openMap(page: Page, language: 'zh' | 'en', withNote = false) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addInitScript((language) => {
    localStorage.setItem(
      'new-cc-settings',
      JSON.stringify({ language, defaultLandingMode: 'workbench', reduceMotion: true })
    );
    localStorage.setItem('new-cc-language-default-migrated-v1', '1');
  }, language);
  await page.goto('/?mockOriaCore=1');
  const entry = page.locator('[data-shell-sidebar]').getByRole('button', {
    name: language === 'zh' ? '记忆星图' : /Memory (star|map)/i,
  });
  await expect(entry).toBeVisible();
  if (withNote) {
    await page.evaluate(() => {
      Object.assign(window.electronAPI, {
        memoryVault: {
          list: async () => ({
            notes: [
              { id: 'one', title: 'Design sketches', body: 'Local draft', category: 'project' },
            ],
          }),
          save: async () => {},
        },
      });
    });
  }
  await entry.click();
  await expect(page.locator(withNote ? '.starmap-node' : '.starmap-empty')).toBeVisible();
}

for (const language of ['zh', 'en'] as const) {
  test(`Starmap keeps tools, filters and hints separate in ${language}`, async ({ page }) => {
    await openMap(page, language);
    for (const width of [1200, 800, 480]) {
      await page.setViewportSize({ width, height: width === 480 ? 480 : 800 });
      await expect(page.locator('.starmap-inspector')).toHaveAttribute(
        'aria-hidden',
        String(width < 1200)
      );
      const canvas = page.locator('.starmap-canvas');
      await expect
        .poll(
          () =>
            canvas.evaluate((root) => {
              const boxes = [
                '.starmap-hud-right',
                '.starmap-search',
                '.starmap-filters',
                '.starmap-tip',
                '.starmap-empty',
                '.starmap-drawer',
                '.starmap-zoom',
              ].map((selector) => root.querySelector(selector)!.getBoundingClientRect());
              const bounds = root.getBoundingClientRect();
              if (document.documentElement.classList.contains('is-mac') && boxes[0].left < 88)
                return false;
              return boxes.every(
                (a, i) =>
                  a.left >= bounds.left &&
                  a.right <= bounds.right &&
                  a.top >= bounds.top &&
                  a.bottom <= bounds.bottom &&
                  boxes
                    .slice(0, i)
                    .every(
                      (b) =>
                        a.bottom <= b.top ||
                        b.bottom <= a.top ||
                        a.right <= b.left ||
                        b.right <= a.left
                    )
              );
            }),
          { message: `Controls at ${width}px` }
        )
        .toBe(true);
      await expect(canvas.locator('.starmap-empty button').last()).toBeInViewport({ ratio: 1 });
      await expect(canvas.locator('.starmap-search kbd')).toBeInViewport({ ratio: 1 });
    }
  });
}

test('Compact inspector restores focus and keeps the draft when dismissed', async ({ page }) => {
  await openMap(page, 'en', true);
  await page.setViewportSize({ width: 480, height: 480 });
  const node = page.locator('.starmap-node');
  const panel = page.getByRole('dialog', { name: 'Memory inspector' });
  await expect(page.locator('.starmap-inspector')).toHaveAttribute('aria-hidden', 'true');
  await expect
    .poll(async () => {
      const hint = await page.locator('.starmap-tip').boundingBox();
      const point = await node.boundingBox();
      return hint && point && point.y > hint.y + hint.height;
    })
    .toBe(true);
  await node.click();
  await expect(panel).toContainText('Local draft');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(node).toBeFocused();
  await page.getByRole('button', { name: 'New memory' }).click();
  await panel.getByLabel('Title').fill('Work in progress');
  await expect(panel.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByLabel('Search memories')).toBeFocused();
  await page.getByRole('button', { name: 'Show details panel' }).click();
  await expect(panel.getByLabel('Title')).toHaveValue('Work in progress');
});
