/* global document, getComputedStyle, window */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const outputDir = path.resolve(process.cwd(), '..', '.log', 'ui-verify');
const reportPath = path.join(outputDir, 'latest.json');
const browserChannel = process.env.PLAYWRIGHT_CHANNEL || undefined;

const CANDIDATE_URLS = ['http://localhost:4188/', 'http://localhost:4189/'];

async function launchBrowser() {
  return chromium.launch({ headless: true, channel: browserChannel });
}

async function detectUrl() {
  if (process.env.UI_VERIFY_URL) {
    return process.env.UI_VERIFY_URL;
  }
  const browser = await launchBrowser();
  for (const candidate of CANDIDATE_URLS) {
    const probe = await browser.newPage();
    try {
      const resp = await probe.goto(`${candidate}?verify=${Date.now()}`, {
        waitUntil: 'domcontentloaded',
        timeout: 5000,
      });
      const appRendered = await probe
        .waitForFunction(() => Boolean(document.querySelector('header')), null, { timeout: 3000 })
        .then(() => true)
        .catch(() => false);
      if (resp && resp.status() < 400 && appRendered) {
        await probe.close();
        await browser.close();
        return candidate;
      }
    } catch {
      // not available
    }
    await probe.close();
  }
  await browser.close();
  return CANDIDATE_URLS[0];
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function ensureSidebarOpen(page) {
  const isOpen = await page.evaluate(
    () =>
      document
        .querySelector('[data-shell-sidebar-row]')
        ?.getAttribute('data-shell-sidebar-open') === 'true'
  );
  if (isOpen) return;

  const toggle = page.locator('[data-shell-toggle-sidebar]').first();
  if ((await toggle.count()) > 0 && (await toggle.isVisible().catch(() => false))) {
    await toggle.click();
    await page.waitForTimeout(360);
  }
}

const desktopSelector = '[data-oria-core-desktop-workspace]';
const launcherSelector = '[data-oria-core-new-tab-page]';
const toggleSelector = '[data-shell-toggle-right-panel]';

async function seedWorkbench(page, url) {
  // The welcome screen has no transcript or workspace. Exercise both project
  // and recent rows using the preview's own database in a fresh browser context.
  const sessionId = 'verify-session';
  await page.evaluate(async (id) => {
    if (window.__NEW_CC_BROWSER_RUNTIME__?.kind !== 'browser-mock') {
      throw new Error('Full UI verification requires the browser preview runtime');
    }
    const db = window.electronAPI.database;
    const rootPath = '/browser-mock-workspace';
    const project = await db.createProject({
      id: 'verify-project',
      name: 'UI verification',
      rootPath,
    });
    await db.createSession({
      id,
      title: 'Verification thread',
      description: '',
      mode: 'auto',
      kind: 'root',
      workspaceKind: 'project',
      projectId: project.id,
      workspaceRoot: rootPath,
    });
    await db.createSession({
      id: 'verify-recent',
      title: 'Recent thread',
      description: '',
      mode: 'auto',
      kind: 'root',
      workspaceKind: 'projectless',
    });
  }, sessionId);
  const workbench = new URL(url);
  for (const param of ['mockOriaCore', 'mockApproval']) workbench.searchParams.set(param, '1');
  workbench.searchParams.set('mockGit', 'ready');
  workbench.searchParams.set('sessionId', sessionId);
  await page.goto(workbench.href, { waitUntil: 'networkidle', timeout: 30000 });
  await page.locator('[data-message-scroll]').first().waitFor();
  return workbench.href;
}

async function setWorkspaceOpen(page, open) {
  const toggle = page.locator(toggleSelector);
  if ((await toggle.getAttribute('aria-pressed')) !== String(open)) await toggle.click();
  await page.locator(`${toggleSelector}[aria-pressed="${open}"]`).waitFor();
  await page.waitForFunction((expanded) => {
    const slot = document.querySelector('[data-shell-right-surface-slot]');
    const width = slot?.getBoundingClientRect().width ?? 0;
    return expanded
      ? width >= 320 && Boolean(slot.querySelector('[data-oria-core-desktop-workspace]'))
      : width <= 2;
  }, open);
  await page.locator('[data-shell-right-surface-row]').evaluate(async (row) => {
    await Promise.all(row.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
}

async function openLauncher(page) {
  await setWorkspaceOpen(page, true);
  const launcher = page.locator(launcherSelector);
  if (!(await launcher.isVisible()))
    await page.locator('[data-oria-core-workspace-add-tab]').click();
  await launcher.waitFor();
  return launcher;
}

function workspaceTab(page, kind) {
  return page.locator(`[data-oria-core-workspace-tab-kind="${kind}"]`);
}

async function openWorkspaceItem(page, kind) {
  const launcher = await openLauncher(page);
  const action = kind === 'preview' ? 'browser' : kind;
  await launcher.locator(`[data-oria-core-new-tab-action="${action}"]`).click();
  await page
    .locator(`[data-oria-core-workspace-tab-kind="${kind}"][aria-selected="true"]`)
    .waitFor();
  await launcher.waitFor({ state: 'hidden' });
}

async function navigatePreview(page, address) {
  const launcher = await openLauncher(page);
  const field = launcher.locator('input').first();
  await field.fill(address);
  await field.press('Enter');
  await expectPreview(page, address);
}

async function expectPreview(page, address) {
  await page.locator(`[data-oria-core-browser-view="${address}"]`).waitFor();
  await page.waitForFunction(
    (target) => document.querySelector('[data-preview-address-input]')?.value === target,
    address
  );
  assert(await page.locator('[data-preview-toolbar]').isVisible(), 'Preview toolbar missing');
  const chrome = await page.locator('[data-oria-core-browser-viewport]').evaluate((node) => ({
    border: parseFloat(getComputedStyle(node).borderTopWidth),
    width: node.clientWidth,
    height: node.clientHeight,
    eventStrip: Boolean(document.querySelector('[data-browser-event-strip]')),
  }));
  assert(
    chrome.width > 240 && chrome.height > 200 && chrome.border <= 1 && !chrome.eventStrip,
    `Invalid browser viewport: ${JSON.stringify(chrome)}`
  );
}

async function closeTab(page, tab) {
  const id = await tab.getAttribute('data-oria-core-workspace-tab');
  assert(id, 'Missing workspace tab ID');
  await tab.hover();
  await page.locator(`[data-oria-core-workspace-tab-close="${id}"]`).click();
  await page.locator(`[data-oria-core-workspace-tab="${id}"]`).waitFor({ state: 'detached' });
}

async function runInteraction(page, name, fn, interactions) {
  try {
    await fn();
    interactions.push({ name, status: 'pass', reason: '' });
    console.log(`  ✅ ${name}`);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    interactions.push({ name, status: 'fail', reason });
    console.log(`  ❌ ${name}: ${reason}`);
    // A failed popover must not cover all subsequent interactions.
    await page.keyboard.press('Escape').catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
  }
}

async function readChatSurface(page) {
  return page.evaluate(() => {
    const rectOf = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        bottom: Math.round(rect.bottom),
        height: Math.round(rect.height),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
      };
    };
    const mainColumn = document.querySelector('[data-shell-main-column]');
    const scroll = document.querySelector('[data-message-scroll]');
    const content = document.querySelector('[data-message-list-content]');
    const footer = document.querySelector('footer');
    const textarea = document.querySelector('footer textarea');
    const rightSlot = document.querySelector('[data-shell-right-surface-slot]');
    const mainStyle = mainColumn ? getComputedStyle(mainColumn) : null;
    const scrollStyle = scroll ? getComputedStyle(scroll) : null;
    const footerStyle = footer ? getComputedStyle(footer) : null;
    const contentStyle = content ? getComputedStyle(content) : null;
    return {
      viewportHeight: window.innerHeight,
      mainColumn: rectOf(mainColumn),
      mainClassName: mainColumn?.getAttribute('class') || '',
      mainMinHeight: mainStyle?.minHeight || '',
      mainOverflowY: mainStyle?.overflowY || '',
      scroll: rectOf(scroll),
      scrollClientHeight: scroll?.clientHeight ?? 0,
      scrollHeight: scroll?.scrollHeight ?? 0,
      scrollOverflowY: scrollStyle?.overflowY || '',
      content: rectOf(content),
      contentPaddingBottom: Number.parseFloat(contentStyle?.paddingBottom || '0') || 0,
      footer: rectOf(footer),
      footerPosition: footerStyle?.position || '',
      textarea: rectOf(textarea),
      textareaVisible: Boolean(textarea && rectOf(textarea)?.height),
      rightOpen: (rectOf(rightSlot)?.width ?? 0) >= 320,
    };
  });
}

function assertChatSurfaceUsable(state, label) {
  assert(state.mainColumn, `${label}: main chat column is missing`);
  assert(state.scroll, `${label}: message scroll container is missing`);
  assert(state.footer, `${label}: composer footer is missing`);
  assert(state.textareaVisible, `${label}: composer textarea is not visible`);
  assert(
    state.mainClassName.includes('min-h-0') && state.mainClassName.includes('overflow-hidden'),
    `${label}: main chat column must own a bounded flex height, got ${state.mainClassName}`
  );
  assert(
    state.scrollOverflowY === 'auto',
    `${label}: message container must remain the vertical scroll owner, got overflow-y=${state.scrollOverflowY}`
  );
  assert(
    state.mainColumn.height >= 260,
    `${label}: main chat column collapsed too small: ${JSON.stringify(state)}`
  );
  assert(
    state.scrollClientHeight >= 220,
    `${label}: message scroll area collapsed too small: ${JSON.stringify(state)}`
  );
  assert(
    state.footer.height >= 88 && state.footer.bottom <= state.viewportHeight + 2,
    `${label}: composer footer moved out of viewport: ${JSON.stringify(state)}`
  );
  assert(
    state.contentPaddingBottom >= Math.max(120, state.footer.height - 8),
    `${label}: message content bottom inset no longer protects the composer: ${JSON.stringify(state)}`
  );
}

async function run() {
  const url = await detectUrl();
  const detectedOrigin = new URL(url).origin;
  console.log(`Using URL: ${url}`);

  await mkdir(outputDir, { recursive: true });

  const browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1129, height: 880 } });
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  const consoleErrors = [];
  const interactions = [];

  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });

  await page.goto(url, { waitUntil: 'networkidle', timeout: 30_000 });
  await page.waitForTimeout(700);
  await ensureSidebarOpen(page);

  // --- Screenshot: initial state ---
  await page.screenshot({ path: path.join(outputDir, 'latest-initial.png'), fullPage: true });

  // --- Smoke checks (existing) ---
  const initial = await page.evaluate(() => {
    const text = document.body.innerText;
    const header = document.querySelector('header');
    const sidebar =
      document.querySelector('aside') || document.querySelector('[data-shell-sidebar-slot]');
    const sidebarRow = document.querySelector('[data-shell-sidebar-row]');
    const footerPanel =
      document.querySelector('[data-composer-shell] [data-task-canvas-composer]') ||
      document.querySelector('footer form .surface-input-docked') ||
      document.querySelector('footer form > div');
    const rootStyle = getComputedStyle(document.documentElement);
    const box = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        x: Math.round(rect.x),
        y: Math.round(rect.y),
      };
    };

    return {
      textSample: text.slice(0, 300),
      hasErrorBoundary:
        text.includes('\u754c\u9762\u6e32\u67d3\u5df2\u6062\u590d') ||
        text.includes('Objects are not valid') ||
        text.includes('Something went wrong'),
      header: { className: header?.className || '', box: box(header) },
      sidebar: {
        className: sidebar?.className || '',
        box: box(sidebar),
        open: sidebarRow?.getAttribute('data-shell-sidebar-open') || '',
      },
      footerPanel: {
        className: footerPanel?.className || '',
        box: box(footerPanel),
        composerSurface: footerPanel
          ? getComputedStyle(footerPanel).getPropertyValue('--oria-surface-composer').trim()
          : '',
      },
      tokens: {
        app: rootStyle.getPropertyValue('--app-bg').trim(),
        panel: rootStyle.getPropertyValue('--panel-bg').trim(),
        control: rootStyle.getPropertyValue('--control-bg').trim(),
        popoverShadow: rootStyle.getPropertyValue('--shadow-popover').trim(),
      },
      visibleButtons: [...document.querySelectorAll('button')].slice(0, 18).map((button) => ({
        text: button.textContent?.trim() || '',
        label: button.getAttribute('aria-label') || '',
      })),
    };
  });

  assert(!initial.hasErrorBoundary, 'Renderer error boundary is visible');
  assert(
    initial.header.box?.height >= 44 && initial.header.box?.height <= 52,
    `TopBar height changed unexpectedly: ${initial.header.box?.height}`
  );
  assert(
    initial.sidebar.open === 'false' ||
      (initial.sidebar.box?.width >= 240 && initial.sidebar.box?.width <= 420),
    `Sidebar width changed unexpectedly: ${JSON.stringify(initial.sidebar)}`
  );
  assert(
    initial.footerPanel.className.includes('bg-panel-elevated') ||
      initial.footerPanel.className.includes('surface-input-docked') ||
      (initial.footerPanel.className.includes('task-canvas-composer') &&
        initial.footerPanel.composerSurface),
    'Input panel is missing its composer surface token'
  );
  assert(
    initial.tokens.app && initial.tokens.panel && initial.tokens.control,
    'Design tokens are missing'
  );

  if (process.env.UI_VERIFY_SMOKE_ONLY === '1') {
    await page.screenshot({ path: path.join(outputDir, 'latest.png'), fullPage: true });
    const report = {
      ok: true,
      url,
      status: {
        smoke: 'UI smoke passed',
        interactions: 'skipped by UI_VERIFY_SMOKE_ONLY',
        note: 'Electron IPC / Agent E2E still needs manual or Electron-run validation',
      },
      pageErrors,
      consoleErrors,
    };
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
    await browser.close();
    return;
  }

  console.log('\n--- Core Interaction Regression Tests ---\n');
  let workbenchUrl;
  try {
    workbenchUrl = await seedWorkbench(page, url);
  } catch (error) {
    await browser.close();
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          ok: false,
          url,
          status: { smoke: 'UI smoke passed', interactions: 'Workbench setup failed' },
          error: String(error),
          pageErrors,
          consoleErrors,
        },
        null,
        2
      ),
      'utf8'
    );
    console.error('Workbench setup failed', error);
    process.exitCode = 1;
    return;
  }
  const verify = (name, fn) => runInteraction(page, name, fn, interactions);

  await verify('main-chat: scroll and composer survive workspace toggles', async () => {
    const initialChat = await readChatSurface(page);
    assertChatSurfaceUsable(initialChat, 'initial chat layout');

    const rightBefore = initialChat.rightOpen;
    await setWorkspaceOpen(page, !rightBefore);
    const rightToggledChat = await readChatSurface(page);
    assert(
      rightToggledChat.rightOpen !== rightBefore,
      `Right workspace toggle did not flip state (was ${rightBefore}): ${JSON.stringify(rightToggledChat)}`
    );
    assertChatSurfaceUsable(rightToggledChat, 'right workspace toggled');

    await setWorkspaceOpen(page, rightBefore);
    const rightRestoredChat = await readChatSurface(page);
    assert(
      rightRestoredChat.rightOpen === rightBefore,
      `Right workspace toggle did not return to ${rightBefore}: ${JSON.stringify(rightRestoredChat)}`
    );
    assertChatSurfaceUsable(rightRestoredChat, 'right workspace restored');
  });

  await verify('shell-panels: left sidebar uses mounted width animation', async () => {
    const toggle = page.locator('[data-shell-toggle-sidebar]');
    const toggleCount = await toggle.count();
    assert(toggleCount === 1, `Expected one sidebar toggle button, got ${toggleCount}`);

    const readShape = async () =>
      page.evaluate(() => {
        const row = document.querySelector('[data-shell-sidebar-row]');
        const slot = document.querySelector('[data-shell-sidebar-slot]');
        const main = document.querySelector('[data-shell-main-column]');
        const button = document.querySelector('[data-shell-toggle-sidebar]');
        const rectOf = (element) => {
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return {
            x: Math.round(rect.x),
            width: Math.round(rect.width),
            right: Math.round(rect.right),
          };
        };
        const styles = row ? getComputedStyle(row) : null;
        return {
          open: row?.getAttribute('data-shell-sidebar-open'),
          rowTransition: styles?.transitionProperty ?? '',
          rowDuration: styles?.transitionDuration ?? '',
          rowTiming: styles?.transitionTimingFunction ?? '',
          slot: rectOf(slot),
          main: rectOf(main),
          button: rectOf(button),
        };
      });

    const before = await readShape();
    assert(before.slot?.width >= 200, `Sidebar should start open, got ${JSON.stringify(before)}`);
    assert(
      before.rowTransition.includes('grid-template-columns'),
      `Sidebar row should animate grid columns, got ${before.rowTransition}`
    );

    await toggle.click();
    await page.waitForTimeout(90);
    const closing = await readShape();
    await page.waitForTimeout(280);
    const closed = await readShape();

    const hasIntermediateClosingWidth =
      closing.slot?.width > 0 && closing.slot.width < before.slot.width;
    assert(
      closed.slot?.width <= 4,
      `Sidebar should close to zero width: ${JSON.stringify(closed)}`
    );
    const viewportWidth = page.viewportSize()?.width ?? 0;
    assert(
      closed.button?.right <= viewportWidth,
      `Sidebar toggle should stay inside viewport: ${JSON.stringify(closed)}`
    );

    await page.locator('[data-shell-toggle-sidebar]').click();
    await page.waitForTimeout(90);
    const opening = await readShape();
    await page.waitForTimeout(280);
    const reopened = await readShape();

    const hasIntermediateOpeningWidth =
      opening.slot?.width > 0 && opening.slot.width < before.slot.width;
    assert(
      Math.abs((reopened.slot?.width ?? 0) - before.slot.width) <= 8,
      `Sidebar should reopen to the original width: before=${JSON.stringify(before)} reopened=${JSON.stringify(reopened)}`
    );
    void hasIntermediateClosingWidth;
    void hasIntermediateOpeningWidth;
    await page.screenshot({
      path: path.join(outputDir, 'latest-sidebar-transition.png'),
      fullPage: true,
    });
  });

  await verify('sidebar-rail: nested thread selection keeps row background aligned', async () => {
    const hasNestedThread = await page
      .locator('[data-sidebar-thread-row][data-sidebar-thread-depth="1"]')
      .count();
    assert(hasNestedThread > 0, 'Seeded project thread is missing');

    await page
      .locator('[data-sidebar-thread-row][data-sidebar-thread-depth="1"] button')
      .first()
      .click();
    await page.waitForTimeout(180);

    const rail = await page.evaluate(() => {
      const rectOf = (element) => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          height: Math.round(rect.height),
          width: Math.round(rect.width),
        };
      };
      const textStyleOf = (element) => {
        if (!element) return null;
        const style = window.getComputedStyle(element);
        return {
          fontSize: Math.round(Number.parseFloat(style.fontSize)),
          lineHeight: Math.round(Number.parseFloat(style.lineHeight)),
        };
      };
      const projectRow = document.querySelector('[data-sidebar-project-row]');
      const nestedRow = document.querySelector(
        '[data-sidebar-thread-row][data-sidebar-thread-depth="1"]'
      );
      const topThreadRow = document.querySelector(
        '[data-sidebar-thread-row][data-sidebar-thread-depth="0"]'
      );
      const sectionRows = [...document.querySelectorAll('[data-sidebar-section-row]')]
        .map(rectOf)
        .filter(Boolean);
      const projectTitle = document.querySelector('[data-sidebar-project-title]');
      const nestedTitle = nestedRow?.querySelector('[data-sidebar-thread-title]');
      const topTitle = topThreadRow?.querySelector('[data-sidebar-thread-title]');
      const sectionTextStyles = [...document.querySelectorAll('[data-sidebar-section-row]')]
        .map(textStyleOf)
        .filter(Boolean);

      return {
        projectRow: rectOf(projectRow),
        nestedRow: rectOf(nestedRow),
        topThreadRow: rectOf(topThreadRow),
        sectionRows,
        projectTitle: rectOf(projectTitle),
        nestedTitle: rectOf(nestedTitle),
        topTitle: rectOf(topTitle),
        projectTitleStyle: textStyleOf(projectTitle),
        nestedTitleStyle: textStyleOf(nestedTitle),
        topTitleStyle: textStyleOf(topTitle),
        sectionTextStyles,
        nestedActive: nestedRow?.getAttribute('data-sidebar-thread-active') === 'true',
      };
    });

    assert(
      rail.projectRow && rail.nestedRow,
      'Sidebar project or nested thread row was not measurable'
    );
    assert(rail.nestedActive, 'Nested thread did not become active after click');
    assert(
      Math.abs(rail.projectRow.left - rail.nestedRow.left) <= 1,
      `Nested active background left edge drifted: project=${rail.projectRow.left}, nested=${rail.nestedRow.left}`
    );
    assert(
      Math.abs(rail.projectRow.right - rail.nestedRow.right) <= 1,
      `Nested active background right edge drifted: project=${rail.projectRow.right}, nested=${rail.nestedRow.right}`
    );
    for (const [label, row] of [
      ['project', rail.projectRow],
      ['nested thread', rail.nestedRow],
      ['top thread', rail.topThreadRow],
      ...rail.sectionRows.map((row, index) => [`section ${index + 1}`, row]),
    ]) {
      if (!row) continue;
      assert(
        row.height >= 30 && row.height <= 34,
        `Sidebar ${label} row height should stay near 32px, got ${row.height}`
      );
    }
    const fontSizes = [
      rail.projectTitleStyle?.fontSize,
      rail.nestedTitleStyle?.fontSize,
      rail.topTitleStyle?.fontSize,
      ...rail.sectionTextStyles.map((style) => style.fontSize),
    ].filter(Boolean);
    assert(
      fontSizes.every((size) => Math.abs(size - fontSizes[0]) <= 1),
      `Sidebar item font sizes should match, got ${fontSizes.join(', ')}`
    );
    if (rail.projectTitle && rail.nestedTitle) {
      assert(
        Math.abs(rail.projectTitle.left - rail.nestedTitle.left) <= 12,
        `Nested title should align with workspace title track: project=${rail.projectTitle.left}, nested=${rail.nestedTitle.left}`
      );
    }
    if (rail.topTitle && rail.nestedTitle) {
      assert(
        rail.nestedTitle.left - rail.topTitle.left >= 20,
        `Nested title should keep a clear child indentation: top=${rail.topTitle.left}, nested=${rail.nestedTitle.left}`
      );
    }
  });

  await verify('sidebar-group-menu: chat submenus float without clipping', async () => {
    const section = page.locator('[data-sidebar-section="chats"]').first();
    assert((await section.count()) > 0, 'Chats section was not found');
    await section.hover();
    await section.locator('button').last().click({ force: true });
    await page
      .locator('[data-sidebar-group-menu="chats"]')
      .waitFor({ state: 'visible', timeout: 2000 });

    for (const [submenuName, label] of [
      ['organize', /^(Organize sidebar|整理侧边栏)$/],
      ['sort', /^(Sort by|排序条件)$/],
    ]) {
      const menu = page.locator('[data-sidebar-group-menu="chats"]');
      await menu.getByRole('button', { name: label }).hover();
      const submenu = page.locator(`[data-sidebar-group-submenu="${submenuName}"]`);
      await submenu.waitFor({ state: 'visible', timeout: 2000 });
      const box = await submenu.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + Math.min(rect.height / 2, 18);
        const topElement = document.elementFromPoint(centerX, centerY);
        return {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          ownsTopElement: Boolean(topElement && element.contains(topElement)),
        };
      });
      assert(
        box.left >= 0 &&
          box.right <= box.viewportWidth &&
          box.top >= 0 &&
          box.bottom <= box.viewportHeight,
        `Chats ${submenuName} submenu is clipped or off-screen: ${JSON.stringify(box)}`
      );
      assert(
        box.ownsTopElement,
        `Chats ${submenuName} submenu is covered by another surface: ${JSON.stringify(box)}`
      );
      await page.screenshot({
        path: path.join(outputDir, `latest-sidebar-${submenuName}-submenu.png`),
        fullPage: true,
      });
    }

    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  });

  await verify('new-thread: Recent opens a projectless draft after a project draft', async () => {
    const project = page.locator('[data-sidebar-project-row]').first();
    await project.hover();
    await project
      .getByRole('button', { name: /New chat in this project|在此项目中新建对话/ })
      .click();
    const picker = page.locator('[data-oria-core-workspace-trigger]');
    await picker.filter({ hasText: 'UI verification' }).waitFor();
    assert(await picker.isEnabled(), 'Project draft should allow workspace selection');
    const recent = page.locator('[data-sidebar-section="chats"]');
    await recent.hover();
    await recent.getByRole('button', { name: /^(New chat|新对话)$/ }).click();
    await page
      .locator(
        '[data-oria-core-chat-shell][data-oria-core-active-session-id=""] [data-oria-core-welcome]'
      )
      .waitFor();
    assert(
      !(await page
        .locator('[data-sidebar-thread-active="true"], [data-sidebar-project-active="true"]')
        .count()),
      'New draft retained the project or selected thread'
    );
    await picker.click();
    await page
      .locator('[data-oria-core-workspace-option="projectless"][aria-checked="true"]')
      .waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[data-oria-core-identity-menu="workspace"]').waitFor({ state: 'hidden' });
  });

  // --- 1. New thread button ---
  await verify('new-thread: click creates/switches to new session', async () => {
    const sidebar = page.locator('[data-shell-sidebar]');
    await sidebar
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .first()
      .click({ timeout: 5000 });
    await page.locator('[data-composer-input]').waitFor({ state: 'visible', timeout: 5000 });
    const empty = await page
      .locator('[data-composer-input]')
      .evaluate((field) => (field.value ?? field.textContent ?? '').trim() === '');
    assert(empty, 'New chat retained the previous draft');
  });

  // --- 2. Search button ---
  await verify('search: opens search UI and Escape closes it', async () => {
    const trigger = page.locator('[data-sidebar-search-trigger]');
    await trigger.click({ timeout: 5000 });
    await page.waitForFunction(
      () =>
        document.querySelector('[data-sidebar-search-trigger]')?.getAttribute('aria-expanded') ===
          'true' && document.activeElement?.matches('input, [role="combobox"]'),
      null,
      { timeout: 5000 }
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () =>
        document.querySelector('[data-sidebar-search-trigger]')?.getAttribute('aria-expanded') ===
        'false',
      null,
      { timeout: 5000 }
    );
  });

  // --- 3. Settings entry in the account row ---
  await verify('account: opens the Settings page', async () => {
    const entry = page.getByRole('button', { name: /· (Settings|设置) · ⌘,$/u });
    await entry.press('Enter', { timeout: 5000 });
    const settings = page.locator('[data-settings-shell]');
    await settings
      .locator('[data-settings-nav-item="general"]')
      .waitFor({ state: 'visible', timeout: 5000 });
    await settings
      .locator('[data-settings-nav-item="models"]')
      .waitFor({ state: 'visible', timeout: 5000 });
  });

  // --- 4. Settings page layout stability ---
  let settingsBoxBefore = null;
  let settingsBoxAfter = null;
  await verify('settings: full-page shell stays stable when switching sections', async () => {
    settingsBoxBefore = await page.evaluate(() => {
      const panel = document.querySelector('[data-settings-shell]');
      const rect = panel?.getBoundingClientRect();
      return rect
        ? {
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            layout: panel.getAttribute('data-settings-layout'),
            hasModalShadow: panel.className.includes('shadow-modal'),
          }
        : null;
    });
    assert(settingsBoxBefore, 'Settings shell was not found');
    assert(settingsBoxBefore.layout === 'page', 'Settings should open as a full-page shell');
    assert(!settingsBoxBefore.hasModalShadow, 'Settings page should not use modal shadow chrome');
    const settingsHookShape = await page.evaluate(() => ({
      shell: document.querySelectorAll('[data-settings-shell]').length,
      page: document.querySelectorAll('[data-settings-page]').length,
      header: document.querySelectorAll('[data-settings-page-header]').length,
      content: document.querySelectorAll('[data-settings-page-content]').length,
    }));
    assert(
      settingsHookShape.shell === 1 &&
        settingsHookShape.page === 1 &&
        settingsHookShape.header === 1 &&
        settingsHookShape.content === 1,
      `Settings geometry hooks are incomplete: ${JSON.stringify(settingsHookShape)}`
    );
    assert(
      settingsBoxBefore.width === page.viewportSize().width &&
        settingsBoxBefore.height === page.viewportSize().height,
      `Settings page should fill the viewport, got ${JSON.stringify(settingsBoxBefore)}`
    );
    const backButton = page.locator('[data-settings-back-button]');
    assert(await backButton.isVisible(), 'Settings page should expose a left-sidebar back button');
    const smallCloseButtons = await page
      .locator('[data-settings-shell] aside button')
      .evaluateAll(
        (buttons) =>
          buttons.filter((button) =>
            /^(关闭设置|Close settings)$/i.test(button.getAttribute('aria-label') || '')
          ).length
      );
    assert(smallCloseButtons === 0, 'Full-page settings should not show modal-style close button');

    const navButtons = page.locator('[data-settings-shell] [data-settings-nav-item]');
    const navCount = await navButtons.count();
    for (let index = 1; index < Math.min(navCount, 4); index += 1) {
      await navButtons.nth(index).click();
      await page.waitForTimeout(100);
    }

    settingsBoxAfter = await page.evaluate(() => {
      const panel = document.querySelector('[data-settings-shell]');
      const rect = panel?.getBoundingClientRect();
      return rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : null;
    });

    assert(
      settingsBoxBefore.width === settingsBoxAfter.width &&
        settingsBoxBefore.height === settingsBoxAfter.height,
      `Settings panel size changed: ${JSON.stringify(settingsBoxBefore)} -> ${JSON.stringify(settingsBoxAfter)}`
    );
  });

  await verify('settings-appearance: keeps a single theme selector', async () => {
    await page.locator('[data-settings-nav-item="appearance"]').click({ timeout: 5000 });
    await page
      .locator('[data-settings-view="appearance"] [data-theme-selector]')
      .waitFor({ state: 'visible', timeout: 5000 });

    const appearanceThemeShape = await page.evaluate(() => {
      const panel = document.querySelector('[data-settings-shell]');
      const main = panel?.querySelector('main');
      const themeSelector = main?.querySelector('[data-theme-selector]');
      return {
        themeSelectors: main?.querySelectorAll('[data-theme-selector]').length ?? 0,
        themeOptions: themeSelector?.querySelectorAll('[data-theme-option]').length ?? 0,
        selectCount: main?.querySelectorAll('select').length ?? 0,
        text: main?.textContent || '',
      };
    });
    assert(
      appearanceThemeShape.themeSelectors === 1,
      `Appearance should render one theme selector, got ${appearanceThemeShape.themeSelectors}`
    );
    assert(
      appearanceThemeShape.themeOptions === 3,
      `Theme selector should expose 3 options, got ${appearanceThemeShape.themeOptions}`
    );
    assert(
      appearanceThemeShape.selectCount <= 1,
      `Theme dropdown should be removed; select count is ${appearanceThemeShape.selectCount}`
    );
  });

  await verify('notifications: test notification shows bottom-right toast', async () => {
    const openedGeneral = await page.evaluate(() => {
      const button = document.querySelector('[data-settings-nav-item="general"]');
      button?.click();
      return Boolean(button);
    });
    assert(openedGeneral, 'General settings entry was not found');
    await page.waitForTimeout(160);

    const clickedTest = await page.evaluate(() => {
      const panel = document.querySelector('[data-settings-shell]');
      const button = [...(panel?.querySelectorAll('button') ?? [])].find((item) =>
        /Send test notification|\u53d1\u9001\u6d4b\u8bd5\u901a\u77e5/.test(item.textContent || '')
      );
      button?.click();
      return Boolean(button);
    });
    assert(clickedTest, 'Send test notification button was not found');
    await page.waitForTimeout(250);

    const toastShape = await page.evaluate(() => {
      const toast = document.querySelector('[data-notification-toast]');
      const viewport = document.querySelector('[data-notification-toast-viewport]');
      const rect = toast?.getBoundingClientRect();
      return rect
        ? {
            text: toast.textContent || '',
            right: Math.round(window.innerWidth - rect.right),
            bottom: Math.round(window.innerHeight - rect.bottom),
            hasViewport: Boolean(viewport),
          }
        : null;
    });
    assert(toastShape, 'Notification toast did not appear');
    assert(toastShape.hasViewport, 'Notification toast viewport was not mounted');
    assert(
      toastShape.right <= 40 && toastShape.bottom <= 40,
      `Notification toast should appear at bottom-right, got ${JSON.stringify(toastShape)}`
    );
    assert(
      /Oria notification test|Oria \u901a\u77e5\u6d4b\u8bd5|Desktop notifications are connected|\u684c\u9762\u901a\u77e5\u5df2\u8fde\u63a5/.test(
        toastShape.text
      ),
      `Notification toast content looked wrong: ${toastShape.text}`
    );
    await page.screenshot({
      path: path.join(outputDir, 'latest-notification-toast.png'),
      fullPage: true,
    });
  });

  // --- Screenshot: Settings open ---
  await page.screenshot({ path: path.join(outputDir, 'latest-settings.png'), fullPage: true });

  // Close Settings. Use a DOM click first because React can unmount the close
  // button during Playwright's stable-element wait on fast HMR refreshes.
  await page.evaluate(() => {
    const panel = document.querySelector('[data-settings-shell]');
    const backButton = panel?.querySelector('[data-settings-back-button]');
    if (backButton && typeof backButton.click === 'function') {
      backButton.click();
      return;
    }
    const buttons = [...(panel?.querySelectorAll('button') ?? [])];
    const closeButton = buttons.find((button) =>
      /^(返回应用|Back to app|关闭|关闭设置|Close|Close settings)$/i.test(
        button.getAttribute('aria-label') || ''
      )
    );
    closeButton?.click();
  });
  await page
    .waitForFunction(() => !document.querySelector('[data-settings-shell]'), null, {
      timeout: 3000,
    })
    .catch(async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    });

  await verify('sidebar-capabilities: compact links open capability settings', async () => {
    const nav = page.locator('[data-shell-sidebar-header] nav');
    const automations = nav.getByRole('button', { name: /^(Automations|自动化)$/u });
    const extensions = nav.getByRole('button', { name: /^(Extensions|扩展中心)$/u });
    const rows = await Promise.all([
      nav.locator('[data-memory-starmap-trigger]').boundingBox({ timeout: 5000 }),
      automations.boundingBox({ timeout: 5000 }),
      extensions.boundingBox({ timeout: 5000 }),
    ]);
    assert(
      rows.every((row) => row?.height > 0),
      'Sidebar capability links are missing'
    );
    for (let i = 1; i < rows.length; i += 1) {
      const gap = rows[i].y - rows[i - 1].y - rows[i - 1].height;
      assert(gap >= 0 && gap <= 6, `Sidebar capability rows overlap or have a gap of ${gap}px`);
    }
    await extensions.click();
    await page
      .locator('[data-settings-extensions]')
      .getByRole('radio', { name: /^(Plugins|插件)$/u })
      .waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('[data-settings-back-button]').click({ timeout: 5000 });
    await page.locator('[data-settings-shell]').waitFor({ state: 'hidden', timeout: 5000 });
  });

  await verify('account: opens appearance and language settings', async () => {
    const entry = page.getByRole('button', { name: /· (Settings|设置) · ⌘,$/u });
    await entry.press('Enter', { timeout: 5000 });
    const shell = page.locator('[data-settings-shell]');
    const appearance = shell.locator('[data-settings-nav-item="appearance"]');
    await appearance.click({ timeout: 5000 });
    await shell
      .locator('[data-settings-view="appearance"] [data-theme-selector]')
      .waitFor({ state: 'visible', timeout: 5000 });
    assert(
      (await shell.locator('[data-theme-selector]').count()) === 1,
      'Appearance must have one theme selector'
    );
    const language = shell
      .locator('[data-settings-row-id="appearance.language"]')
      .getByRole('switch');
    await language.waitFor({ state: 'visible', timeout: 5000 });
    assert(await language.isEnabled(), 'Language switch must be available');
    assert(
      (await page
        .locator(
          '[data-account-theme-option], [data-account-language-option], [data-account-menu-separator]'
        )
        .count()) === 0,
      'Account row should not duplicate the appearance controls or separators'
    );
    await shell.locator('[data-settings-back-button]').click();
    await shell.waitFor({ state: 'hidden', timeout: 5000 });
  });

  const composer = page.locator('[data-composer-input]');
  const desktop = page.locator(desktopSelector);
  const launchActions = ['changes', 'files', 'terminal', 'browser', 'side-chat'];
  const shot = (name) =>
    page.screenshot({ path: path.join(outputDir, `latest-${name}.png`), fullPage: true });
  await verify('model-menu: provider groups expose pinned and alternate models', async () => {
    const trigger = page.locator('[data-oria-core-model-trigger]');
    await trigger.click();
    const pinned = page.locator('[data-model-choice-pinned] [aria-checked="true"]');
    await pinned.waitFor();
    assert(/DeepSeek/i.test(await pinned.innerText()), 'The selected DeepSeek provider is missing');
    const options = page.locator('[data-oria-core-model-option]');
    const providers = await options.evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.oriaCoreModelOption.split('\0')[0])
    );
    assert(
      providers.includes('deepseek') && new Set(providers).size >= 2,
      'Expected model choices grouped by provider'
    );
    const alternate = page.locator('[data-oria-core-model-option][aria-checked="false"]').first();
    assert(await alternate.isEnabled(), 'Alternative model is disabled');
    const model = (await alternate.innerText()).trim();
    await shot('model-menu');
    await alternate.click();
    await page.locator('[data-oria-core-model-trigger]').filter({ hasText: model }).waitFor();
    await trigger.click();
    assert((await pinned.innerText()).includes(model), 'Selected model was not pinned on reopen');
    await trigger.click();
    await options.first().waitFor({ state: 'hidden' });
  });

  await verify(
    'mcp-source: Extensions opens GitHub connector details without sending or installing',
    async () => {
      const before = await composer.inputValue();
      await page
        .locator('[data-shell-sidebar-header] nav')
        .getByRole('button', { name: /^(Extensions|扩展中心)$/ })
        .click();
      try {
        await page.locator('[data-settings-tab="mcp"]').click();
        const github = page.locator('[data-connector-storefront] [data-connector-card="github"]');
        await github.locator('button').first().click();
        const details = page.getByRole('dialog', { name: 'GitHub', exact: true });
        await details.waitFor();
        await details
          .getByRole('button', { name: /Install|安装|Connect|连接/i })
          .first()
          .waitFor();
        await page.keyboard.press('Escape');
        await details.waitFor({ state: 'hidden' });
        assert(await github.isVisible(), 'Dismissing details should return to the connector list');
      } finally {
        await page.keyboard.press('Escape');
        const back = page.locator('[data-settings-back-button]');
        if (await back.isVisible()) await back.click();
        await page.locator('[data-settings-shell]').waitFor({ state: 'hidden' });
      }
      assert(
        (await composer.inputValue()) === before,
        'Opening MCP settings changed the chat draft'
      );
    }
  );

  // Use the current preview approval contract. Unlike legacy Act mode, the
  // preview emits a tool.start, approval.request and then tool.complete.
  await verify(
    'tool-approval: Allow once releases a pending write and records its outcome',
    async () => {
      await page.goto(workbenchUrl, { waitUntil: 'networkidle', timeout: 30000 });
      await page.locator('[data-message-scroll]').waitFor();
      await composer.fill('Verify the simulated write approval.');
      await page.locator('[data-composer-action="send"]').click();
      const pending = page.locator(
        '[data-workbench-pending-decision] [data-approval-status="pending"]'
      );
      await pending
        .locator('[data-approval-command]')
        .filter({ hasText: 'Preview file write' })
        .waitFor();
      assert(
        await pending.locator('[data-approval-decision="deny"]').isVisible(),
        'Pending decision must offer Deny'
      );
      assert(
        (await page.locator('[data-run-block-status="running"]').count()) > 0,
        'No running tool during approval'
      );
      await pending.locator('[data-approval-decision="once"]').click();
      await pending.waitFor({ state: 'hidden' });
      await page.locator('[data-approval-status="approved_once"]').waitFor({ state: 'attached' });
      await page
        .locator('[data-run-block-status="complete"][data-run-block-kind="tool"]')
        .waitFor({ state: 'attached' });
      await page.locator('[data-deliverable-pill]').filter({ hasText: 'README.md' }).waitFor();
      await page.locator('[data-composer-action="send"]').waitFor();
    }
  );

  await verify(
    'status-button: Overview shows completed artifacts without toggling the workspace',
    async () => {
      const before = await page.locator(toggleSelector).getAttribute('aria-pressed');
      const trigger = page.locator('[data-session-overview-trigger]');
      await trigger.click();
      const overview = page.locator('[data-session-overview-surface="popover"]');
      await overview.waitFor();
      const box = await overview.boundingBox();
      assert(
        box.width >= 240 &&
          box.width <= 580 &&
          box.x >= 0 &&
          box.x + box.width <= page.viewportSize().width,
        'Overview width or placement is outside the viewport'
      );
      for (const pattern of [
        /^Files$|^文件$/,
        /^Changes$|^变更$/,
        /^Terminal$|^终端$/,
        /^Browser$|^浏览器$/,
        /^README\.md$/,
      ]) {
        const row = overview.getByText(pattern);
        await row.waitFor();
        assert((await row.count()) === 1, `Duplicate navigation or artifact row: ${pattern}`);
      }
      assert(
        (await page.locator(toggleSelector).getAttribute('aria-pressed')) === before,
        'Overview changed workspace visibility'
      );
      await shot('progress-inspector');
      await page.keyboard.press('Escape');
      await overview.waitFor({ state: 'hidden' });
    }
  );

  let workspacePanel = null;
  await verify('right-panel: animates independently and keeps Overview in the header', async () => {
    await setWorkspaceOpen(page, false);
    const slot = page.locator('[data-shell-sidebar-slot]');
    const width = (await slot.boundingBox()).width;
    await page.locator(toggleSelector).click();
    const transition = await page.locator('[data-shell-right-surface-row]').evaluate((row) => {
      const style = getComputedStyle(row);
      return { property: style.transitionProperty, duration: parseFloat(style.transitionDuration) };
    });
    assert(
      transition.property.includes('grid-template-columns') && transition.duration > 0,
      'Workspace must animate its grid width'
    );
    await shot('right-panel-transition');
    await setWorkspaceOpen(page, true);
    workspacePanel = await desktop.boundingBox();
    assert(
      workspacePanel.width >= 320 && workspacePanel.height >= 300,
      'Workspace panel is too small'
    );
    assert(
      Math.abs((await slot.boundingBox()).width - width) <= 2,
      'Workspace resized the sidebar'
    );
    const toggleBox = await page.locator(toggleSelector).boundingBox();
    assert(
      toggleBox.x + toggleBox.width <= page.viewportSize().width,
      'Workspace toggle is clipped'
    );
    assert(
      (await page.locator('header [data-session-overview-trigger]').count()) === 1 &&
        !(await desktop.locator('[data-session-overview-trigger]').count()),
      'Overview is missing or duplicated in the workspace'
    );
    const frame = await page.locator('[data-shell-right-surface-slot]').evaluate((node) => ({
      surface: getComputedStyle(node).getPropertyValue('--oria-surface-canvas'),
      border: getComputedStyle(node).getPropertyValue('--oria-border-hairline'),
      width: parseFloat(getComputedStyle(node).borderTopWidth),
    }));
    assert(
      frame.surface && frame.border && frame.width > 0 && frame.width <= 1,
      'Workspace frame is missing its surface or hairline border'
    );
    await shot('right-panel');
    await setWorkspaceOpen(page, false);
    assert(
      (await page.locator('[data-shell-right-surface-slot]').boundingBox())?.width <= 2,
      'Workspace remained visible after closing'
    );
  });

  await verify(
    'workspace-home: opening the side panel shows compact actions without starting a terminal',
    async () => {
      await setWorkspaceOpen(page, true);
      const launcher = desktop.locator(launcherSelector);
      await launcher.waitFor();
      const items = launcher.locator('[data-oria-core-new-tab-action]');
      assert((await items.count()) === launchActions.length, 'Missing or extra workspace actions');
      const box = await desktop.boundingBox();
      for (const action of launchActions) {
        const row = await launcher
          .locator(`[data-oria-core-new-tab-action="${action}"]`)
          .boundingBox();
        assert(
          row.height >= 28 &&
            row.height <= 40 &&
            row.width <= box.width - 8 &&
            row.y >= box.y &&
            row.y + row.height <= box.y + box.height,
          `Launcher row out of bounds: ${action}`
        );
      }
      assert(
        !(await desktop.locator('[data-oria-core-interactive-terminal]').count()),
        'Launcher auto-started a terminal'
      );
      await shot('workspace-home');
    }
  );

  const firstUrl = detectedOrigin + '/auto-preview-check';
  const secondUrl = detectedOrigin + '/add-menu-suggest';
  await verify('workspace-home: address field opens the exact local URL', async () => {
    await navigatePreview(page, firstUrl);
  });

  await verify('workspace-add: plus opens New Tab actions without choosing a project', async () => {
    const add = page.locator('[data-oria-core-workspace-add-tab]');
    await add.click();
    const launcher = desktop.locator(launcherSelector);
    await launcher.waitFor();
    assert(
      !(await page.locator('[data-oria-core-identity-menu="workspace"]').isVisible()),
      'Project chooser unexpectedly opened'
    );
    for (const action of launchActions) {
      assert(
        await launcher.locator(`[data-oria-core-new-tab-action="${action}"]`).isEnabled(),
        `Missing launcher action: ${action}`
      );
    }
    assert(
      !(await launcher.locator('[data-oria-core-new-tab-action="timeline"]').count()),
      'Unexpected Timeline action in New Tab'
    );
    await shot('workspace-add-menu');
  });

  await verify(
    'workspace-add: detected URLs reopen the chosen preview, not the most recent one',
    async () => {
      await navigatePreview(page, secondUrl);
      const launcher = await openLauncher(page);
      const detected = (url) => launcher.locator(`[data-oria-core-new-tab-detected-url="${url}"]`);
      await detected(secondUrl).waitFor();
      await detected(firstUrl).click();
      await expectPreview(page, firstUrl);
    }
  );

  await verify('preview-tabs: independent preview tabs retain distinct addresses', async () => {
    const tabs = workspaceTab(page, 'preview');
    const ids = await tabs.evaluateAll((nodes) =>
      nodes.map((tab) => tab.dataset.oriaCoreWorkspaceTab)
    );
    assert(new Set(ids).size >= 2, 'Expected multiple independent preview tabs');
    for (const address of [secondUrl, firstUrl]) {
      await page.locator(`[data-oria-core-workspace-tab="url:${address}"]`).click();
      await expectPreview(page, address);
    }
    assert(
      !(await desktop.locator('[data-preview-internal-tabs]').count()),
      'Browser tabs should not nest another tab strip'
    );
  });

  await verify(
    'preview-tabs: closing the last browser tab releases its viewport and restores home',
    async () => {
      const previews = workspaceTab(page, 'preview');
      const count = await previews.count();
      assert(count >= 2, 'No independent browser tabs available to close');
      for (let index = 0; index < count; index++) await closeTab(page, previews.first());
      assert(
        !(await previews.count()) &&
          !(await desktop.locator('[data-preview-address-input]').count()),
        'Closed previews retained their chrome'
      );
      await setWorkspaceOpen(page, true);
      await desktop.locator(launcherSelector).waitFor();
    }
  );

  for (const kind of ['files', 'changes', 'preview', 'terminal']) {
    await verify(`workspace-tab: ${kind} activates its own content`, async () => {
      await openWorkspaceItem(page, kind);
      if (kind === 'files') {
        const tree = desktop.locator('[data-oria-core-project-file-tree]');
        await tree.waitFor();
        await tree.locator('input').first().waitFor();
      } else if (kind === 'changes') {
        await desktop
          .getByText(
            /Review changes|No file changes|Changed files|Uncommitted|审查变更|暂无文件变更|未提交|README\.md/i
          )
          .first()
          .waitFor();
      } else if (kind === 'preview') {
        await desktop.locator('[data-preview-toolbar] [data-preview-address-input]').waitFor();
        await desktop.locator('[data-oria-core-browser-viewport]').waitFor();
      } else {
        await desktop.locator('[data-oria-core-interactive-terminal]').first().waitFor();
        await desktop.locator('form textarea').waitFor();
      }
    });
  }

  await verify(
    'terminal-command: simulated command completes without leaking shell wrappers',
    async () => {
      const terminal = workspaceTab(page, 'terminal');
      if (await terminal.count()) await terminal.click();
      else await openWorkspaceItem(page, 'terminal');
      const command = desktop.locator('form textarea');
      await command.fill('echo verify-terminal');
      await desktop.locator('form [type="submit"]').click();
      await desktop
        .getByText(/Browser test runtime does not execute real shell commands/)
        .first()
        .waitFor();
      const text = await desktop.innerText();
      assert(
        text.includes('verify-terminal') && !/__NEW_CC_TERMINAL_DONE__|\$newccExitCode/.test(text),
        'Missing command or leaked completion sentinel'
      );
      await desktop.locator('[data-terminal-view]:not([data-terminal-loading])').waitFor();
      await command.waitFor({ state: 'hidden' });
    }
  );

  await verify('terminal-tabs: new terminal creates independent selectable sessions', async () => {
    const terminals = desktop.locator('[data-oria-core-interactive-terminal]');
    const original = await terminals.first().getAttribute('data-oria-core-interactive-terminal');
    await desktop.locator('[data-oria-core-new-terminal]').click();
    await terminals.nth(1).waitFor();
    const ids = await terminals.evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.oriaCoreInteractiveTerminal)
    );
    assert(
      new Set(ids).size >= 2 && ids.includes(original),
      'New terminal replaced the original session'
    );
    await desktop.locator(`[data-oria-core-interactive-terminal="${original}"]`).click();
    await desktop
      .getByText(/Browser test runtime does not execute real shell commands/)
      .first()
      .waitFor();
  });

  await verify(
    'thread-menu: pin and unpin persist without exposing a side-chat action',
    async () => {
      const row = page
        .locator('[data-sidebar-thread-row][data-sidebar-thread-active="true"]')
        .first();
      for (const [name, pinned] of [
        [/^(Pin|置顶)$/, true],
        [/^(Unpin|取消置顶)$/, false],
      ]) {
        await row.hover();
        await row.locator('[data-sidebar-thread-more]').click();
        // The pinned section heading is also labelled "Pin".
        const pin = page
          .locator('button:not([data-sidebar-section] button)')
          .filter({ hasText: name });
        await pin.waitFor();
        assert(
          !(await page.getByText(/^(Side chat|Side Question|侧边提问|侧边聊天)$/).count()),
          'Side question leaked into the thread menu'
        );
        await pin.click();
        await pin.waitFor({ state: 'hidden' });
        await page
          .locator('[data-sidebar-section="pinned"]')
          .waitFor({ state: pinned ? 'visible' : 'hidden' });
      }
    }
  );

  await verify(
    'side-chat: workspace draft survives folding and sends separately from the main thread',
    async () => {
      await openWorkspaceItem(page, 'side-chat');
      const side = desktop.locator('[data-side-chat-panel][data-side-chat-placement="right"]');
      await side.waitFor();
      const box = await side.boundingBox();
      assert(
        box.width >= 320 && Math.abs(box.width - (await desktop.boundingBox()).width) < 3,
        'Side chat should fill its workspace rail'
      );
      for (const [selector, max] of [
        ['[data-side-chat-header]', 48],
        ['[data-side-chat-context-bar]', 34],
        ['form', 140],
      ]) {
        const rect = await side.locator(selector).boundingBox();
        assert(rect.height > 0 && rect.height <= max, `Side chat ${selector} is not compact`);
      }
      const tab = workspaceTab(page, 'side-chat');
      assert((await tab.boundingBox()).height <= 30, 'Side chat tab is oversized');
      assert(
        !/border|bg-panel-elevated|shadow-control/.test(
          await side.locator('[data-side-chat-empty]').getAttribute('class')
        ),
        'Side chat empty state should be unframed'
      );
      const input = side.locator('[data-side-chat-input]');
      await input.fill('persist side chat draft');
      await setWorkspaceOpen(page, false);
      await setWorkspaceOpen(page, true);
      assert(
        (await input.inputValue()) === 'persist side chat draft',
        'Folding the panel lost the draft'
      );
      await input.fill('side chat smoke');
      await side.locator('[data-side-chat-send]').click();
      await side.getByText('side chat smoke', { exact: true }).first().waitFor();
      assert(
        !(await page
          .locator('[data-message-scroll]')
          .getByText('side chat smoke', { exact: true })
          .count()),
        'Side question leaked into main transcript'
      );
      await shot('side-chat');
      const close = page.locator('[data-oria-core-workspace-tab-close="side-chat"]');
      const dialog = page
        .getByRole('alertdialog')
        .filter({ hasText: /Close side chat|关闭侧边聊天/ });
      await tab.hover();
      await close.click();
      await dialog.getByRole('button', { name: /^Cancel$|^取消$/ }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert(
        await side.getByText('side chat smoke', { exact: true }).first().isVisible(),
        'Cancel lost the side question'
      );
      await tab.hover();
      await close.click();
      await dialog.getByRole('button', { name: /^Close side chat$|^关闭侧边聊天$/ }).click();
      await dialog.waitFor({ state: 'hidden' });
      await tab.waitFor({ state: 'detached' });
      await side.waitFor({ state: 'hidden' });
    }
  );

  await verify(
    'preview-browser-tools: screenshot evidence enters the composer as a PNG chip',
    async () => {
      await navigatePreview(page, firstUrl);
      for (const action of ['elements', 'screenshot', 'share', 'downloads']) {
        assert(
          await desktop.locator(`[data-browser-${action}-button]`).isEnabled(),
          `Missing browser action: ${action}`
        );
      }
      const before = await composer.inputValue();
      await desktop.locator('[data-browser-screenshot-button]').click();
      const chip = page.locator('[data-composer-context-chip]').last();
      await chip.waitFor();
      assert(
        (await composer.inputValue()) === before,
        'Browser evidence should not be pasted as expanded text'
      );
      const info = await chip.evaluate(async (node) => {
        const img = node.querySelector('img');
        if (img) await img.decode();
        return {
          text: node.textContent,
          title: node.title,
          alt: img?.alt,
          png: img?.src.startsWith('data:image/png;base64,'),
          width: img?.naturalWidth,
          height: img?.naturalHeight,
        };
      });
      assert(info.title.includes(firstUrl), 'Screenshot chip lost its source URL');
      assert(
        info.png && info.width === 640 && info.height === 400,
        `Expected a decodable preview PNG: ${JSON.stringify(info)}`
      );
      assert(
        /Screenshot|截图|Browser|浏览器/i.test(info.alt + ' ' + info.text + ' ' + info.title),
        'Chip is not labeled as screenshot evidence'
      );
    }
  );

  await verify(
    'voice-button: compact dictation control exposes its listening state and tooltip',
    async () => {
      await setWorkspaceOpen(page, false);
      const voice = page.locator('[data-composer-action="voice"]');
      assert(await voice.isEnabled(), 'Dictation button should be enabled');
      assert(
        ['true', 'false'].includes(await voice.getAttribute('data-voice-listening')),
        'Missing listening state'
      );
      assert(
        (await voice.innerText()).trim().length <= 2,
        'Dictation button has a persistent text label'
      );
      const hint =
        (await voice.getAttribute('title')) || (await voice.getAttribute('data-tooltip-title'));
      assert(
        /dictat|听写|voice input|语音输入/i.test(hint),
        'The dictation control has no descriptive tooltip'
      );
      await voice.hover();
      await page.getByRole('tooltip').filter({ hasText: hint }).waitFor();
    }
  );
  await verify('attachment-menu: opens Files and folders and dismisses with Escape', async () => {
    const attach = page.locator('[data-composer-action="attach"]');
    await attach.click();
    const menu = page.locator('[data-composer-add-menu]');
    await menu
      .locator('[data-composer-add-files]')
      .filter({ hasText: /Files and folders|文件和文件夹|文件与文件夹/ })
      .waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert(await attach.isVisible(), 'Closing the menu hid the attachment control');
  });

  // --- Final screenshot ---
  await page.screenshot({ path: path.join(outputDir, 'latest.png'), fullPage: true });

  await browser.close();

  // --- Determine overall status ---
  const failedCount = interactions.filter((i) => i.status === 'fail').length;
  const passedCount = interactions.filter((i) => i.status === 'pass').length;
  const skippedCount = interactions.filter((i) => i.status === 'skip').length;
  const allPassed = failedCount === 0 && pageErrors.length === 0;

  const smokeStatus = 'UI smoke passed';
  const interactionStatus = allPassed
    ? `core interaction regression passed (${passedCount} passed, ${skippedCount} skipped)`
    : `core interaction regression: ${failedCount} failed, ${passedCount} passed, ${skippedCount} skipped, ${pageErrors.length} page errors`;

  const report = {
    ok: allPassed,
    url,
    status: {
      smoke: smokeStatus,
      interactions: interactionStatus,
      note: 'Electron IPC / Agent E2E still needs manual or Electron-run validation',
    },
    screenshots: {
      initial: path.join(outputDir, 'latest-initial.png'),
      settings: path.join(outputDir, 'latest-settings.png'),
      modelMenu: path.join(outputDir, 'latest-model-menu.png'),
      progressInspector: path.join(outputDir, 'latest-progress-inspector.png'),
      sideChat: path.join(outputDir, 'latest-side-chat.png'),
      workspaceHome: path.join(outputDir, 'latest-workspace-home.png'),
      rightPanel: path.join(outputDir, 'latest-right-panel.png'),
      workspaceAddMenu: path.join(outputDir, 'latest-workspace-add-menu.png'),
      final: path.join(outputDir, 'latest.png'),
    },
    initial,
    settingsBoxBefore,
    settingsBoxAfter,
    workspacePanel,
    coverageNotes: [
      'Current Workbench uses a right-side New Tab page, provider-grouped model choices and session Overview. The former bottom dock, provider drill-down and progress inspector are retired.',
      'Browser mock exercises a pending tool approval through completion. It does not generate or execute a legacy Act plan.',
      'MCP uses the GitHub connector details in Extensions. The legacy /source command is not wired to the active composer.',
      'Detected URLs now come from open previews and tool output, not unsent composer drafts.',
    ],
    interactions,
    pageErrors,
    consoleErrors,
  };

  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log(`\n--- Summary ---`);
  console.log(`Smoke: ${smokeStatus}`);
  console.log(`Interactions: ${interactionStatus}`);
  console.log(`Note: ${report.status.note}`);
  console.log(`\nReport: ${reportPath}`);

  if (!allPassed) {
    process.exit(1);
  }
}

run().catch(async (error) => {
  const report = {
    ok: false,
    url: 'unknown',
    status: {
      smoke: 'UI smoke failed',
      interactions: 'core interaction regression: not reached',
      note: 'Electron IPC / Agent E2E still needs manual or Electron-run validation',
    },
    error: error instanceof Error ? error.message : String(error),
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
});
