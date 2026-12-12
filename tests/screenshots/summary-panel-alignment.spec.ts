import { expect, test, type Page } from '@playwright/test';

// Use the same software rasterizer in headless Chromium and installed Edge.
// Hardware acceleration changes a few antialiased SVG pixels on macOS.
test.use({ launchOptions: { args: ['--disable-gpu'] } });

const SETTINGS_STORAGE_KEY = 'new-cc-settings';

interface SummaryFixtureOptions {
  language: 'en' | 'zh';
  theme: 'light' | 'dark';
  width: number;
  height: number;
}

async function installSummaryFixture(page: Page, options: SummaryFixtureOptions) {
  await page.clock.setFixedTime(new Date('2026-08-25T03:00:00.000Z'));
  await page.addInitScript(
    ({ settingsKey, fixtureOptions }) => {
      window.localStorage.setItem(
        settingsKey,
        JSON.stringify({
          runMode: 'standard',
          language: fixtureOptions.language,
          theme: fixtureOptions.theme,
          reduceMotion: true,
        })
      );
      window.localStorage.setItem('new-cc-language-default-migrated-v1', '1');
    },
    {
      settingsKey: SETTINGS_STORAGE_KEY,
      fixtureOptions: options,
    }
  );
  await page.setViewportSize({ width: options.width, height: options.height });
}

async function openShell(page: Page) {
  await page.goto(
    '/?mockOriaCore=1&mockGit=ready&mockSession=1&mockHistory=1&sessionId=preview-session-001'
  );
  await expect(page.locator('[data-shell-header-title]')).toContainText('Preview session');
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(8);
}

async function capture(page: Page, name: string) {
  await page.mouse.move(4, 4);
  const resolvedName = name.endsWith('.png') ? name : `${name}.png`;
  await expect(page).toHaveScreenshot(resolvedName, { fullPage: false });
}

// The active session now exposes its summary through the Overview dialog.
// Match both the disclosure and the labelled panel before comparing pixels.
async function openOverview(page: Page) {
  const trigger = page.locator('[data-session-overview-trigger]');
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const overview = page.locator('[data-session-overview-surface]');
  await expect(overview).toHaveRole('dialog');
  await expect(overview).toHaveAccessibleName(/^(Overview|概览)$/u);
  await expect(
    overview.getByRole('button', { name: /Mock pull request awaiting review/ })
  ).toBeVisible();
  return overview;
}

const overviewShots: Array<{ name: string; language: 'en' | 'zh'; theme: 'light' | 'dark' }> = [
  { name: 'summary-overview-light-en-v4', language: 'en', theme: 'light' },
  { name: 'summary-overview-light-zh-v4', language: 'zh', theme: 'light' },
  { name: 'summary-overview-dark-en-v4', language: 'en', theme: 'dark' },
  { name: 'summary-overview-dark-zh-v4', language: 'zh', theme: 'dark' },
];

for (const shot of overviewShots) {
  test(`captures the session overview baseline ${shot.name}`, async ({ page }) => {
    await installSummaryFixture(page, { ...shot, width: 1024, height: 720 });
    await installSessionFixture(page);
    await openShell(page);
    const inspector = await openOverview(page);
    await expect(inspector).toBeVisible();
    await capture(page, shot.name);
  });
}

test('captures the expanded session overview background tasks', async ({ page }) => {
  await installSummaryFixture(page, { language: 'zh', theme: 'dark', width: 1024, height: 720 });
  await installSessionFixture(page);
  await openShell(page);
  const inspector = await openOverview(page);
  const processes = inspector.getByRole('button', { name: /^后台任务/u });
  await expect(processes).toHaveAttribute('aria-expanded', 'false');
  await processes.click();
  await expect(processes).toHaveAttribute('aria-expanded', 'true');
  const section = inspector
    .locator('section')
    .filter({ has: page.getByRole('button', { name: /^后台任务/u }) });
  await expect(section.getByRole('button', { name: '查看全部' })).toBeVisible();
  await expect(section.getByRole('button', { name: '终端', exact: true })).toBeVisible();
  await capture(page, 'summary-overview-expanded-dark-zh-v4');
});

const BROWSER_RUNTIME_STORAGE_KEY = 'new-cc-browser-runtime-mock-v1';

// Project sessions must agree with the root returned by the browser bridge's
// activateWorkspace and readWorkspaceChanges implementations.
async function installSessionFixture(
  page: Page,
  workspaceKind: 'projectless' | 'project' = 'projectless'
) {
  const projectSession = workspaceKind === 'project';
  await page.addInitScript(
    ({ storageKey, projectSession }) => {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({
          sessions: [
            {
              id: 'preview-session-001',
              title: 'Preview session',
              description: '',
              updated_at: '2026-08-24T03:00:00.000Z',
              mode: 'auto',
              project_id: projectSession ? 'preview-project-001' : null,
              workspace_root: projectSession ? '/browser-mock-workspace' : null,
              workspace_kind: projectSession ? 'project' : 'projectless',
              session_kind: 'root',
              parent_session_id: null,
              archived_at: null,
              pinned: 0,
            },
          ],
          ...(projectSession
            ? {
                projects: [
                  {
                    id: 'preview-project-001',
                    name: 'Preview project',
                    root_path: '/browser-mock-workspace',
                    created_at: '2026-08-24T03:00:00.000Z',
                    updated_at: '2026-08-24T03:00:00.000Z',
                  },
                ],
              }
            : {}),
        })
      );
    },
    { storageKey: BROWSER_RUNTIME_STORAGE_KEY, projectSession }
  );
}

// Workbench starts in a blank draft unless the fixture explicitly deep-links to
// its project session. The browser Git fixture normally reports an existing PR.
// Model the no-PR branch before first render so both the sidebar and Changes
// agree. Creation still goes through the browser runtime's mock createPr.
async function openCreatePrDialog(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      get: () => undefined,
      set: (api: Window['electronAPI']) => {
        if (!api?.gitPanel) throw new Error('Missing browser Git fixture');
        api.gitPanel.shipInfo = async () => ({ ghReady: true, pr: null });
        Object.defineProperty(window, 'electronAPI', {
          configurable: true,
          writable: true,
          value: api,
        });
      },
    });
  });
  await page.goto('/?mockOriaCore=1&mockGit=ready&sessionId=preview-session-001');
  await expect(page.locator('[data-shell-header-title]')).toContainText('Preview session');
  await page.locator('[data-shell-toggle-right-panel]').click();
  await page.getByRole('button', { name: '变更审查', exact: true }).click();
  await page.locator('[data-changes-ship-bar]').getByRole('button', { name: '创建 PR' }).click();
  const dialog = page.getByRole('dialog', { name: '创建 PR' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('captures the create-pr dialog form baseline', async ({ page }) => {
  await installSummaryFixture(page, {
    language: 'zh',
    theme: 'light',
    width: 1024,
    height: 720,
  });
  await installSessionFixture(page, 'project');
  const dialog = await openCreatePrDialog(page);
  await expect(dialog.locator('[data-create-pr-branch-row]')).toContainText('mock-branch');
  await expect(dialog.getByPlaceholder('描述（留空将自动生成）')).toBeVisible();
  await expect(dialog).toContainText('创建草稿 PR');
  await capture(page, 'create-pr-dialog-zh-v3');
});

test('captures the create-pr success baseline', async ({ page }) => {
  await installSummaryFixture(page, {
    language: 'zh',
    theme: 'light',
    width: 1024,
    height: 720,
  });
  await installSessionFixture(page, 'project');
  const dialog = await openCreatePrDialog(page);
  await dialog.getByRole('button', { name: '创建拉取请求' }).click();
  await expect(page.locator('[data-create-pr-success]')).toContainText(
    '已为 mock-branch 创建 拉取请求'
  );
  await capture(page, 'create-pr-success-zh-v3');
});
