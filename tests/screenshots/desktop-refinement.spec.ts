import { expect, test, type Locator, type Page } from '@playwright/test';

const bots = '/tests/screenshots/fixtures/object-bots.html';
const desktop = { width: 1360, height: 860 };
const narrow = { width: 480, height: 480 };

test.use({ locale: 'zh-CN', reducedMotion: 'reduce' });

async function expectVerticalGap(above: Locator, below: Locator, gap: number) {
  await expect(above).toBeVisible();
  await expect(below).toBeVisible();
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([above.boundingBox(), below.boundingBox()]);
      return a && b && Math.round(b.y - a.y - a.height);
    })
    .toBe(gap);
}

test('Bot keeps room to type at 480px and restores the desktop sidebar preference', async ({
  page,
}) => {
  await page.setViewportSize(narrow);
  await page.goto(bots);
  const rail = page.locator('.bot-rail');
  const composer = page.locator('.bot-composer:visible');
  const input = composer.locator('textarea');
  const toggle = page.locator('[data-bot-sidebar-toggle]:visible');
  await expect(rail).toHaveAttribute('data-collapsed', 'true');
  await expect.poll(() => input.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(180);
  await expectVerticalGap(page.locator('[data-bot-dispatch-mode-group]'), composer, 6);
  await input.fill('周末沿河散步');
  await toggle.click();
  await expect(rail).toHaveAttribute('data-collapsed', 'false');
  // Even with the rail open there should be room for a short Chinese phrase.
  await expect
    .poll(() => input.evaluate((el) => el.clientWidth / parseFloat(getComputedStyle(el).fontSize)))
    .toBeGreaterThanOrEqual(5);
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(composer.locator('button[type="submit"]')).toBeInViewport({ ratio: 1 });
  await toggle.click();
  await expect(rail).toHaveAttribute('data-collapsed', 'true');
  await page.setViewportSize(desktop);
  await expect(rail).toHaveAttribute('data-collapsed', 'false');
  await expect(input).toHaveValue('周末沿河散步');
});

test('a long Bot command scrolls by keyboard while both decisions stay reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.goto(bots);
  await expect(page.locator('.bot-composer:visible textarea')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:approval')));
  const dock = page.locator('[data-bot-approval-dock]');
  await dock.locator('button[aria-expanded="false"]').click();
  const command = dock.getByRole('region', { name: '命令' });
  await expect(command).toContainText('第 50 行');
  await expect(command).toHaveCSS('overflow-y', 'auto');
  await expect(command).toHaveAttribute('tabindex', '0');
  await command.press('End');
  await expect
    .poll(() =>
      command.evaluate(
        (el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      )
    )
    .toBe(true);
  const expectReachable = async () => {
    await expect(page.locator('.bot-composer:visible')).toBeInViewport({ ratio: 1 });
    for (const choice of ['once', 'deny']) {
      const button = dock.locator(`[data-approval-decision="${choice}"]`);
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.click({ trial: true });
    }
  };
  await expectReachable();
  await page.setViewportSize(narrow);
  await expectReachable();
  await page.locator('[data-bot-sidebar-toggle]:visible').click();
  await expect(page.locator('.bot-rail:visible')).toHaveAttribute('data-collapsed', 'false');
  await expectReachable();
});

async function openWorkbench(page: Page) {
  await page.setViewportSize(desktop);
  await page.addInitScript(() => {
    localStorage.setItem(
      'new-cc-settings',
      JSON.stringify({
        language: 'zh',
        theme: 'dark',
        defaultLandingMode: 'workbench',
        reduceMotion: true,
      })
    );
    localStorage.setItem('new-cc-language-default-migrated-v1', '1');
  });
  await page.goto('/?mockOriaCore=1');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
}

test('new chat separates the navigation and example controls and shows empty input focus', async ({
  page,
}) => {
  await openWorkbench(page);
  const newChat = page
    .locator('[data-shell-sidebar]')
    .getByRole('button', { name: '新对话', exact: true })
    .filter({ hasText: '新对话' });
  await expect(newChat).toHaveCSS('column-gap', '8px');
  const welcome = page.locator('.wb-welcome-start');
  await expect(welcome.locator('.wb-welcome-card')).toHaveCount(2);
  await expect(welcome.locator('.local-example')).toHaveCount(0);
  await expectVerticalGap(welcome, page.locator('.wb-night'), 18);
  const composer = page.locator('.task-canvas-composer[data-composer-empty]');
  const input = composer.locator('textarea');
  await newChat.focus();
  const border = () => composer.evaluate((el) => getComputedStyle(el).borderTopColor);
  const resting = await border();
  await input.focus();
  await expect(input).toBeFocused();
  await expect.poll(border).not.toBe(resting);
  await input.blur();
  await expect.poll(border).toBe(resting);
});

test('Appearance displays all three Chinese theme labels without clipping', async ({ page }) => {
  await openWorkbench(page);
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.locator('[data-settings-shell]');
  await settings.locator('[data-settings-tab="appearance"]').click();
  const selector = settings.locator('[data-theme-selector]');
  for (const width of [1360, 640, 560, 480]) {
    await page.setViewportSize({ width, height: 640 });
    await expect(selector.locator('[data-theme-option] span')).toHaveText([
      '深色',
      '浅色',
      '跟随系统',
    ]);
    await selector.scrollIntoViewIfNeeded();
    await expect(selector).toBeInViewport({ ratio: 1 });
    await expect
      .poll(
        () =>
          selector.evaluate((el) =>
            [el, ...el.querySelectorAll('button, span')].every(
              (node) => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth
            )
          ),
        { message: `Theme labels fit at ${width}px` }
      )
      .toBe(true);
  }
});

for (const mode of ['light', 'dark'] as const) {
  test(`desktop companion send arrow has contrast on each ${mode} palette`, async ({ page }) => {
    await page.setViewportSize({ width: 356, height: 360 });
    await page.emulateMedia({ colorScheme: mode });
    await page.addInitScript((mode) => {
      Object.defineProperty(window, 'electronAPI', {
        value: {
          theme: { get: async () => ({ mode }) },
          companion: {
            surface: 'companion',
            getMissionState: async () => ({
              chiefBotAppearance: { name: 'Oria', silhouette: 'paper-boat', accentColor: '#ccc' },
              items: [],
              runningCount: 0,
              deliveredCount: 0,
              pendingApprovalCount: 0,
              theme: {
                brandTheme: 'obsidian',
                accentPreset: 'graphite',
                textContrast: 'high',
                surfaceMaterial: 'matte',
              },
            }),
          },
        },
      });
    }, mode);
    await page.goto('/quick.html?mode=companion-popover');
    await page.locator('.companion-composer textarea').fill('整理成待办');
    const send = page.locator('.companion-send[type="submit"]');
    await expect(send).toBeEnabled();
    await expect(page.locator('html')).toHaveCSS('color-scheme', mode);
    for (const theme of ['obsidian', 'lunar', 'atelier']) {
      const ratio = await send.evaluate((button, theme) => {
        document.documentElement.dataset.brandTheme = theme;
        function luminance(rgb: string) {
          const [r, g, b] = rgb.match(/\d+/g)!.map((value) => {
            const c = Number(value) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        const icon = luminance(getComputedStyle(button.querySelector('svg')!).stroke);
        const fill = luminance(getComputedStyle(button).backgroundColor);
        return (Math.max(icon, fill) + 0.05) / (Math.min(icon, fill) + 0.05);
      }, theme);
      expect(ratio, theme).toBeGreaterThanOrEqual(3);
    }
  });
}
