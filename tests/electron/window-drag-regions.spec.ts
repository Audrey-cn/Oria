import { expect, test, type Locator } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

import { launchInitializedApp } from './electron-launch';

/** Minimal Hermes fixture state: one projectless session so the shell boots
 *  with an active session (the right-surface workspace strip only mounts with
 *  one). Shape mirrors tests/electron/codex-sidebar-alignment.spec.ts. */
async function writeOriaCoreState(statePath: string) {
  await writeFile(
    statePath,
    `${JSON.stringify({
      nextSession: 2,
      projects: [],
      sessions: [
        {
          session_id: 'drag-probe-session',
          title: 'Drag probe conversation',
          cwd: null,
          workspace_kind: 'projectless',
          profile: null,
          updated_at: '2026-08-22T00:00:00.000Z',
          archived: false,
          pinned: false,
          messages: [{ role: 'assistant', content: 'Drag probe anchor.' }],
          semanticArchive: null,
        },
      ],
      profileHandoffs: [],
      profileHandoffTombstones: [],
      profileHandoffCrashEvents: [],
      profileHandoffWorkflowArchives: {},
      queueControllers: [],
    })}\n`,
    'utf8'
  );
}

/**
 * Window-top drag coverage: with titleBarStyle hiddenInset, window dragging is
 * renderer-driven (-webkit-app-region: drag on top strips). Every top strip of
 * every surface must be a drag region, and every interactive child inside a
 * strip must opt out with -webkit-app-region: no-drag or clicks get swallowed.
 * Contract follows the Codex reference (`.draggable` / `.no-drag`).
 */
async function appRegion(locator: Locator): Promise<string | null> {
  return locator.evaluate((element) =>
    getComputedStyle(element).getPropertyValue('-webkit-app-region').trim()
  );
}

/** Chromium's drag hit-test resolves the nearest ancestor (inclusive) with an
 *  explicit -webkit-app-region declaration; a drag ancestor swallows clicks on
 *  everything below it, so a button is clickable iff that resolution is not
 *  'drag'. Model it on the deepest element at the button's center. */
async function regionAtButtonCenter(button: Locator): Promise<string | null> {
  return button.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!hit) return null;
    let cursor: Element | null = hit;
    while (cursor) {
      const region = getComputedStyle(cursor).getPropertyValue('-webkit-app-region').trim();
      if (region === 'drag' || region === 'no-drag') return region;
      cursor = cursor.parentElement;
    }
    return 'none';
  });
}

async function expectAllButtonsClickable(root: Locator) {
  const buttons = root.locator('button');
  const count = await buttons.count();
  for (let index = 0; index < count; index += 1) {
    const button = buttons.nth(index);
    // During initial layout the traffic-light inset and workspace panel can
    // still move. Check the center only once the button really receives hits.
    await button.click({ trial: true });
    const label = (await button.getAttribute('aria-label')) ?? (await button.innerText());
    await expect
      .poll(() => regionAtButtonCenter(button), { message: `drag region at button "${label}"` })
      .toBe('no-drag');
  }
}

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('window top strips are draggable and their buttons opt out (main shell)', async ({}, testInfo) => {
  const statePath = testInfo.outputPath('drag-state.json');
  await writeOriaCoreState(statePath);
  const { page, cleanup } = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
  });
  try {
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();

    // Main header strip (CodexHeader) — pre-existing drag region.
    await expect(page.locator('[data-oria-core-chat-shell] header.draggable').first()).toHaveCount(
      1
    );
    await expect
      .poll(() => appRegion(page.locator('[data-oria-core-chat-shell] header.draggable').first()))
      .toBe('drag');

    // Sidebar top strip (brand row + hiddenInset traffic-light zone).
    const sidebarWrapper = page.locator('[data-shell-sidebar] > div.draggable').first();
    await expect(sidebarWrapper).toHaveCount(1);
    await expect.poll(() => appRegion(sidebarWrapper)).toBe('drag');
    await expectAllButtonsClickable(sidebarWrapper);

    // Hermes workspace view strip (top of the right surface). It only mounts
    // when the right panel is open — open it via the header toggle.
    await page.getByRole('button', { name: 'Drag probe conversation' }).click();
    const rightPanelToggle = page.locator('[data-shell-toggle-right-panel]');
    await expect(rightPanelToggle).toBeVisible();
    await expect.poll(() => regionAtButtonCenter(rightPanelToggle)).toBe('no-drag');
    await rightPanelToggle.click();
    const workspaceStrip = page
      .locator('[data-oria-core-workspace-tab-strip-controller]')
      .locator(
        "xpath=ancestor-or-self::*[contains(concat(' ', normalize-space(@class), ' '), ' draggable ')][1]"
      );
    await expect(workspaceStrip).toHaveCount(1);
    await expect.poll(() => appRegion(workspaceStrip)).toBe('drag');
    await expectAllButtonsClickable(workspaceStrip);
  } finally {
    await cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('window top strips are draggable in settings panel (inline overlay)', async ({}, testInfo) => {
  const statePath = testInfo.outputPath('settings-drag-state.json');
  await writeOriaCoreState(statePath);
  const { page, cleanup } = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
  });
  try {
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await page.locator('.shell-dock-user-button:visible').click();

    const settings = page.locator('[data-settings-shell]');
    await expect(settings).toBeVisible();

    // The directory's top spacer now owns the traffic-light drag region.
    const strip = settings.locator('[data-settings-directory] > .draggable[aria-hidden="true"]');
    await expect(strip).toBeVisible();
    await expect.poll(() => appRegion(strip)).toBe('drag');
    const bounds = await strip.boundingBox();
    expect(bounds!.y).toBe(0);
    expect(bounds!.height).toBeGreaterThanOrEqual(28);
    const backButton = settings.locator('[data-settings-back-button]').first();
    await expect.poll(() => appRegion(backButton)).toBe('no-drag');

    // Functional proof: the no-drag back button still receives clicks (closes settings).
    await backButton.click();
    await expect(settings).toBeHidden();
  } finally {
    await cleanup();
  }
});
