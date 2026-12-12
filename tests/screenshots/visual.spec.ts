import { test, expect, type Page } from '@playwright/test';

const BROWSER_RUNTIME_STORAGE_KEY = 'new-cc-browser-runtime-mock-v1';

type SidebarVisualState =
  'default' | 'recovered' | 'activity' | 'loading' | 'error' | 'empty' | 'expanded';

function sidebarProject(index: number) {
  const suffix = String(index).padStart(2, '0');
  return {
    id: `visual-project-${suffix}`,
    name: `Visual Project ${suffix}`,
    root_path: `/visual/project-${suffix}`,
    description: '',
    created_at: `2026-07-${suffix}T00:00:00.000Z`,
    updated_at: `2026-08-${suffix}T00:00:00.000Z`,
    last_opened_at: `2026-08-${suffix}T00:00:00.000Z`,
  };
}

function sidebarSession(input: {
  id: string;
  title: string;
  updatedAt: string;
  root?: string;
  pinned?: boolean;
}) {
  return {
    id: input.id,
    title: input.title,
    description: input.root ?? '',
    updated_at: input.updatedAt,
    mode: 'auto',
    project_id: input.root ? `project:${input.root}` : null,
    workspace_root: input.root ?? null,
    workspace_kind: input.root ? 'project' : 'projectless',
    session_kind: 'root',
    parent_session_id: null,
    archived_at: null,
    pinned: input.pinned ? 1 : 0,
  };
}

function sidebarVisualFixture(state: SidebarVisualState) {
  const projects =
    state === 'empty' || state === 'loading' || state === 'error'
      ? []
      : Array.from({ length: state === 'expanded' ? 17 : 3 }, (_, index) =>
          sidebarProject(index + 1)
        );
  const sessions =
    state === 'empty' || state === 'loading' || state === 'error'
      ? []
      : [
          sidebarSession({
            id: 'visual-pinned-projectless',
            title: 'Pinned planning conversation',
            updatedAt: '2026-08-21T11:52:00.000Z',
            pinned: true,
          }),
          sidebarSession({
            id: 'visual-pinned-project',
            title: 'Pinned project review',
            updatedAt: '2026-08-21T08:00:00.000Z',
            root: '/visual/project-01',
            pinned: true,
          }),
          sidebarSession({
            id: 'visual-recent',
            title: 'Recent independent conversation with a long title',
            updatedAt: '2026-08-20T11:00:00.000Z',
          }),
          sidebarSession({
            id: 'visual-project-session',
            title: 'Project implementation notes',
            updatedAt: '2026-08-15T12:00:00.000Z',
            root: '/visual/project-01',
          }),
          ...(state === 'recovered'
            ? [
                sidebarSession({
                  id: 'visual-recovered',
                  title: 'Recovered history remains available',
                  updatedAt: '2026-07-20T12:00:00.000Z',
                  root: '/visual/removed-project',
                }),
              ]
            : []),
        ];
  return {
    sessions,
    messages: [],
    projects,
    runEvents: [],
    automations:
      state === 'activity'
        ? [
            {
              id: 'visual-running-automation',
              name: 'Nightly verification',
              description: 'Runs the deterministic sidebar checks.',
              command: 'npm test',
              enabled: true,
              schedule: '0 2 * * *',
              createdAt: '2026-08-20T00:00:00.000Z',
              updatedAt: '2026-08-20T12:00:00.000Z',
              status: 'running',
              lastRunAt: '2026-08-20T12:00:00.000Z',
              runHistory: [],
            },
            {
              id: 'visual-attention-automation',
              name: 'Release approval needed',
              description: 'Requires a truthful action in the automation center.',
              command: 'npm run build',
              enabled: true,
              schedule: 'manual',
              createdAt: '2026-08-20T00:00:00.000Z',
              updatedAt: '2026-08-20T11:00:00.000Z',
              status: 'error',
              lastRunAt: '2026-08-20T11:00:00.000Z',
              runHistory: [],
            },
          ]
        : [],
  };
}

async function installComposerIdentityFixture(
  page: Page,
  fixture: ReturnType<typeof sidebarVisualFixture>
) {
  await page.addInitScript(
    ({ key, state }) => {
      window.localStorage.setItem(key, JSON.stringify(state));
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        get: () => undefined,
        set: (api: Window['electronAPI']) => {
          api.oriaCore.listProfiles = async () => ['work', 'review'];
          api.oriaCore.listModelOptions = async ({ profile }) => ({
            profile,
            current: { provider: 'browser-mock', model: 'browser-mock-model' },
            sessionCurrent: null,
            deferred: null,
            refreshedAt: '2026-08-21T12:00:00.000Z',
            providers: [
              {
                slug: 'browser-mock',
                name: 'Browser Mock',
                source: 'builtin',
                configured: true,
                authenticated: true,
                available: true,
                current: true,
                userDefined: false,
                authKind: 'api_key',
                warning: null,
                models: [
                  {
                    provider: 'browser-mock',
                    model: 'browser-mock-model',
                    name: 'Browser Mock Model',
                    featured: true,
                    supportsFast: false,
                    supportsReasoning: false,
                    contextWindow: null,
                    inputPrice: null,
                    outputPrice: null,
                    warning: null,
                  },
                ],
              },
            ],
          });
          api.oriaCore.getProfileCatalog = async () => ({
            activeProfile: null,
            profiles: [
              {
                name: 'Default',
                profile: null,
                isDefault: true,
                path: '/browser-mock/oria-core/default',
                gatewayRunning: true,
                model: null,
                provider: null,
                skillCount: 0,
                description: 'Default Agent',
                descriptionAuto: false,
              },
              {
                name: 'Work',
                profile: 'work',
                isDefault: false,
                path: '/browser-mock/oria-core/work',
                gatewayRunning: true,
                model: null,
                provider: null,
                skillCount: 0,
                description: 'Implementation Agent',
                descriptionAuto: false,
              },
              {
                name: 'Review',
                profile: 'review',
                isDefault: false,
                path: '/browser-mock/oria-core/review',
                gatewayRunning: true,
                model: null,
                provider: null,
                skillCount: 0,
                description: 'Review Agent',
                descriptionAuto: false,
              },
            ],
          });
          Object.defineProperty(window, 'electronAPI', {
            configurable: true,
            writable: true,
            value: api,
          });
        },
      });
    },
    { key: BROWSER_RUNTIME_STORAGE_KEY, state: fixture }
  );
}

async function openEditableComposerIdentity(page: Page) {
  await page.goto('/?mockOriaCore=1');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  const sidebar = page.locator('[data-shell-sidebar]');
  if ((await sidebar.count()) === 0 || !(await sidebar.isVisible())) {
    await page.locator('[data-shell-toggle-sidebar]').click();
    await expect(sidebar).toBeVisible();
  }
  await sidebar
    .getByRole('button', { name: /^(New chat|新对话)$/u })
    .first()
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeEnabled();
  await expect(page.locator('[data-oria-core-agent-trigger]')).toHaveCount(0);
  if (
    (await page.evaluate(() => innerWidth)) < 800 &&
    (await page.locator('[data-shell-sidebar-row]').getAttribute('data-shell-sidebar-open')) ===
      'true'
  ) {
    await page.locator('[data-shell-toggle-sidebar]').click();
  }
}

async function assertComposerIdentityGeometry(page: Page) {
  const selectors = [
    '[data-composer-shell]',
    '[data-composer-identity-controls]',
    '[data-oria-core-model-trigger]',
    '[data-composer-action="send"]',
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    await expect(locator).toBeVisible();
    await expect(locator).toBeInViewport({ ratio: 1 });
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
    expect(box!.y + box!.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight));
  }
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
          document.documentElement.scrollHeight <= document.documentElement.clientHeight
      )
    )
    .toBe(true);
}

async function openSidebarVisual(page: Page, state: SidebarVisualState) {
  await page.addInitScript(
    ({ key, fixture }) => window.localStorage.setItem(key, JSON.stringify(fixture)),
    { key: BROWSER_RUNTIME_STORAGE_KEY, fixture: sidebarVisualFixture(state) }
  );
  const projectMode = state === 'loading' || state === 'error' ? `&sidebarProjects=${state}` : '';
  await page.goto(`/?mockOriaCore=1${projectMode}`);
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  const sidebarRow = page.locator('[data-shell-sidebar-row]');
  // The cold Vite page hydrates the persisted layout immediately after the
  // shell mounts. Wait for that one-time reconciliation before exercising the
  // real header toggle so it cannot overwrite the click.
  await page.waitForTimeout(250);
  if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
    await page.locator('[data-shell-toggle-sidebar]').click();
  }
  await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
  const sidebar = page.locator('[data-shell-sidebar]');
  const header = sidebar.locator('[data-shell-sidebar-header]');
  await expect(header.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
  await expect(sidebar.locator('[data-sidebar-search-trigger]')).toHaveAccessibleName('Search');
  if (state === 'activity') {
    // The shell retired the Activity shortcut. Verify that integration contract
    // before exercising the retained filter and list in the component harness.
    await expect(sidebar.locator('[data-sidebar-activity-trigger]')).toHaveCount(0);
    await page.goto('/tests/screenshots/fixtures/compatibility-probes.html?activity');
    const activity = page.locator('[data-compatibility-activity]');
    await activity.locator('[data-sidebar-activity-trigger]').click();
    const filter = activity.locator('[data-sidebar-activity-filter-trigger]');
    const running = activity.getByText('Nightly verification', { exact: true });
    const attention = activity.getByText('Release approval needed', { exact: true });
    await filter.click();
    await activity.locator('[data-sidebar-activity-filter="running"]').click();
    await expect(running).toBeVisible();
    await expect(attention).toHaveCount(0);
    await filter.click();
    await activity.locator('[data-sidebar-activity-filter="all"]').click();
    await expect(activity.locator('[data-sidebar-activity-results]')).toBeVisible();
    await expect(running).toBeVisible();
    await expect(attention).toBeVisible();
    return activity;
  }
  if (state === 'recovered') {
    const recovered = sidebar
      .locator('[data-sidebar-project-row]')
      .filter({ hasText: /Not added|\u672a\u6dfb\u52a0/ });
    await expect(recovered).toHaveCount(1);
    await recovered.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    const restore = recovered.getByRole('button', { name: 'Re-add project' });
    await restore.focus();
    await expect(restore).toBeFocused();
    await expect(restore).toBeVisible();
  }
  if (state === 'expanded') {
    const showMore = sidebar.locator('[data-sidebar-project-show-more]');
    await showMore.click();
    await expect(sidebar.locator('[data-sidebar-project-row]')).toHaveCount(17);
    await expect(showMore).toHaveCount(0);
  }
  if (state === 'default' || state === 'recovered' || state === 'expanded') {
    const timestampLabels = await sidebar.locator('[data-sidebar-thread-time]').allTextContents();
    expect(new Set(timestampLabels).size).toBeGreaterThanOrEqual(3);
  }
  return sidebar;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-08-21T12:00:00.000Z'));
});

async function openSettingsForSnapshot(page: Page) {
  await page.goto('/?mockOriaCore=1');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.locator('[data-settings-shell][data-settings-layout="page"]');
  const general = settings.locator('[data-settings-nav-item="general"]');
  await expect(general).not.toHaveAttribute('data-settings-nav-active', 'true');
  await expect(general).toHaveAttribute('aria-current', 'page');
  await expect(settings.locator('[data-settings-tab="appearance"]')).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(settings.locator('[data-settings-page]')).toBeVisible();
  await expect(settings.locator('[data-settings-page-header]')).toBeVisible();
  await expect(settings.locator('[data-settings-page-content]')).toBeVisible();
  const panes = await settings.evaluate((shell) => {
    const directory = shell.querySelector<HTMLElement>('[data-settings-directory]')!;
    const detail = shell.querySelector<HTMLElement>('[data-settings-detail]')!;
    const visible = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return style.display !== 'none' && element.getBoundingClientRect().width > 0;
    };
    return {
      width: shell.getBoundingClientRect().width,
      visibleCount: Number(visible(directory)) + Number(visible(detail)),
    };
  });
  expect(panes.visibleCount).toBe(panes.width < 560 ? 1 : 2);
}

async function openRightWorkspaceView(
  page: Page,
  view: 'terminal' | 'changes' | 'preview' | 'files'
) {
  if (await page.locator('[data-oria-core-chat-shell]').isVisible()) {
    const toggle = page.locator('[data-shell-toggle-right-panel]').first();
    await expect(toggle).toBeEnabled();
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const desktop = page.locator('[data-oria-core-desktop-workspace]');
    await expect(desktop).toBeVisible();
    // Browser launches a preview tab. The separate document preview action
    // is only offered when a previewable artifact is available.
    const action = view === 'preview' ? 'browser' : view;
    await desktop.locator(`[data-oria-core-new-tab-action="${action}"]`).click();
    const tab = page.locator(`[data-oria-core-workspace-tab-kind="${view}"]`);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await page.mouse.move(0, 0);
    return;
  }
  const rightSurfaceRow = page.locator('[data-shell-right-surface-row]');
  if ((await rightSurfaceRow.getAttribute('data-shell-right-surface-open')) !== 'true') {
    await page.locator('[data-shell-toggle-right-panel]').first().click();
  }
  await expect(rightSurfaceRow).toHaveAttribute('data-shell-right-surface-open', 'true');

  const panel = page.locator('[data-workspace-placement="right"]');
  await expect(panel).toBeVisible();
  const existingTab = panel.locator(`button[data-codex-shell-tab="${view}"]`).first();

  if ((await existingTab.count()) > 0 && (await existingTab.isVisible())) {
    await existingTab.click();
  } else {
    const addButton = panel.locator('[data-workspace-add-button]').first();
    await expect(addButton).toBeVisible();
    await addButton.click();

    const homeCard = panel.locator(`[data-workspace-home-card="${view}"]`).first();
    if ((await homeCard.count()) > 0 && (await homeCard.isVisible())) {
      await homeCard.click();
    } else {
      const menuItem = page.locator(`[data-workspace-add-item="${view}"]`).first();
      await expect(menuItem).toBeVisible();
      await menuItem.click();
    }
  }

  await expect(panel.locator(`[data-codex-shell-tab="${view}"]`).first()).toBeVisible();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(350);
}

test.describe('Visual regression — Light theme', () => {
  test.use({ colorScheme: 'light' });

  test('empty chat shell', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('main', { timeout: 10_000 });
    await expect(page).toHaveScreenshot('chat-empty-light.png', {
      fullPage: false,
    });
  });

  test('settings modal', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 480 });
    await openSettingsForSnapshot(page);
    await expect(page).toHaveScreenshot('settings-modal-light-compact.png', {
      fullPage: false,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    const settings = page.locator('[data-settings-shell]');
    await settings.getByRole('searchbox', { name: /设置|settings/i }).focus();
    await expect
      .poll(() => settings.evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true);
    await expect(page).toHaveScreenshot('settings-modal-light.png', {
      fullPage: false,
    });
  });
});

test.describe('Visual regression — Dark theme', () => {
  test.use({ colorScheme: 'dark' });

  test('empty chat shell', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('main', { timeout: 10_000 });
    await expect(page).toHaveScreenshot('chat-empty-dark.png', {
      fullPage: false,
    });
  });

  test('settings modal', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 480 });
    await openSettingsForSnapshot(page);
    await expect(page).toHaveScreenshot('settings-modal-dark-compact.png', {
      fullPage: false,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    const settings = page.locator('[data-settings-shell]');
    await settings.getByRole('searchbox', { name: /设置|settings/i }).focus();
    await expect
      .poll(() => settings.evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true);
    await expect(page).toHaveScreenshot('settings-modal-dark.png', {
      fullPage: false,
    });
  });
});

test.describe('Sidebar and panels', () => {
  test('sidebar visible', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('main');
    await page.waitForSelector('[data-shell-sidebar-row]', { timeout: 3_000 });
    const sidebarRow = page.locator('[data-shell-sidebar-row]');
    if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
      await page.locator('[data-shell-toggle-sidebar]').click();
    }
    await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
    await page.waitForTimeout(350);
    await page.locator('[data-shell-header-title]').evaluate((element) => {
      (element as HTMLElement).style.visibility = 'hidden';
    });
    await expect(page).toHaveScreenshot('sidebar.png', {
      fullPage: false,
    });
  });

  test('right panel terminal tab', async ({ page }) => {
    await page.goto('/?mockOriaCore=1&mockSession=1&mockHistory=1&sessionId=preview-session-001');
    await expect(page.locator('[data-shell-header-title]')).toHaveText('预览环境 · 活动会话');
    await openRightWorkspaceView(page, 'terminal');
    await expect(page).toHaveScreenshot('right-panel-terminal.png', {
      fullPage: false,
    });
  });

  test('right panel changes tab', async ({ page }) => {
    await page.goto('/?mockOriaCore=1&mockSession=1&mockHistory=1&sessionId=preview-session-001');
    await expect(page.locator('[data-shell-header-title]')).toHaveText('预览环境 · 活动会话');
    await openRightWorkspaceView(page, 'changes');
    await expect(page).toHaveScreenshot('right-panel-changes.png', {
      fullPage: false,
    });
  });

  test('right panel preview tab', async ({ page }) => {
    await page.goto('/?mockOriaCore=1&mockSession=1&mockHistory=1&sessionId=preview-session-001');
    await expect(page.locator('[data-shell-header-title]')).toHaveText('预览环境 · 活动会话');
    await openRightWorkspaceView(page, 'preview');
    await expect(page).toHaveScreenshot('right-panel-preview.png', {
      fullPage: false,
    });
  });

  test('right panel files tab', async ({ page }) => {
    await page.goto('/?mockOriaCore=1&mockSession=1&mockHistory=1&sessionId=preview-session-001');
    await expect(page.locator('[data-shell-header-title]')).toHaveText('预览环境 · 活动会话');
    await openRightWorkspaceView(page, 'files');
    await expect(page).toHaveScreenshot('right-panel-files.png', {
      fullPage: false,
    });
  });
});

test.describe('Input area', () => {
  test('input area visible', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('main');
    await page.waitForTimeout(500);
    await expect(page.locator('[data-composer-shell]')).toHaveScreenshot('input-area.png');
  });

  test('mode dropdown open', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('main');
    await page.waitForTimeout(500);
    const modeBtn = page
      .locator('[data-agent-mode-trigger]')
      .or(page.locator('[data-oria-core-permission-mode-trigger]'));
    await expect(modeBtn).toBeVisible();
    await modeBtn.click();
    await expect(modeBtn).toHaveAttribute('aria-expanded', 'true');
    const modes = page
      .locator('[data-agent-mode-option]')
      .or(page.locator('[data-oria-core-permission-mode]'));
    await expect(modes.first()).toBeVisible();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await expect(page).toHaveScreenshot('mode-dropdown.png', { fullPage: false });
  });
});

for (const menu of [
  {
    name: 'mention',
    trigger: '@',
    row: '[data-mention-source]',
    highlight: 'data-mention-selected',
  },
  {
    name: 'slash',
    trigger: '/',
    row: '[data-composer-completion-drawer] [role="option"]',
    highlight: 'data-completion-selected',
  },
]) {
  test(`keyboard navigation in ${menu.name} suggestions keeps the composer anchored`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installComposerIdentityFixture(page, sidebarVisualFixture('empty'));
    await openEditableComposerIdentity(page);
    const input = page.locator('[data-composer-input]');
    const shell = page.locator('[data-composer-shell]');
    const bottom = () => shell.evaluate((node) => node.getBoundingClientRect().bottom);
    await expect.poll(bottom).toBe(900);
    await input.fill(menu.trigger);
    const rows = page.locator(menu.row);
    await expect(rows.first()).toHaveAttribute(menu.highlight, 'true');
    const count = await rows.count();
    expect(count).toBeGreaterThan(1);
    for (let i = 1; i < count; i++) await input.press('ArrowDown');
    await expect(rows.last()).toHaveAttribute(menu.highlight, 'true');
    await expect(rows.last()).toBeInViewport({ ratio: 1 });
    await expect(input).toBeFocused();
    expect(await bottom()).toBe(900);
    await page.setViewportSize({ width: 640, height: 480 });
    await expect.poll(bottom).toBe(480);
    await expect(rows.last()).toBeInViewport({ ratio: 1 });
    await input.press('Escape');
    await expect(rows).toHaveCount(0);
    await expect(input).toHaveValue(menu.trigger);
    await expect(shell).toBeInViewport({ ratio: 1 });
  });
}

test.describe('Composer identity visuals', () => {
  test('composer identity workspace menu — light standard', async ({ page }) => {
    test.info().annotations.push({ type: 'visual', description: 'composer identity' });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = sidebarVisualFixture('empty');
    fixture.projects = [
      {
        ...sidebarProject(1),
        name: 'app',
        root_path: '/clients/alpha/app',
      },
      {
        ...sidebarProject(2),
        name: 'app',
        root_path: '/clients/beta/app',
      },
    ];
    await installComposerIdentityFixture(page, fixture);
    await openEditableComposerIdentity(page);
    await page.locator('[data-oria-core-workspace-trigger]').click();
    await expect(page.locator('[data-oria-core-identity-menu="workspace"]')).toBeVisible();
    await expect(page.getByText('/clients/alpha/app', { exact: true })).toBeVisible();
    await expect(page.getByText('/clients/beta/app', { exact: true })).toBeVisible();
    await assertComposerIdentityGeometry(page);
    await page.mouse.move(1436, 4);
    await page.waitForTimeout(750);
    await expect(page).toHaveScreenshot(
      'codex-composer-identity-workspace-menu-light-standard.png',
      {
        fullPage: false,
        maxDiffPixelRatio: 0.0005,
      }
    );
  });

  test('composer identity agent mentions — dark standard', async ({ page }) => {
    test.info().annotations.push({ type: 'visual', description: 'composer identity' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await installComposerIdentityFixture(page, sidebarVisualFixture('empty'));
    await openEditableComposerIdentity(page);
    // The workbench lists agents as @ mentions. The keyboard highlight
    // moves while focus stays in the composer.
    const input = page.locator('[data-composer-input]');
    await input.fill('@');
    const agents = page.locator('[data-mention-source="sub-agent"]');
    await expect(agents).toHaveCount(3);
    await expect(agents.nth(0)).toContainText(/Default|Oria/u);
    await expect(agents.nth(1)).toContainText('Work');
    await expect(agents.nth(2)).toContainText('Review');
    await expect(agents.nth(0)).toHaveAttribute('data-mention-selected', 'true');
    await input.press('ArrowDown');
    await expect(agents.nth(1)).toHaveAttribute('data-mention-selected', 'true');
    await expect(input).toBeFocused();
    await assertComposerIdentityGeometry(page);
    await page.mouse.move(1436, 4);
    await page.waitForTimeout(750);
    await expect(page).toHaveScreenshot('codex-composer-identity-agent-menu-dark-standard.png', {
      fullPage: false,
      maxDiffPixelRatio: 0.0005,
    });
  });

  test('composer identity editable row — light compact', async ({ page }) => {
    test.info().annotations.push({ type: 'visual', description: 'composer identity' });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 640, height: 480 });
    await installComposerIdentityFixture(page, sidebarVisualFixture('empty'));
    await openEditableComposerIdentity(page);
    const input = page.locator('[data-composer-input]');
    await input.fill('/profile work');
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(page.locator('[data-composer-context-chip]')).toContainText('work');
    await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeEnabled();
    await assertComposerIdentityGeometry(page);
    await page.mouse.move(636, 4);
    await page.waitForTimeout(750);
    await expect(page).toHaveScreenshot('codex-composer-identity-editable-light-compact.png', {
      fullPage: false,
    });
  });

  test('composer identity read-only row — dark compact', async ({ page }) => {
    test.info().annotations.push({ type: 'visual', description: 'composer identity' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 640, height: 480 });
    const fixture = sidebarVisualFixture('empty');
    fixture.sessions = [
      sidebarSession({
        id: 'visual-readonly-conversation',
        title: 'Existing read-only conversation',
        updatedAt: '2026-08-21T11:30:00.000Z',
      }),
    ];
    await installComposerIdentityFixture(page, fixture);
    await page.goto('/?mockOriaCore=1&sessionId=visual-readonly-conversation');
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await expect(
      page
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: 'Existing read-only conversation' })
    ).toHaveAttribute('data-sidebar-thread-active', 'true');
    // An existing empty session still shows its locked project. Once the
    // conversation has messages the identity tray is intentionally absent.
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      'visual-readonly-conversation'
    );
    await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeDisabled();
    await expect(page.locator('[data-oria-core-agent-trigger]')).toHaveCount(0);
    await assertComposerIdentityGeometry(page);
    await page.mouse.move(636, 4);
    await page.waitForTimeout(750);
    await expect(page).toHaveScreenshot('codex-composer-identity-readonly-dark-compact.png', {
      fullPage: false,
    });
  });
});

for (const visual of [
  { name: 'light-standard', colorScheme: 'light' as const, width: 1440, height: 900 },
  { name: 'dark-compact', colorScheme: 'dark' as const, width: 900, height: 480 },
]) {
  test.describe(`Codex-aligned sidebar — ${visual.name}`, () => {
    test.use({ colorScheme: visual.colorScheme });

    for (const state of [
      'default',
      'recovered',
      'activity',
      'loading',
      'error',
      'empty',
      'expanded',
    ] as const) {
      test(`${state} state`, async ({ page }) => {
        await page.setViewportSize({ width: visual.width, height: visual.height });
        const sidebar = await openSidebarVisual(page, state);
        await page.mouse.move(visual.width - 4, 4);
        await expect(sidebar).toHaveScreenshot(`codex-sidebar-${state}-${visual.name}.png`);
      });
    }
  });
}
