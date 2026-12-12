import { expect, test } from '@playwright/test';
import { launchInitializedApp } from './electron-launch';
import { openDesktopSettings } from './desktop-settings';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

async function forceChineseUi(page: import('@playwright/test').Page) {
  // Use the real setting. An in-flight store write can overwrite a localStorage edit on reload.
  const settings = await openDesktopSettings(page);
  await settings.locator('[data-settings-nav-item="appearance"]').click();
  const english = settings
    .locator('[data-settings-row-id="appearance.language"]')
    .getByRole('switch');
  await expect(english).toBeVisible();
  if (await english.isChecked()) await english.click();
  await expect(english).not.toBeChecked();
  await settings.locator('[data-settings-back-button]').click();
  await expect(settings).toHaveCount(0);
}

test('streaming turn: ellipsis/output/CN/final collapsed card (a-d)', async () => {
  const SHOT_DIR = test.info().outputPath('screenshots');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'streaming-tools-mac-dup',
    },
  });
  try {
    const { page } = launched;
    await forceChineseUi(page);

    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    const composer = page.locator('[data-composer-input]');
    await composer.fill('补充硬件采集');
    await composer.press('Enter');

    const live = page.locator('[data-live-assistant-turn]');
    await expect(live).toBeVisible({ timeout: 15_000 });

    await expect
      .poll(
        async () => {
          const body = await page.locator('body').innerText();
          return body.includes('<detail>') ? 'LEAK' : 'ok';
        },
        { timeout: 8_000 }
      )
      .toBe('ok');

    // Sample the same live frame. Finished rows can already be folded into
    // an earlier stage while the second command is still running.
    const cards = page.locator('[data-tool-activity-card]');
    const frame = await page.waitForFunction(() => {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-live-assistant-turn] [data-tool-activity-card]'
        )
      );
      if (rows.length !== 2 || !rows[1]!.getClientRects().length) return null;
      return {
        outputVisible: document.body.innerText.includes('openssl speed -evp'),
        rows: rows.map((row) => ({
          expanded: row.getAttribute('data-tool-expanded'),
          overflow: row.getBoundingClientRect().right > window.innerWidth + 1,
        })),
      };
    });
    expect(await frame.jsonValue()).toEqual({
      outputVisible: false,
      rows: [
        { expanded: 'false', overflow: false },
        { expanded: 'false', overflow: false },
      ],
    });

    await mkdir(SHOT_DIR, { recursive: true });
    await page.screenshot({
      path: join(SHOT_DIR, 'streaming-confirm-live-collapsed.png'),
      fullPage: true,
    });

    // (d) after the turn ends, only the outer process disclosure is closed.
    await expect(live).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator('[data-collapsed-tool-group]')).toHaveCount(0);
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toBeHidden();
    const assistant = page.locator('[data-message-role="assistant"]');
    await expect(assistant.last()).toContainText(/汇总电池|输出报告/);
    const finalText = (await assistant.allInnerTexts()).join('\n');
    expect(finalText.split('\n').filter((l) => /^\s*\d+\.\s*$/.test(l)).length).toBe(0);
    expect(finalText).not.toContain('<detail>');
    expect(finalText).not.toContain('openssl speed -evp');

    await page.screenshot({
      path: join(SHOT_DIR, 'streaming-confirm-final-persisted.png'),
      fullPage: true,
    });

    // Persisted tools are nested in the closed process disclosure.
    const process = page.locator('[data-oria-core-process-block]');
    await expect(process).toHaveAttribute('data-tool-count', '2');
    await expect(process).toHaveJSProperty('open', false);
    await process.locator(':scope > summary').click();
    await expect(process).toHaveJSProperty('open', true);
    await expect(cards.first()).toBeVisible();
    await expect(cards.last()).toBeVisible();
    await expect(cards.last().locator('[aria-expanded]')).toHaveAttribute('aria-expanded', 'false');
    const card = page.locator('[data-tool-activity-card]').first();
    await expect(card).toBeVisible({ timeout: 5_000 });
    const expandBtn = card.locator('[aria-expanded="false"]');
    if (await expandBtn.count()) await expandBtn.click();
    await expect(card).toHaveAttribute('data-tool-expanded', 'true');

    // (a) collapsed-style summary line still ellipsizes (computed style)
    const summary = card.locator('[data-tool-activity-summary]');
    await expect(summary).toBeVisible();
    const styles = await summary.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        overflow: cs.overflow,
        textOverflow: cs.textOverflow,
        whiteSpace: cs.whiteSpace,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    expect(styles.textOverflow).toBe('ellipsis');
    expect(styles.whiteSpace).toBe('nowrap');
    expect(styles.overflow === 'hidden' || styles.overflow.includes('hidden')).toBe(true);
    // The presentation layer also caps command text before CSS truncation.
    await expect(summary).toContainText(/system_profiler.+…/u);
    await expect(card.locator('[data-tool-code-pre]').first()).toContainText(
      'openssl speed -seconds 3 -evp sha256'
    );

    // (b) stdout only in the *result* code block; check max-height + overflow scroll
    const resultBlock = page.locator('[data-tool-code-block]', { hasText: '结果' }).first();
    await expect(resultBlock).toBeVisible({ timeout: 5_000 });
    await expect(resultBlock).toContainText('openssl speed -evp');
    const pre = resultBlock.locator('[data-tool-code-pre]');
    const preStyles = await pre.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { maxHeight: cs.maxHeight, overflowY: cs.overflowY, overflow: cs.overflow };
    });
    expect(preStyles.maxHeight).not.toBe('none');
    expect(
      ['auto', 'scroll', 'overlay'].some(
        (v) => preStyles.overflowY.includes(v) || preStyles.overflow.includes(v)
      )
    ).toBe(true);
    // Exclusive: body text outside code blocks must not still show raw stdout
    const bodySansCode = await page.evaluate(() => {
      const clone = document.body.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('[data-tool-code-block]').forEach((n) => n.remove());
      return clone.innerText;
    });
    expect(bodySansCode).not.toContain('openssl speed -evp');

    await page.screenshot({
      path: join(SHOT_DIR, 'streaming-confirm-expanded-codeblock.png'),
      fullPage: true,
    });

    // (c) Chinese tool labels — no English Running/Ran/steps completed in tool chrome
    const toolText = await page
      .locator('[data-collapsed-tool-group], [data-tool-activity-card]')
      .allInnerTexts();
    const joined = toolText.join('\n');
    expect(joined).not.toMatch(/\bsteps completed\b/i);
    expect(joined).not.toMatch(/^Running command$/m);
  } finally {
    await launched.cleanup();
  }
});
