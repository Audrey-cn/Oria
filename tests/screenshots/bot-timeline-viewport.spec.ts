import { expect, test, type Page } from '@playwright/test';

const fixture = '/tests/screenshots/fixtures/object-bots.html?review=timeline';
const longDraft = Array.from({ length: 8 }, (_, i) => `草稿第 ${i + 1} 行`).join('\n');

async function startTurn(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'preview-paper-boat',
      JSON.stringify(
        Array.from({ length: 32 }, (_, i) => ({
          role: i % 2 ? 'assistant' : 'user',
          content:
            i % 2 ? `第 ${i} 次记录，` + '河上遇见一只船。'.repeat(45) : `查看第 ${i} 条记录`,
          timestamp: new Date(Date.now() - (33 - i) * 5000).toISOString(),
        }))
      )
    );
  });
  await page.goto(fixture);
  await expect(page.locator('.bot-turn:visible')).toHaveCount(32, { timeout: 15000 });
  const input = page.locator('.bot-composer:visible textarea');
  await input.fill('继续');
  await input.press('Enter');
  await expect(page.locator('.bot-live-turn:visible')).toHaveCount(1);
  return input;
}

async function expectClearTail(page: Page) {
  const log = page.locator('.bot-timeline:visible');
  await expect(log).toHaveAttribute('data-following', 'true');
  await expect
    .poll(() =>
      log.evaluate((log) => {
        const tip = log.querySelector('.bot-live-turn')!.getBoundingClientRect();
        const viewport = log.getBoundingClientRect();
        return (
          tip.top >= viewport.top + 32 &&
          tip.bottom <= viewport.bottom &&
          viewport.bottom - tip.bottom < 6 &&
          log.scrollHeight - log.clientHeight - log.scrollTop <= 1
        );
      })
    )
    .toBe(true);
  expect(await log.evaluate((log) => getComputedStyle(log).maskImage)).not.toContain('100% -');
}

test('keeps the working row clear through draft, attachment, panel and window reflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 970 });
  const input = await startTurn(page);
  const log = page.locator('.bot-timeline:visible');
  const toggle = page.locator('.bot-header-identity:visible');
  for (const width of [1600, 1024]) {
    await page.setViewportSize({ width, height: width === 1600 ? 970 : 720 });
    for (const open of [false, true]) {
      if ((await page.locator('.bot-drawer:visible').count()) !== Number(open))
        await toggle.click();
      await input.fill('');
      await expectClearTail(page);
      const gap = await log.evaluate((log) => {
        const composer = log.parentElement!.querySelector('.bot-composer')!;
        return (
          composer.getBoundingClientRect().top -
          log.querySelector('.bot-live-turn')!.getBoundingClientRect().bottom
        );
      });
      expect(gap).toBeGreaterThanOrEqual(12);
      expect(gap).toBeLessThanOrEqual(21);
      await input.fill(longDraft);
      await expectClearTail(page);
      const transfer = await page.evaluateHandle(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }));
        return transfer;
      });
      await log.dispatchEvent('drop', { dataTransfer: transfer });
      await expect(page.locator('.bot-attachment-chip')).toBeVisible();
      await expectClearTail(page);
      await page.locator('.bot-attachment-chip button').click();
      await transfer.dispose();
    }
  }
  await page.evaluate(() => window.dispatchEvent(new Event('fixture:clarify')));
  const card = page.locator('[data-bot-prompt="clarify"]:visible');
  await expect(card).toBeVisible();
  await expect(page.locator('.bot-live-turn:visible')).toHaveCount(0);
  const last = card.getByRole('button').last();
  await card.getByRole('textbox').fill('周末');
  await page.keyboard.press('Tab');
  await expect(last).toBeFocused();
  const margins = await last.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const viewport = button.closest('.bot-timeline')!.getBoundingClientRect();
    return [rect.top - viewport.top, viewport.bottom - rect.bottom];
  });
  expect(Math.min(...margins)).toBeGreaterThanOrEqual(3);
});

test('keeps the visible history row during live updates and resumes at the jump button', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1600, height: 970 });
  const input = await startTurn(page);
  const log = page.locator('.bot-timeline:visible');
  await log.hover();
  await page.mouse.wheel(0, -720);
  await expect(log).toHaveAttribute('data-following', 'false');
  const anchor = await log.evaluate((log) => {
    const viewport = log.getBoundingClientRect().top;
    const row = [...log.querySelectorAll('.bot-turn')].find(
      (row) => row.getBoundingClientRect().bottom > viewport
    )!;
    return {
      id: row.getAttribute('data-turn-anchor')!,
      offset: row.getBoundingClientRect().top - viewport,
    };
  });
  const displacement = () =>
    log.evaluate((log, anchor) => {
      const row = log.querySelector(`[data-turn-anchor="${anchor.id}"]`)!;
      return Math.abs(
        row.getBoundingClientRect().top - log.getBoundingClientRect().top - anchor.offset
      );
    }, anchor);
  await input.fill(longDraft);
  await page.locator('.bot-header-identity:visible').click();
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect.poll(displacement).toBeLessThanOrEqual(2);
  await expect
    .poll(() => page.locator('.bot-live-turn time').innerText(), { timeout: 8500 })
    .toMatch(/^(?:[5-9]|\d{2,})s$/);
  expect(await displacement()).toBeLessThanOrEqual(2);
  await page.locator('.bot-jump-bottom').click();
  await expectClearTail(page);
});

test('keeps the status text and time readable across all six theme combinations', async ({
  page,
}) => {
  await startTurn(page);
  await expectClearTail(page);
  for (const theme of ['obsidian', 'lunar', 'atelier']) {
    for (const mode of ['light', 'dark']) {
      const ratio = await page.evaluate(
        async ({ theme, mode }) => {
          const root = document.documentElement;
          root.dataset.brandTheme = theme;
          root.dataset.mode = mode;
          root.classList.toggle('dark', mode === 'dark');
          await new Promise(requestAnimationFrame);
          const text = document.querySelector<HTMLElement>('.bot-live-turn time')!;
          const ctx = document.createElement('canvas').getContext('2d')!;
          const luminance = (color: string) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).map((v) => {
              const c = v / 255;
              return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return r * 0.2126 + g * 0.7152 + b * 0.0722;
          };
          const foreground = luminance(getComputedStyle(text).color);
          const surface = text.closest('.bot-conversation')!;
          const background = luminance(getComputedStyle(surface).backgroundColor);
          return (
            (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
          );
        },
        { theme, mode }
      );
      expect(ratio, `${theme} ${mode}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});
