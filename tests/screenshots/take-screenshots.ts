import { chromium } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

const OUTPUT_DIR = path.join(__dirname, 'comparison-screenshots');
const EVIDENCE_TOOL = path.resolve(__dirname, '../../tools/codex-reference-evidence.mjs');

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

async function main() {
  if (process.env.RUN_DESKTOP_COMPARISON !== '1') {
    throw new Error(
      'Desktop comparison is opt-in. Re-run with RUN_DESKTOP_COMPARISON=1 in an interactive macOS session.'
    );
  }
  if (process.platform !== 'darwin') {
    throw new Error('Desktop comparison requires macOS screenshot and window-management tools.');
  }

  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  console.log('=== Screenshot 1: Our App Plugin Panel ===\n');

  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });

  // Navigate to our app
  await page.goto('http://localhost:4188');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
  console.log('✓ App loaded');

  // Find and click the Extensions button in the sidebar.
  console.log('Looking for Extensions button in sidebar...');

  // Try multiple selectors for the sidebar plugins button
  const pluginsButtonSelectors = [
    'button:has-text("Extensions")',
    'button:has-text("扩展中心")',
    '[class*="sidebar"] button:has-text("Extensions")',
    '[class*="sidebar"] button:has-text("扩展中心")',
    'nav button:has-text("Extensions")',
    'nav button:has-text("扩展中心")',
    '[data-codex-sidebar] button:has-text("Extensions")',
    '[class*="Sidebar"] button:has-text("Extensions")',
    'aside button:has-text("Extensions")',
    'aside button:has-text("扩展中心")',
  ];

  let clicked = false;
  for (const selector of pluginsButtonSelectors) {
    try {
      const el = page.locator(selector).first();
      if (await el.isVisible({ timeout: 1000 })) {
        await el.click();
        console.log(`✓ Clicked sidebar Extensions button: ${selector}`);
        clicked = true;
        break;
      }
    } catch {
      // continue
    }
  }

  if (!clicked) {
    // Alternative: inspect sidebar labels for the extensions entry.
    try {
      // Look for any button in sidebar that might open plugins
      const sidebarButtons = page.locator('[class*="sidebar"] button, aside button, nav button');
      const count = await sidebarButtons.count();
      console.log(`  Found ${count} sidebar buttons, checking labels...`);

      for (let i = 0; i < count; i++) {
        const btn = sidebarButtons.nth(i);
        const text = await btn.innerText().catch(() => '');
        if (
          text.toLowerCase().includes('extension') ||
          text.includes('扩展中心') ||
          text.toLowerCase().includes('skill')
        ) {
          await btn.click();
          console.log(`✓ Clicked button #${i} with text: "${text.substring(0, 50)}"`);
          clicked = true;
          break;
        }
      }
    } catch (e) {
      console.log('  Error checking sidebar buttons:', e.message);
    }
  }

  // Wait for modal to open
  await page.waitForTimeout(2000);

  // Check if modal is open
  const modalOpen = await page
    .locator('[data-codex-plugins-page], [class*="SkillsAndPlugins"], [class*="skills-plugins"]')
    .first()
    .isVisible({ timeout: 1000 })
    .catch(() => false);

  if (!modalOpen && !clicked) {
    console.log('⚠ Could not find or click Extensions button');
    console.log('  Taking screenshot of current state anyway');
  } else if (modalOpen) {
    console.log('✓ Plugin panel modal is open');
  }

  // Take screenshot
  await page.screenshot({
    path: path.join(OUTPUT_DIR, 'our-app-plugin-panel.png'),
    fullPage: false,
  });
  console.log('✓ Screenshot saved: our-app-plugin-panel.png');

  // Extract detailed CSS information
  const cssData = await page.evaluate(() => {
    const result: any = {
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };

    // Find the plugin panel (modal or page)
    const pluginPage =
      document.querySelector('[data-codex-plugins-page]') ||
      document.querySelector('[class*="SkillsAndPlugins"]') ||
      document.querySelector('[class*="skills-plugins"]') ||
      document.querySelector('[class*="plugin"]');

    if (pluginPage) {
      const style = window.getComputedStyle(pluginPage);
      result.pluginPanel = {
        width: style.width,
        height: style.height,
        backgroundColor: style.backgroundColor,
        padding: style.padding,
        position: style.position,
      };

      // Find hero title
      const heroTitle = pluginPage.querySelector('[data-codex-browse-title]');
      if (heroTitle) {
        const heroStyle = window.getComputedStyle(heroTitle);
        result.heroTitle = {
          text: heroTitle.textContent,
          fontSize: heroStyle.fontSize,
          fontWeight: heroStyle.fontWeight,
          lineHeight: heroStyle.lineHeight,
          color: heroStyle.color,
          padding: heroStyle.padding,
          margin: heroStyle.margin,
        };
      }

      // Find cards
      const cards = pluginPage.querySelectorAll(
        '[class*="card"], [class*="PluginCard"], [class*="rounded"]'
      );
      if (cards.length > 0) {
        const firstCard = cards[0] as HTMLElement;
        const cardStyle = window.getComputedStyle(firstCard);
        result.sampleCard = {
          text: firstCard.textContent?.substring(0, 100),
          borderRadius: cardStyle.borderRadius,
          padding: cardStyle.padding,
          backgroundColor: cardStyle.backgroundColor,
          boxShadow: cardStyle.boxShadow,
          border: cardStyle.border,
          width: cardStyle.width,
          height: cardStyle.height,
        };
      }

      // Find search box
      const searchBox = pluginPage.querySelector(
        'input[placeholder*="Search"], input[placeholder*="search"]'
      );
      if (searchBox) {
        const searchStyle = window.getComputedStyle(searchBox);
        result.searchBox = {
          placeholder: (searchBox as HTMLInputElement).placeholder,
          borderRadius: searchStyle.borderRadius,
          padding: searchStyle.padding,
          height: searchStyle.height,
          backgroundColor: searchStyle.backgroundColor,
          border: searchStyle.border,
          fontSize: searchStyle.fontSize,
        };
      }

      // Find buttons
      const buttons = pluginPage.querySelectorAll('button');
      if (buttons.length > 0) {
        result.buttons = Array.from(buttons)
          .slice(0, 5)
          .map((btn) => {
            const btnStyle = window.getComputedStyle(btn);
            return {
              text: (btn as HTMLElement).textContent?.substring(0, 50),
              borderRadius: btnStyle.borderRadius,
              padding: btnStyle.padding,
              backgroundColor: btnStyle.backgroundColor,
              color: btnStyle.color,
              fontSize: btnStyle.fontSize,
              height: btnStyle.height,
              border: btnStyle.border,
            };
          });
      }

      // Find spacing
      const mainContent = pluginPage.querySelector('main, [class*="main"], [class*="content"]');
      if (mainContent) {
        const mainStyle = window.getComputedStyle(mainContent);
        result.mainContent = {
          padding: mainStyle.padding,
          margin: mainStyle.margin,
          maxWidth: mainStyle.maxWidth,
          gap: mainStyle.gap,
        };
      }
    }

    return result;
  });

  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'our-app-css-data.json'),
    JSON.stringify(cssData, null, 2)
  );
  console.log('✓ CSS data extracted');

  await browser.close();

  const evidence = readCodexReferenceEvidence();
  if (!evidence.available || !evidence.appPath || !evidence.processName) {
    console.log('\n=== Screenshot 2: Codex Desktop Reference ===\n');
    console.log('⚠ No detectable Codex desktop reference bundle is installed.');
    return;
  }
  fs.writeFileSync(
    path.join(OUTPUT_DIR, 'codex-reference-evidence.json'),
    JSON.stringify(evidence, null, 2)
  );

  console.log('\n=== Screenshot 2: Codex Desktop Reference ===\n');
  console.log(
    `Launching ${evidence.appPath} (${evidence.productVersion}, build ${evidence.build}, ${evidence.cliVersion}).`
  );
  execFileSync('open', [evidence.appPath], { timeout: 5000 });
  console.log('Waiting 3 seconds for it to fully load...');
  await new Promise((resolve) => setTimeout(resolve, 3000));

  try {
    const windowId = execFileSync(
      'osascript',
      [
        '-e',
        `tell application "System Events" to get the id of window 1 of process "${evidence.processName}"`,
      ],
      { encoding: 'utf8', timeout: 5000 }
    ).trim();

    const codexScreenshotPath = path.join(OUTPUT_DIR, 'codex-plugin-panel.png');
    execFileSync('screencapture', ['-x', `-l${windowId}`, codexScreenshotPath], {
      timeout: 10000,
    });
    console.log(`✓ Codex screenshot saved: codex-plugin-panel.png`);
    console.log(`  Window ID: ${windowId}`);
  } catch {
    console.log('⚠ Could not auto-capture Codex window');
    console.log('  Please manually:');
    console.log(`  1. Ensure the detected reference is open: ${evidence.appPath}`);
    console.log('  2. Navigate to Skills & Plugins');
    console.log('  3. Use Cmd+Shift+4 to capture and save as: codex-plugin-panel.png');
  }

  console.log('\n=== Analysis Data ===\n');
  console.log('All screenshots and CSS data saved to:');
  console.log(`  ${OUTPUT_DIR}/\n`);
  console.log('Files:');
  console.log('  - our-app-plugin-panel.png (our app screenshot)');
  console.log('  - our-app-css-data.json (detailed CSS properties)');
  console.log('  - codex-plugin-panel.png (Codex screenshot, if captured)\n');
}

main().catch(console.error);
