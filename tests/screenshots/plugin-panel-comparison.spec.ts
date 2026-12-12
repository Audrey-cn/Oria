import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

const OUTPUT_DIR = process.env.VISUAL_COMPARISON_OUTPUT_DIR
  ? path.resolve(process.env.VISUAL_COMPARISON_OUTPUT_DIR)
  : path.join(__dirname, 'comparison-screenshots');
const EVIDENCE_TOOL = path.resolve(__dirname, '../../tools/codex-reference-evidence.mjs');
const DESKTOP_COMPARISON_ENABLED = process.env.RUN_DESKTOP_COMPARISON === '1';

interface CodexReferenceEvidence {
  available: boolean;
  appPath?: string;
  processName?: string;
  productVersion?: string;
  build?: string;
  cliVersion?: string;
}

function readCodexReferenceEvidence(): CodexReferenceEvidence {
  return JSON.parse(
    execFileSync(process.execPath, [EVIDENCE_TOOL, '--no-schema'], { encoding: 'utf8' })
  ) as CodexReferenceEvidence;
}

test.describe('Plugin Panel Visual Comparison', () => {
  test('screenshot our app plugin panel and analyze', async ({ page }) => {
    // The browser check is hermetic. Only an explicit comparison run should
    // write into the reference directory or interact with the desktop.
    const outputDir =
      DESKTOP_COMPARISON_ENABLED || process.env.VISUAL_COMPARISON_OUTPUT_DIR
        ? OUTPUT_DIR
        : test.info().outputPath('plugin-panel');
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    await page.goto('/?mockOriaCore=1');
    await page.getByRole('button', { name: /^(Extensions|扩展中心)$/u }).click();
    const panel = page.locator('[data-settings-extensions]');
    const plugins = panel.getByRole('radio', { name: /^(Plugins|插件)$/u });
    await plugins.click();
    await expect(plugins).toBeChecked();
    await expect(panel.locator('[data-plugin-details-trigger]').first()).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await page.mouse.move(4, 4);

    // Take full page screenshot
    await page.screenshot({
      path: path.join(outputDir, 'our-app-plugin-panel.png'),
      fullPage: false,
    });

    console.log('✓ Our app screenshot saved');

    // Extract computed styles for analysis
    const styles = await page.evaluate(() => {
      const relevantStyles: Record<string, any> = {};

      // Find the main container
      const mainContainer = document.querySelector('[class*="flex"][class*="flex-col"]');
      if (mainContainer) {
        const computed = window.getComputedStyle(mainContainer);
        relevantStyles.mainContainer = {
          width: computed.width,
          height: computed.height,
          padding: computed.padding,
          backgroundColor: computed.backgroundColor,
        };
      }

      // Find hero/banner area
      const hero = document.querySelector(
        '[class*="hero"], [class*="banner"], [data-codex-browse-title]'
      );
      if (hero) {
        const computed = window.getComputedStyle(hero);
        relevantStyles.hero = {
          fontSize: computed.fontSize,
          fontWeight: computed.fontWeight,
          lineHeight: computed.lineHeight,
          color: computed.color,
          padding: computed.padding,
          margin: computed.margin,
        };
      }

      // Find cards
      const cards = document.querySelectorAll('[class*="card"], [class*="rounded"]');
      if (cards.length > 0) {
        const firstCard = cards[0];
        const computed = window.getComputedStyle(firstCard);
        relevantStyles.firstCard = {
          borderRadius: computed.borderRadius,
          padding: computed.padding,
          backgroundColor: computed.backgroundColor,
          boxShadow: computed.boxShadow,
          width: computed.width,
          height: computed.height,
        };
      }

      // Find search box
      const searchBox = document.querySelector(
        'input[type="text"], input[placeholder*="Search"], input[placeholder*="search"]'
      );
      if (searchBox) {
        const computed = window.getComputedStyle(searchBox);
        relevantStyles.searchBox = {
          borderRadius: computed.borderRadius,
          padding: computed.padding,
          height: computed.height,
          backgroundColor: computed.backgroundColor,
          borderColor: computed.borderColor,
          fontSize: computed.fontSize,
        };
      }

      // Find buttons
      const buttons = document.querySelectorAll('button');
      if (buttons.length > 0) {
        const firstButton = buttons[0];
        const computed = window.getComputedStyle(firstButton);
        relevantStyles.button = {
          borderRadius: computed.borderRadius,
          padding: computed.padding,
          backgroundColor: computed.backgroundColor,
          color: computed.color,
          fontSize: computed.fontSize,
          height: computed.height,
        };
      }

      return relevantStyles;
    });

    fs.writeFileSync(path.join(outputDir, 'our-app-styles.json'), JSON.stringify(styles, null, 2));

    console.log('✓ Our app styles extracted');

    // Get page structure info
    const structure = await page.evaluate(() => {
      const body = document.body;
      const allElements = body.querySelectorAll('*');

      return {
        totalElements: allElements.length,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
        },
        documentSize: {
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        },
        topElements: Array.from(body.children).map((el) => ({
          tag: el.tagName,
          className: el.className?.substring(0, 100),
          id: el.id,
        })),
      };
    });

    fs.writeFileSync(
      path.join(outputDir, 'our-app-structure.json'),
      JSON.stringify(structure, null, 2)
    );

    console.log('✓ Our app structure saved');
  });

  test('screenshot Codex app and attempt analysis', async () => {
    test.skip(
      !DESKTOP_COMPARISON_ENABLED,
      'Set RUN_DESKTOP_COMPARISON=1 for the manual desktop reference.'
    );
    test.skip(
      process.platform !== 'darwin',
      'Desktop comparison requires an interactive macOS session with screenshot permissions.'
    );
    if (!fs.existsSync(OUTPUT_DIR)) {
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    }

    const evidence = readCodexReferenceEvidence();
    test.skip(!evidence.available, 'No detectable Codex desktop reference bundle is installed.');
    if (!evidence.appPath || !evidence.processName) {
      throw new Error('Detected Codex reference evidence is missing appPath or processName.');
    }
    fs.writeFileSync(
      path.join(OUTPUT_DIR, 'codex-reference-evidence.json'),
      JSON.stringify(evidence, null, 2)
    );

    console.log('\n=== Attempting to capture Codex desktop reference ===');
    console.log(
      `Reference: ${evidence.appPath} (${evidence.productVersion}, build ${evidence.build}, ${evidence.cliVersion})`
    );

    // Use macOS screenshot tool to capture Codex window
    try {
      execFileSync('open', [evidence.appPath], { timeout: 5000 });
      console.log('✓ Codex desktop reference launched');

      // Wait for it to load
      await new Promise((resolve) => setTimeout(resolve, 3000));

      // Try to take screenshot using screencapture
      const screenshotPath = path.join(OUTPUT_DIR, 'codex-main-window.png');
      const windowId = execFileSync(
        'osascript',
        [
          '-e',
          `tell application "System Events" to get the id of window 1 of process "${evidence.processName}"`,
        ],
        { encoding: 'utf8', timeout: 5000 }
      ).trim();
      execFileSync('screencapture', ['-x', `-l${windowId}`, screenshotPath], {
        timeout: 10000,
      });

      console.log('✓ Codex main window screenshot saved');
    } catch {
      console.log('⚠ Could not automatically capture Codex window');
      console.log('Please manually:');
      console.log(`1. Open the detected reference: ${evidence.appPath}`);
      console.log('2. Navigate to Skills & Plugins');
      console.log('3. Use Cmd+Shift+4 to capture the window');
      console.log('4. Save as: codex-plugin-panel.png in the comparison-screenshots folder');

      // Try a simpler approach - just capture all windows
      try {
        const screenshotPath = path.join(OUTPUT_DIR, 'codex-all-windows.png');
        execFileSync('screencapture', ['-x', screenshotPath], { timeout: 10000 });
        console.log('✓ Full screen screenshot saved (please crop Codex window manually)');
      } catch {
        console.log('⚠ Screenshot failed');
      }
    }
  });
});
