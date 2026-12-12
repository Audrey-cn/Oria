import { selectDraftProfile } from './oria-core-first-run';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { getRendererWindow, launchInitializedApp } from './electron-launch';

const VIEWPORTS = [
  { width: 640, height: 480 },
  { width: 900, height: 700 },
  { width: 1440, height: 900 },
] as const;

// Pin the Electron content size so the CSS viewport matches the requested
// dimensions regardless of the macOS display scale (see the same pattern in
// tests/electron/codex-summary-panel-alignment.spec.ts).
async function setElectronViewport(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number
) {
  await app.evaluate(
    ({ BrowserWindow }, requested) => {
      const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
      if (!window) throw new Error('Renderer window is unavailable');
      window.setMinimumSize(0, 0);
      window.setContentSize(requested.width, requested.height, false);
      window.webContents.setZoomFactor(1);
    },
    { width, height }
  );
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
}

async function expectInsideViewport(page: Page, locator: Locator, label: string) {
  await expect(locator, `${label} should be visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} should have a bounding box`).not.toBeNull();
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.y, `${label} top edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y + box!.height, `${label} bottom edge`).toBeLessThanOrEqual(viewport.height + 1);
}

async function findSidebarScroller(sidebar: Locator) {
  const candidates = sidebar.locator('*');
  const index = await candidates.evaluateAll((elements) =>
    elements.findIndex((element) => {
      const htmlElement = element as HTMLElement;
      return (
        getComputedStyle(htmlElement).overflowY === 'auto' &&
        htmlElement.clientHeight > 0 &&
        htmlElement.scrollHeight > htmlElement.clientHeight &&
        htmlElement.querySelector('[data-sidebar-thread-row]') !== null
      );
    })
  );
  expect(index, 'sidebar should expose a real overflowing content scroller').toBeGreaterThanOrEqual(
    0
  );
  return candidates.nth(index);
}

async function expectOverflowingScroller(locator: Locator, label: string) {
  const metrics = await locator.evaluate((element) => {
    const htmlElement = element as HTMLElement;
    return {
      clientHeight: htmlElement.clientHeight,
      scrollHeight: htmlElement.scrollHeight,
      overflowY: getComputedStyle(htmlElement).overflowY,
    };
  });
  expect(metrics.clientHeight, `${label} client height`).toBeGreaterThan(0);
  expect(metrics.overflowY, `${label} overflow-y`).toBe('auto');
  expect(metrics.scrollHeight, `${label} scroll height`).toBeGreaterThan(metrics.clientHeight);
}

async function moveScrollPosition(locator: Locator, label: string) {
  const before = await locator.evaluate((element) => (element as HTMLElement).scrollTop);
  const target = await locator.evaluate((element) => {
    const htmlElement = element as HTMLElement;
    const maxScrollTop = htmlElement.scrollHeight - htmlElement.clientHeight;
    const next = htmlElement.scrollTop > 0 ? 0 : Math.min(160, maxScrollTop);
    htmlElement.scrollTop = next;
    return next;
  });
  await expect
    .poll(() => locator.evaluate((element) => (element as HTMLElement).scrollTop), {
      message: `${label} scrollTop should move`,
    })
    .toBe(target);
  expect(target, `${label} target should differ from the prior position`).not.toBe(before);
}

async function expectSidebarBoundarySettled(sidebarColumn: Locator, main: Locator) {
  // Let ResizeObserver/layout state react to the new viewport before accepting an old, matching
  // boundary as settled. Two animation frames cover style calculation plus the React update.
  await sidebarColumn.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
  // Measure the sidebar's grid column (the slot), not the aside: at or below the
  // narrow-collapse width the shell collapses the column to 0px while the aside
  // keeps its fixed pixel width and is clipped by the slot's overflow-hidden, so
  // the aside's box still reports the stale width after the layout settles.
  await expect
    .poll(
      async () => {
        const [sidebarBox, mainBox] = await Promise.all([
          sidebarColumn.boundingBox(),
          main.boundingBox(),
        ]);
        if (!sidebarBox || !mainBox) return Number.POSITIVE_INFINITY;
        return Math.abs(sidebarBox.x + sidebarBox.width - mainBox.x);
      },
      { message: 'responsive sidebar transition should settle on the main-column boundary' }
    )
    .toBeLessThanOrEqual(0.5);
}

async function waitForSurfaceTransition(locator: Locator) {
  await locator.evaluate(async (element) => {
    const afterTwoFrames = () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    await afterTwoFrames();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const animations = element.getAnimations();
      if (animations.length === 0) return;
      await Promise.allSettled(animations.map((animation) => animation.finished));
      await afterTwoFrames();
    }
  });
}

async function readOriaCoreLayoutChain(page: Page) {
  return page.evaluate(() => {
    const read = (selector: string) => {
      const node = document.querySelector<HTMLElement>(selector);
      if (!node) return null;
      const style = getComputedStyle(node);
      const bounds = node.getBoundingClientRect();
      return {
        selector,
        bounds: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          bottom: bounds.bottom,
        },
        display: style.display,
        height: style.height,
        minHeight: style.minHeight,
        overflow: style.overflow,
        flex: style.flex,
        gridTemplateRows: style.gridTemplateRows,
      };
    };
    return [
      read('[data-oria-core-chat-shell]'),
      read('[data-shell-sidebar-row] > main'),
      read('[data-shell-stack]'),
      read('[data-shell-right-surface-row]'),
      read('[data-shell-right-surface-row] > div:first-child'),
      read('[data-shell-right-surface-row] > div:first-child > div'),
      read('[data-message-scroll]'),
      read('[data-composer-shell]'),
    ];
  });
}

async function expectBoundedProductFrame(page: Page) {
  const shell = page.locator('[data-oria-core-chat-shell]');
  const sidebar = page.locator('[data-shell-sidebar]');
  const sidebarRow = page.locator('[data-shell-sidebar-row]');
  const sidebarSlot = page.locator('[data-shell-sidebar-slot]');
  const main = page.locator('[data-shell-sidebar-row] > main');
  const composer = page.locator('[data-composer-shell]');
  const textarea = page.locator('[data-composer-input]');
  const account = page.locator('.shell-dock-user-button');
  const title = page.locator('[data-shell-header-title]');
  const transcriptScroller = page.locator('[data-message-scroll]');

  await expectSidebarBoundarySettled(sidebarSlot, main);

  // The narrow shell auto-collapses the sidebar to a 0px grid column; while the
  // column settles immediately, the aside stays mounted only for the collapse
  // animation and then unmounts, so sidebar-specific checks run only when the
  // row reports the sidebar as genuinely expanded.
  const isSidebarExpanded = (await sidebarRow.getAttribute('data-shell-sidebar-open')) === 'true';

  await expectInsideViewport(page, shell, 'Hermes shell');
  if (isSidebarExpanded) {
    await expectInsideViewport(page, sidebar, 'sidebar');
    // The account menu lives in the sidebar footer, so it only exists while the
    // sidebar is expanded.
    await expectInsideViewport(page, account, 'Account button');
  }
  await expectInsideViewport(page, main, 'main workspace');
  await expectInsideViewport(page, composer, 'composer');
  await expectInsideViewport(page, textarea, 'composer textarea');
  await expectInsideViewport(page, title, 'header title');

  const [sidebarBox, mainBox] = await Promise.all([sidebarSlot.boundingBox(), main.boundingBox()]);
  expect(sidebarBox).not.toBeNull();
  expect(mainBox).not.toBeNull();
  expect(
    Math.abs(sidebarBox!.x + sidebarBox!.width - mainBox!.x),
    'settled sidebar and main boundary'
  ).toBeLessThanOrEqual(0.5);
  const sidebarScroller = isSidebarExpanded ? await findSidebarScroller(sidebar) : null;
  if (sidebarScroller) await expectOverflowingScroller(sidebarScroller, 'sidebar content');
  await expectOverflowingScroller(transcriptScroller, 'message transcript');

  const documentMetrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollHeight: document.documentElement.scrollHeight,
    clientHeight: document.documentElement.clientHeight,
  }));
  expect(documentMetrics.scrollWidth, 'document must not overflow horizontally').toBe(
    documentMetrics.clientWidth
  );
  expect(documentMetrics.scrollHeight, 'document must not overflow vertically').toBe(
    documentMetrics.clientHeight
  );

  const geometry = await page.evaluate(() => {
    const rect = (selector: string) => {
      const box = document.querySelector<HTMLElement>(selector)?.getBoundingClientRect();
      return box
        ? { x: box.x, y: box.y, width: box.width, height: box.height, bottom: box.bottom }
        : null;
    };
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      shell: rect('[data-oria-core-chat-shell]'),
      sidebar: rect('[data-shell-sidebar]'),
      main: rect('[data-shell-sidebar-row] > main'),
      composer: rect('[data-composer-shell]'),
      textarea: rect('[data-composer-input]'),
      account: rect('.shell-dock-user-button'),
      title: rect('[data-shell-header-title]'),
      document: {
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        clientHeight: document.documentElement.clientHeight,
        scrollHeight: document.documentElement.scrollHeight,
      },
    };
  });
  const [sidebarScroll, transcriptScroll] = await Promise.all([
    sidebarScroller
      ? sidebarScroller.evaluate((element) => ({
          clientHeight: (element as HTMLElement).clientHeight,
          scrollHeight: (element as HTMLElement).scrollHeight,
        }))
      : Promise.resolve(null),
    transcriptScroller.evaluate((element) => ({
      clientHeight: (element as HTMLElement).clientHeight,
      scrollHeight: (element as HTMLElement).scrollHeight,
    })),
  ]);

  return {
    account,
    composer,
    sidebarScroller,
    transcriptScroller,
    geometry: { ...geometry, sidebarScroll, transcriptScroll },
  };
}

// New windows open on a fresh draft. Select the fixture explicitly before
// racing subsequent hydration, archive, and rollback requests.
async function openSeededThread(page: Page, title: string) {
  const row = page
    .locator('[data-sidebar-thread-row]')
    .filter({ has: page.getByText(title, { exact: true }) });
  await row.locator('button').first().click();
  await expect(page.locator('[data-shell-header-title]')).toContainText(title);
}

async function persistFixtureSessions(page: Page, cwd: string, titles: string[]) {
  await page.evaluate(
    async ({ fixtureCwd, fixtureTitles }) => {
      const project = await window.electronAPI.oriaCore.upsertProjectPath({
        path: fixtureCwd,
        profile: null,
      });
      for (const title of fixtureTitles) {
        const created = await window.electronAPI.oriaCore.createSession({
          workspaceKind: 'project',
          projectId: project.id,
          cwd: fixtureCwd,
          title,
        });
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: created.sessionId,
          text: 'persist fixture',
        });
        await window.electronAPI.oriaCore.closeSession(created.sessionId);
      }
    },
    { fixtureCwd: cwd, fixtureTitles: titles }
  );
}

async function installWorkspacePickerCounter(
  app: ElectronApplication,
  selectedPath: string | null = null
) {
  await app.evaluate(({ ipcMain }, fixturePath) => {
    ipcMain.removeHandler('filesystem:selectWorkspace');
    (globalThis as typeof globalThis & { workspacePickerCalls?: number }).workspacePickerCalls = 0;
    ipcMain.handle('filesystem:selectWorkspace', () => {
      const target = globalThis as typeof globalThis & { workspacePickerCalls?: number };
      target.workspacePickerCalls = (target.workspacePickerCalls ?? 0) + 1;
      return fixturePath;
    });
  }, selectedPath);
}

async function workspacePickerCallCount(app: ElectronApplication) {
  return app.evaluate(
    () =>
      (globalThis as typeof globalThis & { workspacePickerCalls?: number }).workspacePickerCalls ??
      0
  );
}

async function readJsonLines(filePath: string) {
  try {
    return (await readFile(filePath, 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function startDesktopPreviewServer() {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><html><head><title>Hermes native preview</title></head>' +
        '<body><main>BrowserView native fixture text: alpha beta gamma delta.</main></body></html>'
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Preview server has no TCP address');
  return {
    url: `http://127.0.0.1:${address.port}/fixture.html`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function sendDesktopFixtureCue(page: Page, text: string) {
  const composer = page.locator('[data-composer-input]');
  await composer.fill(text);
  await composer.press('Enter');
}

async function sidebarThreadIds(page: Page): Promise<string[]> {
  return page.locator('[data-sidebar-thread-row]').evaluateAll((rows) =>
    rows
      .map((row) => row.getAttribute('data-sidebar-session-id'))
      .filter((value): value is string => Boolean(value))
      .sort()
  );
}

async function authoritativeSidebarSessionIds(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const sessions = await window.electronAPI.oriaCore.listSessions({ archived: 'exclude' });
    return sessions.map((session) => session.sessionId).sort();
  });
}

async function authoritativeDurableSessionIds(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const sessions = await window.electronAPI.oriaCore.listSessions({ archived: 'exclude' });
    return sessions
      .map((session) => `${session.profile ?? 'launch'}:${session.storedSessionId}`)
      .sort();
  });
}

async function hasExactOriaCoreProjectBinding(
  page: Page,
  projectPath: string,
  profile: string | null
): Promise<boolean> {
  return page.evaluate(
    async ({ expectedPath, expectedProfile }) => {
      const projects = await window.electronAPI.oriaCore.listProjects(expectedProfile);
      return projects.some(
        (project) => project.path === expectedPath && (project.profile ?? null) === expectedProfile
      );
    },
    { expectedPath: projectPath, expectedProfile: profile }
  );
}

interface DeferredLifecycleFixture {
  fixtureRoot: string;
  statePath: string;
  userDataDir: string;
  anchorProjectName: string;
  selectedProjectName: string;
  selectedProjectPath: string;
  env: NodeJS.ProcessEnv;
}

async function createDeferredLifecycleFixture(
  outputPath: (relativePath: string) => string,
  slug: string
): Promise<DeferredLifecycleFixture> {
  const fixtureRoot = outputPath(`deferred-lifecycle-${slug}`);
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  const anchorProjectName = 'Deferred lifecycle anchor project';
  const anchorProjectPath = path.join(fixtureRoot, 'anchor-project');
  const selectedProjectName = 'deferred-selected-project';
  const selectedProjectPath = path.join(fixtureRoot, selectedProjectName);
  await Promise.all([
    mkdir(userDataDir, { recursive: true }),
    mkdir(anchorProjectPath, { recursive: true }),
    mkdir(selectedProjectPath, { recursive: true }),
  ]);
  await writeFile(
    statePath,
    `${JSON.stringify({
      nextSession: 20,
      projects: [
        {
          id: 'fixture-deferred-anchor-project',
          path: anchorProjectPath,
          label: anchorProjectName,
          profile: null,
          is_auto: false,
          visible: true,
        },
      ],
      sessions: [
        {
          session_id: 'fixture-deferred-existing-recent',
          title: 'Deferred lifecycle recent anchor',
          cwd: null,
          workspace_kind: 'projectless',
          project_id: null,
          profile: null,
          updated_at: '2026-08-22T01:00:00.000Z',
          archived: false,
          pinned: false,
          messages: [{ role: 'assistant', content: 'Recent anchor remains durable.' }],
        },
        {
          session_id: 'fixture-deferred-existing-project',
          title: 'Deferred lifecycle project anchor',
          cwd: anchorProjectPath,
          workspace_kind: 'project',
          project_id: 'fixture-deferred-anchor-project',
          profile: null,
          updated_at: '2026-08-22T00:00:00.000Z',
          archived: false,
          pinned: false,
          messages: [{ role: 'assistant', content: 'Project anchor remains durable.' }],
        },
      ],
    })}\n`,
    'utf8'
  );
  return {
    fixtureRoot,
    statePath,
    userDataDir,
    anchorProjectName,
    selectedProjectName,
    selectedProjectPath,
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
  };
}

async function showDeferredLifecycleSidebar(page: Page): Promise<Locator> {
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  const sidebarRow = page.locator('[data-shell-sidebar-row]');
  if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
    await page.locator('[data-shell-toggle-sidebar]').click();
  }
  await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
  return page.locator('[data-shell-sidebar]');
}

function deferredLifecycleProjectRow(page: Page, projectName: string): Locator {
  return page.locator('[data-sidebar-project-row]').filter({
    has: page.getByText(projectName, { exact: true }),
  });
}

function sidebarSessionRow(page: Page, sessionId: string): Locator {
  return page.locator(
    `[data-sidebar-thread-row][data-sidebar-session-id="${sessionId.replaceAll('"', '\\"')}"]`
  );
}

/** The archived-session id lives on an inner content div; the row itself (with
    the title) is the surrounding [data-settings-row]. */
function archivedSessionRow(scope: Locator, title: string): Locator {
  // `has` needs a page-rooted inner locator: an inner locator chained from
  // `scope` is re-anchored at `scope` for every candidate row and never
  // descends into the row, matching zero rows.
  return scope
    .locator('[data-settings-row]')
    .filter({ has: scope.page().locator('[data-archived-session-id]') })
    .filter({ hasText: title });
}

async function startGlobalDeferredDraft(page: Page): Promise<void> {
  const sidebar = await showDeferredLifecycleSidebar(page);
  await sidebar
    .getByRole('button', { name: /^(New chat|\u65b0\u5bf9\u8bdd)$/u })
    .first()
    .click();
}

async function startRecentDeferredDraft(page: Page): Promise<void> {
  const sidebar = await showDeferredLifecycleSidebar(page);
  const recentHeader = sidebar.locator('[data-sidebar-section="chats"]');
  await recentHeader.hover();
  await recentHeader.getByRole('button', { name: /^(New chat|\u65b0\u5bf9\u8bdd)$/u }).click();
}

async function clickProjectNewConversationAction(project: Locator): Promise<void> {
  await expect(project).toHaveCount(1);
  await project.hover();
  await project.getByRole('button').first().focus();
  const action = project.getByRole('button', {
    name: /^(New chat in this project|\u5728\u6b64\u9879\u76ee\u4e2d\u65b0\u5efa\u5bf9\u8bdd)$/u,
  });
  const actionContainer = action.locator('..');
  await expect(actionContainer).toHaveCSS('opacity', '1');
  await expect(actionContainer).toHaveCSS('pointer-events', 'auto');
  await action.click();
}

async function startProjectDeferredDraft(page: Page, projectName: string): Promise<void> {
  const project = deferredLifecycleProjectRow(page, projectName);
  await clickProjectNewConversationAction(project);
}

async function expectActiveDeferredDraft(page: Page): Promise<void> {
  await expect(page.locator('[data-composer-input]')).toBeVisible();
  await expect(page.locator('[data-composer-input]')).toBeEnabled();
  await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
    'data-oria-core-active-session-id',
    ''
  );
}

async function expectOneAcceptedSession(
  page: Page,
  beforeAuthoritativeIds: readonly string[]
): Promise<string> {
  await expect
    .poll(async () => {
      const current = await authoritativeSidebarSessionIds(page);
      return current.filter((sessionId) => !beforeAuthoritativeIds.includes(sessionId));
    })
    .toHaveLength(1);
  const acceptedIds = (await authoritativeSidebarSessionIds(page)).filter(
    (sessionId) => !beforeAuthoritativeIds.includes(sessionId)
  );
  return acceptedIds[0]!;
}

const deferredDraftEntryCases = [
  {
    name: 'global New',
    enter: (page: Page, _fixture: DeferredLifecycleFixture) => startGlobalDeferredDraft(page),
  },
  {
    name: 'Recent New',
    enter: (page: Page, _fixture: DeferredLifecycleFixture) => startRecentDeferredDraft(page),
  },
  {
    name: 'project New',
    enter: (page: Page, fixture: DeferredLifecycleFixture) =>
      startProjectDeferredDraft(page, fixture.anchorProjectName),
  },
] as const;

for (const entry of deferredDraftEntryCases) {
  // Playwright's trace transform requires object destructuring for the fixture argument.
  // eslint-disable-next-line no-empty-pattern
  test(`deferred new conversation abandons an unsent ${entry.name} draft without a ghost row`, async ({}, testInfo) => {
    const fixture = await createDeferredLifecycleFixture(
      (relativePath) => testInfo.outputPath(relativePath),
      entry.name.replaceAll(' ', '-').toLowerCase()
    );
    const launched = await launchInitializedApp({
      env: fixture.env,
      userDataDir: fixture.userDataDir,
    });
    try {
      const page = launched.page;
      await showDeferredLifecycleSidebar(page);
      const beforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);
      const beforeVisibleIds = await sidebarThreadIds(page);
      expect(beforeVisibleIds).toEqual(beforeAuthoritativeIds);

      await entry.enter(page, fixture);
      await expectActiveDeferredDraft(page);
      expect(await authoritativeSidebarSessionIds(page)).toEqual(beforeAuthoritativeIds);
      expect(await sidebarThreadIds(page)).toEqual(beforeVisibleIds);

      await sidebarSessionRow(page, 'fixture-deferred-existing-recent')
        .getByRole('button')
        .first()
        .click();
      await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
        'data-oria-core-active-session-id',
        'fixture-deferred-existing-recent'
      );
      await expect.poll(() => authoritativeSidebarSessionIds(page)).toEqual(beforeAuthoritativeIds);
      await expect.poll(() => sidebarThreadIds(page)).toEqual(beforeVisibleIds);
      await expect(sidebarSessionRow(page, 'fixture-deferred-existing-recent')).toHaveCount(1);
    } finally {
      await launched.cleanup();
      await rm(fixture.fixtureRoot, { recursive: true, force: true });
    }
  });
}

// Playwright's trace transform requires object destructuring for the fixture argument.
// eslint-disable-next-line no-empty-pattern
test('recent workspace keeps one logical project while deferred new conversation commits only accepted drafts across relaunch', async ({}, testInfo) => {
  const fixture = await createDeferredLifecycleFixture(
    (relativePath) => testInfo.outputPath(relativePath),
    'commit-and-relaunch'
  );
  let launched = await launchInitializedApp({ env: fixture.env, userDataDir: fixture.userDataDir });
  await mkdir(path.join(fixture.userDataDir, 'oria-core', 'profiles', 'work'), { recursive: true });
  try {
    let page = launched.page;
    await showDeferredLifecycleSidebar(page);
    await installWorkspacePickerCounter(launched.app, fixture.selectedProjectPath);

    const beforeFolderAuthoritativeIds = await authoritativeSidebarSessionIds(page);
    const beforeFolderVisibleIds = await sidebarThreadIds(page);
    expect(beforeFolderVisibleIds).toEqual(beforeFolderAuthoritativeIds);

    await startGlobalDeferredDraft(page);
    await expectActiveDeferredDraft(page);
    await page.locator('[data-oria-core-workspace-trigger]').click();
    await page.locator('[data-oria-core-add-project]').click();
    await expect.poll(() => workspacePickerCallCount(launched.app)).toBe(1);
    // Picking a workspace only scopes the draft. Abandoning it must leave
    // neither a durable project nor an empty conversation behind.
    await expect(page.locator('[data-oria-core-workspace-trigger]')).toContainText(
      fixture.selectedProjectName
    );
    const firstWorkspaceChoice = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('oria:recent-workspaces:v1') ?? 'null')
    );
    expect(firstWorkspaceChoice?.entries).toEqual([
      expect.objectContaining({
        rootPath: fixture.selectedProjectPath,
        profile: null,
        logicalProjectId: null,
      }),
    ]);
    expect(await hasExactOriaCoreProjectBinding(page, fixture.selectedProjectPath, null)).toBe(
      false
    );
    await expect(deferredLifecycleProjectRow(page, fixture.selectedProjectName)).toHaveCount(0);
    expect(await authoritativeSidebarSessionIds(page)).toEqual(beforeFolderAuthoritativeIds);
    expect(await sidebarThreadIds(page)).toEqual(beforeFolderVisibleIds);

    await startGlobalDeferredDraft(page);
    const projectlessPrompt = 'Deferred projectless';
    const projectlessBeforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);
    const projectlessBeforeVisibleIds = await sidebarThreadIds(page);
    await page.locator('[data-composer-input]').fill(projectlessPrompt);
    expect(await authoritativeSidebarSessionIds(page)).toEqual(projectlessBeforeAuthoritativeIds);
    expect(await sidebarThreadIds(page)).toEqual(projectlessBeforeVisibleIds);
    await page.locator('[data-composer-input]').press('Enter');
    const projectlessSessionId = await expectOneAcceptedSession(
      page,
      projectlessBeforeAuthoritativeIds
    );
    await expect
      .poll(() => sidebarThreadIds(page))
      .toEqual([...projectlessBeforeVisibleIds, projectlessSessionId].sort());
    const recentScope = page.locator('[data-sidebar-section="chats"]').locator('..');
    await expect(
      recentScope.locator(`[data-sidebar-session-id="${projectlessSessionId}"]`)
    ).toHaveCount(1);
    await expect(
      page
        .locator('[data-sidebar-project-row]')
        .locator('..')
        .locator(`[data-sidebar-session-id="${projectlessSessionId}"]`)
    ).toHaveCount(0);

    await startGlobalDeferredDraft(page);
    await selectDraftProfile(page, 'work');
    await page.locator('[data-oria-core-workspace-trigger]').click();
    await page.locator('[data-oria-core-add-project]').click();
    await expect.poll(() => workspacePickerCallCount(launched.app)).toBe(2);
    await expect(page.locator('[data-oria-core-workspace-trigger]')).toContainText(
      fixture.selectedProjectName
    );
    expect(await hasExactOriaCoreProjectBinding(page, fixture.selectedProjectPath, 'work')).toBe(
      false
    );
    await expect(page.locator('[data-composer-context-chip]')).toContainText('work');
    const projectPrompt = 'Deferred project';
    const projectBeforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);
    const projectBeforeVisibleIds = await sidebarThreadIds(page);
    await page.locator('[data-composer-input]').fill(projectPrompt);
    expect(await authoritativeSidebarSessionIds(page)).toEqual(projectBeforeAuthoritativeIds);
    expect(await sidebarThreadIds(page)).toEqual(projectBeforeVisibleIds);
    await page.locator('[data-composer-input]').press('Enter');
    const projectSessionId = await expectOneAcceptedSession(page, projectBeforeAuthoritativeIds);
    await expect
      .poll(() => sidebarThreadIds(page))
      .toEqual([...projectBeforeVisibleIds, projectSessionId].sort());
    await expect
      .poll(() => hasExactOriaCoreProjectBinding(page, fixture.selectedProjectPath, 'work'))
      .toBe(true);
    await expect(deferredLifecycleProjectRow(page, fixture.selectedProjectName)).toHaveCount(1);
    const selectedProjectScope = deferredLifecycleProjectRow(
      page,
      fixture.selectedProjectName
    ).locator('..');
    await expect(
      selectedProjectScope.locator(`[data-sidebar-session-id="${projectSessionId}"]`)
    ).toHaveCount(1);
    await expect(
      recentScope.locator(`[data-sidebar-session-id="${projectSessionId}"]`)
    ).toHaveCount(0);

    // Bind the same directory under the default profile as well. Both
    // bindings must survive, with just one logical project in the sidebar.
    await startGlobalDeferredDraft(page);
    await page.locator('[data-oria-core-workspace-trigger]').click();
    await page.locator('[data-oria-core-add-project]').click();
    await expect.poll(() => workspacePickerCallCount(launched.app)).toBe(3);
    await expect(page.locator('[data-oria-core-workspace-trigger]')).toContainText(
      fixture.selectedProjectName
    );
    const beforeDefaultProject = await authoritativeSidebarSessionIds(page);
    await sendDesktopFixtureCue(page, 'Default project');
    const defaultId = await expectOneAcceptedSession(page, beforeDefaultProject);
    await expect(sidebarSessionRow(page, defaultId)).toBeVisible();
    expect(await hasExactOriaCoreProjectBinding(page, fixture.selectedProjectPath, null)).toBe(
      true
    );
    await expect(deferredLifecycleProjectRow(page, fixture.selectedProjectName)).toHaveCount(1);

    const committedDurableIds = await authoritativeDurableSessionIds(page);
    await startGlobalDeferredDraft(page);
    const abandonedPrompt = `Abandoned deferred draft ${testInfo.testId}`;
    await page.locator('[data-composer-input]').fill(abandonedPrompt);
    await expect.poll(() => authoritativeDurableSessionIds(page)).toEqual(committedDurableIds);
    const visibleDefaultIds = async () =>
      page.evaluate(async () =>
        (await window.electronAPI.oriaCore.listSessions({ archived: 'exclude' }))
          .filter((row) => !row.profile)
          .map((row) => row.sessionId)
          .sort()
      );
    await expect.poll(() => sidebarThreadIds(page)).toEqual(await visibleDefaultIds());
    await launched.cleanup();
    launched = await launchInitializedApp({ env: fixture.env, userDataDir: fixture.userDataDir });
    page = launched.page;
    await showDeferredLifecycleSidebar(page);
    await expect.poll(() => authoritativeDurableSessionIds(page)).toEqual(committedDurableIds);
    await expect.poll(() => sidebarThreadIds(page)).toEqual(await visibleDefaultIds());
    await expect(
      page
        .locator('[data-sidebar-section="chats"]')
        .locator('..')
        .getByText(projectlessPrompt, { exact: true })
    ).toBeVisible();
    await expect(deferredLifecycleProjectRow(page, fixture.selectedProjectName)).toHaveCount(1);
    const namedSessionIds = await page.evaluate(
      async (title) =>
        (await window.electronAPI.oriaCore.listSessions({ profile: 'work' }))
          .filter((row) => row.title === title)
          .map((row) => row.sessionId),
      projectPrompt
    );
    expect(namedSessionIds).toHaveLength(1);
    await expect(sidebarSessionRow(page, namedSessionIds[0]!)).toHaveCount(0);
    const link = new URL(page.url());
    link.searchParams.set('sessionId', namedSessionIds[0]!);
    await page.goto(link.href);
    await showDeferredLifecycleSidebar(page);
    await expect(sidebarSessionRow(page, namedSessionIds[0]!)).toContainText(projectPrompt);
    await expect(sidebarSessionRow(page, namedSessionIds[0]!)).toHaveAttribute(
      'data-sidebar-thread-active',
      'true'
    );
    await expect(page.getByText(abandonedPrompt, { exact: true })).toHaveCount(0);
    await expect(deferredLifecycleProjectRow(page, fixture.selectedProjectName)).toHaveCount(1);
    const relaunchedStoredWorkspace = await page.evaluate(() =>
      localStorage.getItem('oria:recent-workspaces:v1')
    );
    expect(JSON.parse(relaunchedStoredWorkspace ?? 'null')?.entries).toEqual([
      expect.objectContaining({ rootPath: fixture.selectedProjectPath, profile: null }),
    ]);
    expect(launched.rendererErrors).toEqual([]);
  } finally {
    await launched.cleanup();
    await rm(fixture.fixtureRoot, { recursive: true, force: true });
  }
});

// eslint-disable-next-line no-empty-pattern
test('creates ordinary conversations without selecting a working directory', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    await installWorkspacePickerCounter(launched.app);

    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .filter({ hasText: /New chat|新对话/u })
      .click();
    expect(await workspacePickerCallCount(launched.app)).toBe(0);
    await expect(page.locator('[data-oria-core-active-session-id]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );
    await expect(page.locator('[data-oria-shell-error]')).toHaveCount(0);

    await sendDesktopFixtureCue(page, 'Persist ordinary conversation');
    await expect(page.locator('[data-oria-core-active-session-id]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      /.+/
    );

    await page.evaluate(async () => {
      const sessionId = document
        .querySelector('[data-oria-core-chat-shell]')
        ?.getAttribute('data-oria-core-active-session-id');
      if (sessionId) await window.electronAPI.oriaCore.setSessionArchived(sessionId, true);
    });
    await page.reload();
    await expect(
      page
        .locator('[data-shell-sidebar-header]')
        .getByRole('button', { name: /^(New chat|新对话)$/u })
    ).toBeVisible();
    await installWorkspacePickerCounter(launched.app);
    await page
      .locator('[data-shell-sidebar-header]')
      .getByRole('button', { name: /^(New chat|新对话)$/u })
      .click();
    expect(await workspacePickerCallCount(launched.app)).toBe(0);
    await expect(page.locator('[data-oria-core-active-session-id]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );
    await expect(page.locator('[data-oria-shell-error]')).toHaveCount(0);
    await sendDesktopFixtureCue(page, 'Persist another ordinary conversation');
    await expect(page.locator('[data-oria-core-active-session-id]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      /.+/
    );
    await expect(page.locator('[data-oria-shell-error]')).toHaveCount(0);
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('defers project create failure until the first valid prompt', async ({}) => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'create-error',
    },
  });
  try {
    const page = launched.page;
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Native fixture']);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    const beforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);

    const sidebar = page.locator('[data-shell-sidebar]');
    const projectRow = sidebar.locator('[data-sidebar-project-row]').first();
    await clickProjectNewConversationAction(projectRow);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );

    const rejectedPrompt = 'fixture create must fail on first send';
    const composer = page.locator('[data-composer-input]');
    await composer.fill(rejectedPrompt);
    expect(await authoritativeSidebarSessionIds(page)).toEqual(beforeAuthoritativeIds);
    await composer.press('Enter');

    const createError = page.locator('[data-oria-shell-error]');
    await expect(createError).toContainText(/操作失败|Operation failed/);
    await expect(createError.getByRole('button', { name: /^(重试|Retry)$/ })).toBeVisible();
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );
    await expect(composer).toHaveValue(rejectedPrompt);
    await expect.poll(() => authoritativeSidebarSessionIds(page)).toEqual(beforeAuthoritativeIds);
    await expect(
      sidebar.locator('[data-sidebar-thread-row]').filter({
        has: page.getByText(rejectedPrompt, { exact: true }),
      })
    ).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('retains project and projectless workspace authority across an Electron relaunch', async ({}, testInfo) => {
  const fixtureStatePath = testInfo.outputPath('workspace-kind-relaunch-state.json');
  const userDataDir = testInfo.outputPath('workspace-kind-relaunch-user-data');
  const workspace = path.resolve(__dirname, '../..');
  const env = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
  };
  let first = await launchInitializedApp({ env, userDataDir });
  let second: Awaited<ReturnType<typeof launchInitializedApp>> | null = null;
  try {
    await first.page.evaluate(async (cwd) => {
      const exactProject = await window.electronAPI.oriaCore.upsertProjectPath({
        path: cwd,
        profile: null,
      });
      const project = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'project',
        projectId: exactProject.id,
        cwd,
        title: 'Relaunch project conversation',
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: project.sessionId,
        text: 'persist project conversation',
      });
      await window.electronAPI.oriaCore.closeSession(project.sessionId);
      const projectless = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'projectless',
        title: 'Relaunch ordinary conversation',
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: projectless.sessionId,
        text: 'persist ordinary conversation',
      });
      await window.electronAPI.oriaCore.closeSession(projectless.sessionId);
    }, workspace);
    await first.cleanup();

    second = await launchInitializedApp({ env, userDataDir });
    const page = second.page;
    const projectRow = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Relaunch project conversation', { exact: true }),
    });
    const projectlessRow = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Relaunch ordinary conversation', { exact: true }),
    });
    await expect(projectRow).toHaveAttribute('data-sidebar-thread-depth', '1');
    await expect(projectlessRow).toHaveAttribute('data-sidebar-thread-depth', '0');

    const listed = await page.evaluate(() => window.electronAPI.oriaCore.listSessions());
    expect(
      listed.find((session) => session.title === 'Relaunch project conversation')
    ).toMatchObject({ workspaceKind: 'project', cwd: workspace });
    expect(
      listed.find((session) => session.title === 'Relaunch ordinary conversation')
    ).toMatchObject({ workspaceKind: 'projectless', cwd: null });

    await projectRow.locator('button').first().click();
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Relaunch project conversation'
    );
    const toggle = page.locator('[data-shell-toggle-right-panel]');
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    const desktopWorkspace = page.locator('[data-oria-core-desktop-workspace]');
    await expect(desktopWorkspace).toBeVisible();
    // 0-tab 开面板 → 空态页（方案 B 契约）；project 会话无「无项目工作区」提示。
    await expect(desktopWorkspace.locator('[data-oria-core-new-tab-page]')).toBeVisible();
    await expect(desktopWorkspace).not.toContainText(/no project workspace/i);

    await projectlessRow.locator('button').first().click();
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Relaunch ordinary conversation'
    );
    // The side panel is scoped to the active conversation.
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    await expect(desktopWorkspace.locator('[data-oria-core-new-tab-page]')).toBeVisible();
    await expect(desktopWorkspace.locator('[data-oria-core-workspace-unavailable]')).toHaveCount(0);
    const composer = page.locator('[data-composer-input]');
    await composer.fill('ordinary conversation remains usable');
    await composer.press('Enter');
    await expect(page.locator('[data-message-role="user"]').last()).toContainText(
      'ordinary conversation remains usable'
    );
  } finally {
    if (second) await second.cleanup();
    else await first.cleanup();
    await rm(userDataDir, { recursive: true, force: true });
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('connects the Hermes desktop surface through real Electron UI', async ({}, testInfo) => {
  const markerPath = testInfo.outputPath('desktop-read-lifecycle.jsonl');
  const closeCountPath = testInfo.outputPath('cold-renderer-close-count.txt');
  const workspace = testInfo.outputPath('desktop-workspace');
  await mkdir(workspace, { recursive: true });
  const textFixturePath = path.join(workspace, 'fixture-preview.md');
  const agentPreviewFixturePath = path.join(workspace, 'fixture-agent-preview.md');
  const binaryFixturePath = path.join(workspace, 'fixture-preview.bin');
  const outsideFixturePath = path.resolve(workspace, '../outside.md');
  const textFixture = '<script>window.__must_not_run = true</script>\n# escaped preview source\n';
  const agentPreviewFixture =
    '<script>window.__agent_preview_must_not_run = true</script>\n# Agent-opened preview source\n';
  await writeFile(textFixturePath, textFixture, 'utf8');
  await writeFile(agentPreviewFixturePath, agentPreviewFixture, 'utf8');
  await writeFile(binaryFixturePath, Buffer.from([0, 1, 2, 3, 4]));
  await writeFile(outsideFixturePath, '# outside workspace\n', 'utf8');
  const previewServer = await startDesktopPreviewServer();
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_ORIA_CORE_FIXTURE_MARKER_PATH: markerPath,
      FAKE_ORIA_CORE_CLOSE_COUNT_FILE: closeCountPath,
    },
  });
  try {
    const page = launched.page;
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const sessionIds = await page.evaluate(
      async ({ fixtureCwd }) => {
        const project = await window.electronAPI.oriaCore.upsertProjectPath({
          path: fixtureCwd,
          profile: null,
        });
        const create = async (title: string) => {
          const created = await window.electronAPI.oriaCore.createSession({
            workspaceKind: 'project',
            projectId: project.id,
            cwd: fixtureCwd,
            title,
          });
          await window.electronAPI.oriaCore.submitPrompt({
            sessionId: created.sessionId,
            text: 'persist fixture',
          });
          return created.sessionId;
        };
        return {
          active: await create('Desktop surface fixture'),
          background: await create('Desktop surface background fixture'),
        };
      },
      { fixtureCwd: workspace }
    );
    await page.reload();
    const activeRow = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Desktop surface fixture', { exact: true }),
    });
    await activeRow.locator('button').first().click();
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Desktop surface fixture'
    );

    const workspaceToggle = page.locator('[data-shell-toggle-right-panel]');
    await expect(workspaceToggle).toBeVisible();
    await workspaceToggle.click();
    const desktopWorkspace = page.locator('[data-oria-core-desktop-workspace]');
    await expect(desktopWorkspace).toBeVisible();
    // 0-tab 空态页（方案 B）→ 终端入口 = 快捷项（新标签页动作），旧「view 切换条」
    // 已被 tab 条取代；terminal 属 legacy view kind，tab 仍保留 workspace-view 属性。
    await desktopWorkspace.locator('[data-oria-core-new-tab-action="terminal"]').click();
    // 勘误（2026-08-25）：mac 展开态 stripPlacement='header' → tab 条在头行工具行带
    // （aside 内不再渲染 tablist），故不可用 desktopWorkspace 作用域；全局定位
    // （panel placement 下同元素仍在面板内，二者同一 tablist 仅一处渲染）。
    await expect(page.locator('[data-oria-core-workspace-view="terminal"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(desktopWorkspace.locator('[data-oria-core-new-terminal]')).toBeVisible();
    await desktopWorkspace.locator('[data-oria-core-new-terminal]').click();
    const runTerminalCommand = async (suffix: string) => {
      const terminal = desktopWorkspace.locator(
        '[data-terminal-view]:not([data-terminal-loading])'
      );
      const input = terminal.locator('.xterm-helper-textarea');
      await input.focus();
      const command =
        process.platform === 'win32'
          ? `Write-Output ('surface-' + '${suffix}')`
          : `printf 'surface-%s\\n' '${suffix}'`;
      await input.pressSequentially(command);
      await input.press('Enter');
      // Require the shell output, not an echo of the typed command.
      await expect(terminal.locator('.xterm-rows')).toContainText(`surface-${suffix}`);
    };
    await runTerminalCommand('desktop-terminal');

    await sendDesktopFixtureCue(page, '[desktop-surface] terminal-read');
    await expect
      .poll(async () => {
        const marker = await readJsonLines(markerPath);
        return marker.filter(
          (entry) =>
            entry.phase === 'response' &&
            entry.kind === 'terminal' &&
            entry.requestId === 'terminal-active'
        ).length;
      })
      .toBe(1);

    await sendDesktopFixtureCue(page, `[desktop-surface] preview-url ${previewServer.url}`);
    const urlPreview = desktopWorkspace.locator('[data-oria-core-browser-view]');
    await expect(urlPreview).toHaveAttribute('data-oria-core-browser-view', previewServer.url);
    const browserTab = page.locator('[data-oria-core-workspace-tab][aria-selected="true"]');
    await expect(browserTab).toHaveAttribute(
      'data-oria-core-workspace-tab',
      `url:${previewServer.url}`
    );
    const tabId = await browserTab.getAttribute('data-oria-core-workspace-tab');
    const scopeId = `oria-core-preview:${sessionIds.active}:${tabId}`;
    await expect
      .poll(() =>
        page.evaluate((scopeId) => window.electronAPI.browserView?.getUrl({ scopeId }), scopeId)
      )
      .toEqual({ ok: true, url: previewServer.url });
    await expect
      .poll(() =>
        page.evaluate(
          (scopeId) => window.electronAPI.browserView?.read({ scopeId, start: 8, count: 24 }),
          scopeId
        )
      )
      .toMatchObject({
        ok: true,
        value: {
          kind: 'url',
          requested_url: previewServer.url,
          current_url: previewServer.url,
          title: 'Hermes native preview',
        },
      });
    const browserEvidence = await page.evaluate(
      async ({ scopeId, expectedUrl }) => {
        const [url, read] = await Promise.all([
          window.electronAPI.browserView?.getUrl({ scopeId }),
          window.electronAPI.browserView?.read({ scopeId, start: 8, count: 24 }),
        ]);
        const host = document.querySelector<HTMLElement>('[data-oria-core-browser-view]');
        const bounds = host?.getBoundingClientRect();
        return {
          expectedUrl,
          url,
          read,
          domHost: bounds
            ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
            : null,
        };
      },
      { scopeId, expectedUrl: previewServer.url }
    );
    expect(browserEvidence.url).toEqual({ ok: true, url: previewServer.url });
    expect(browserEvidence.read).toMatchObject({
      ok: true,
      value: {
        kind: 'url',
        requested_url: previewServer.url,
        current_url: previewServer.url,
        title: 'Hermes native preview',
      },
    });
    expect(JSON.stringify(browserEvidence.read)).toContain('native fixture text');
    expect(browserEvidence.domHost).toMatchObject({
      width: expect.any(Number),
      height: expect.any(Number),
    });
    const browserEvidencePath = testInfo.outputPath('browserview-native-and-dom-evidence.json');
    await writeFile(browserEvidencePath, `${JSON.stringify(browserEvidence, null, 2)}\n`, 'utf8');
    await testInfo.attach('browserview-native-and-dom-evidence.json', {
      path: browserEvidencePath,
      contentType: 'application/json',
    });
    await page.screenshot({
      path: testInfo.outputPath('browserview-host-composition.png'),
      fullPage: true,
    });
    await expect
      .poll(async () => {
        const marker = await readJsonLines(markerPath);
        return marker.find(
          (entry) => entry.phase === 'response' && entry.requestId === 'preview-url'
        );
      })
      .toMatchObject({ kind: 'preview' });
    const urlResponse = (await readJsonLines(markerPath)).find(
      (entry) => entry.phase === 'response' && entry.requestId === 'preview-url'
    );
    expect(JSON.parse(String(urlResponse?.text))).toMatchObject({
      kind: 'url',
      requested_url: previewServer.url,
      start: 8,
    });

    const expectOutsidePreviewRejectedWithoutStateChange = async () => {
      const before = {
        count: await desktopWorkspace.getAttribute('data-oria-core-preview-tab-count'),
        active: await desktopWorkspace.getAttribute('data-oria-core-active-preview-id'),
      };
      await sendDesktopFixtureCue(page, '[desktop-surface] preview-outside');
      await expect(desktopWorkspace.getByRole('alert')).toContainText(
        /outside the session workspace or authorized products/i
      );
      await expect(desktopWorkspace).toHaveAttribute(
        'data-oria-core-preview-tab-count',
        String(before.count)
      );
      await expect(desktopWorkspace).toHaveAttribute(
        'data-oria-core-active-preview-id',
        String(before.active)
      );
      await expect(page.locator('[data-oria-core-workspace-tab$="outside.md"]')).toHaveCount(0);
    };
    await expectOutsidePreviewRejectedWithoutStateChange();

    // tab 条取代了旧视图切换条：files tab 不再常驻，需由 agent cue
    // （pane.reveal → 镜像单开 tab）创建后再断言按下态（:1292 同法）。
    await sendDesktopFixtureCue(page, '[desktop-surface] pane files');
    await expect(page.locator('[data-oria-core-workspace-view="files"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    const textFileNode = desktopWorkspace.getByRole('button', {
      name: 'fixture-preview.md',
      exact: true,
    });
    await expect(textFileNode).toBeVisible();
    await textFileNode.click();
    const filePreview = desktopWorkspace.locator('[data-oria-core-file-preview]');
    await expect(filePreview).toContainText('fixture-preview.md');
    const showSource = async () => {
      // Opening a workspace animates its width. Resolve the visible action at click time.
      await filePreview
        .locator('[data-oria-core-file-more], [data-oria-core-file-preview-mode="source"]')
        .click();
      const sourceInPopover = page.locator(
        '[role="dialog"] [data-oria-core-file-preview-mode="source"]'
      );
      if (await sourceInPopover.isVisible()) await sourceInPopover.click();
    };
    await showSource();
    await expect(
      filePreview.locator('[data-oria-core-file-source] [data-line-content]')
    ).toHaveText(textFixture.split('\n'));
    expect(
      await page.evaluate(() =>
        Boolean((window as unknown as { __must_not_run?: boolean }).__must_not_run)
      )
    ).toBe(false);

    await expect(desktopWorkspace).not.toHaveAttribute(
      'data-oria-core-active-preview-id',
      `file:${agentPreviewFixturePath}`
    );
    await sendDesktopFixtureCue(page, '[desktop-surface] preview-file');
    await expect(desktopWorkspace).toHaveAttribute(
      'data-oria-core-active-preview-id',
      `file:${agentPreviewFixturePath}`
    );
    await expect(filePreview).toContainText('fixture-agent-preview.md');
    await showSource();
    await expect(
      filePreview.locator('[data-oria-core-file-source] [data-line-content]')
    ).toHaveText(agentPreviewFixture.split('\n'));
    expect(
      await page.evaluate(() =>
        Boolean(
          (window as unknown as { __agent_preview_must_not_run?: boolean })
            .__agent_preview_must_not_run
        )
      )
    ).toBe(false);
    await expect
      .poll(async () =>
        (await readJsonLines(markerPath)).find(
          (entry) => entry.phase === 'response' && entry.requestId === 'preview-file'
        )
      )
      .toMatchObject({ kind: 'preview' });
    const fileResponse = (await readJsonLines(markerPath)).find(
      (entry) => entry.phase === 'response' && entry.requestId === 'preview-file'
    );
    expect(JSON.parse(String(fileResponse?.text))).toMatchObject({
      kind: 'file',
      path: agentPreviewFixturePath,
      text: '',
      note: 'File preview — read the file itself with read_file.',
    });

    await sendDesktopFixtureCue(page, '[desktop-surface] preview-binary');
    await expect(filePreview).toContainText('fixture-preview.bin');
    await expect(filePreview).toContainText(
      /暂时无法在 Oria 中预览此文件|This file could not be previewed in Oria/
    );
    await expect(filePreview.locator('[data-oria-core-file-source]')).toHaveCount(0);
    await expect
      .poll(async () =>
        (await readJsonLines(markerPath)).find(
          (entry) => entry.phase === 'response' && entry.requestId === 'preview-binary'
        )
      )
      .toMatchObject({ kind: 'preview' });
    const binaryResponse = (await readJsonLines(markerPath)).find(
      (entry) => entry.phase === 'response' && entry.requestId === 'preview-binary'
    );
    expect(JSON.parse(String(binaryResponse?.text))).toMatchObject({
      kind: 'file',
      path: binaryFixturePath,
      text: '',
    });

    await expectOutsidePreviewRejectedWithoutStateChange();

    await sendDesktopFixtureCue(page, '[desktop-surface] window-read');
    await expect
      .poll(async () =>
        (await readJsonLines(markerPath)).find(
          (entry) => entry.phase === 'response' && entry.requestId === 'window-active'
        )
      )
      .toMatchObject({ kind: 'window' });
    const windowResponse = (await readJsonLines(markerPath)).find(
      (entry) => entry.phase === 'response' && entry.requestId === 'window-active'
    );
    const windowRead = JSON.parse(String(windowResponse?.text));
    expect(windowRead).toMatchObject({ platform: process.platform });
    expect('window' in windowRead || typeof windowRead.error === 'string').toBe(true);

    // tab 条在头行（mac）→ 页面级；面板内容仍可用 desktopWorkspace 作用域。
    const activeView = (view: 'files' | 'changes' | 'terminal' | 'preview') =>
      page.locator(`[data-oria-core-workspace-view="${view}"]`);
    for (const [pane, view] of [
      ['files', 'files'],
      ['review', 'changes'],
      ['terminal', 'terminal'],
    ] as const) {
      await sendDesktopFixtureCue(page, `[desktop-surface] pane ${pane}`);
      await expect(activeView(view)).toHaveAttribute('aria-pressed', 'true');
      await expect(workspaceToggle).toHaveAttribute('data-workspace-close-button', 'true');
    }
    await sendDesktopFixtureCue(page, '[desktop-surface] pane chat');
    await expect(workspaceToggle).not.toHaveAttribute('data-workspace-close-button');

    const sidebarToggle = page.locator('[data-shell-toggle-sidebar]');
    await sidebarToggle.click();
    await expect(page.locator('[data-shell-sidebar-row]')).toHaveAttribute(
      'data-shell-sidebar-open',
      'false'
    );
    await sendDesktopFixtureCue(page, '[desktop-surface] pane sessions');
    await expect(page.locator('[data-shell-sidebar-row]')).toHaveAttribute(
      'data-shell-sidebar-open',
      'true'
    );
    await sendDesktopFixtureCue(page, '[desktop-surface] pane files');
    await expect(activeView('files')).toHaveAttribute('aria-pressed', 'true');

    await expect(activeView('files')).toHaveAttribute('aria-pressed', 'true');
    await expect(workspaceToggle).toHaveAttribute('data-workspace-close-button', 'true');
    await sidebarToggle.click();
    await expect(page.locator('[data-shell-sidebar-row]')).toHaveAttribute(
      'data-shell-sidebar-open',
      'false'
    );
    const focusBeforeBackground = {
      title: await page.locator('[data-shell-header-title]').innerText(),
      sessionId: await page
        .locator('[data-oria-core-chat-shell]')
        .getAttribute('data-oria-core-active-session-id'),
      view: await page
        .locator('[data-oria-core-workspace-view][aria-pressed="true"]')
        .getAttribute('data-oria-core-workspace-view'),
    };
    for (const cue of [
      `[desktop-surface] background preview ${previewServer.url}`,
      '[desktop-surface] background pane files',
      '[desktop-surface] background pane review',
      '[desktop-surface] background pane terminal',
      '[desktop-surface] background pane chat',
      '[desktop-surface] background pane sessions',
      '[desktop-surface] background agent-output',
      '[desktop-surface] background terminal-close',
      '[desktop-surface] background reaction',
    ]) {
      await sendDesktopFixtureCue(page, cue);
      await page.waitForTimeout(40);
      await expect(page.locator('[data-shell-sidebar-row]')).toHaveAttribute(
        'data-shell-sidebar-open',
        'false'
      );
      await expect(workspaceToggle).toHaveAttribute('data-workspace-close-button', 'true');
      await expect(activeView('files')).toHaveAttribute('aria-pressed', 'true');
      expect(await page.locator('[data-shell-header-title]').innerText()).toBe(
        focusBeforeBackground.title
      );
      expect(
        await page
          .locator('[data-oria-core-chat-shell]')
          .getAttribute('data-oria-core-active-session-id')
      ).toBe(focusBeforeBackground.sessionId);
      expect(
        await page
          .locator('[data-oria-core-workspace-view][aria-pressed="true"]')
          .getAttribute('data-oria-core-workspace-view')
      ).toBe(focusBeforeBackground.view);
    }

    await sendDesktopFixtureCue(page, '[desktop-surface] pane terminal');
    await expect(activeView('terminal')).toHaveAttribute('aria-pressed', 'true');
    const interactiveTerminals = desktopWorkspace.locator('[data-oria-core-interactive-terminal]');
    const interactiveTerminalCountBefore = await interactiveTerminals.count();
    expect(interactiveTerminalCountBefore).toBeGreaterThan(0);
    await sendDesktopFixtureCue(page, '[desktop-surface] agent-terminal-open');
    await expect(activeView('terminal')).toHaveAttribute('aria-pressed', 'true');
    const agentTerminal = desktopWorkspace.locator(
      '[data-oria-core-agent-terminal="agent-proc-1"]'
    );
    await expect(agentTerminal).toBeVisible();
    await expect(desktopWorkspace.locator('.xterm-rows')).toContainText('Agent terminal evidence');
    await desktopWorkspace.locator('[data-oria-core-agent-terminal-close="agent-proc-1"]').click();
    await expect(agentTerminal).toHaveCount(0);
    await expect(interactiveTerminals).toHaveCount(interactiveTerminalCountBefore);
    await runTerminalCommand('interactive-terminal-survived');
    await sendDesktopFixtureCue(page, '[desktop-surface] agent-terminal-open');
    await expect(agentTerminal).toBeVisible();
    await sendDesktopFixtureCue(page, '[desktop-surface] agent-terminal-close');
    await expect(agentTerminal).toHaveCount(0);

    const durableReactionRow = page
      .locator('[data-message-id]')
      .filter({ hasText: 'Durable reaction target' });
    await expect(durableReactionRow).toBeVisible();
    await sendDesktopFixtureCue(page, '[desktop-surface] reaction');
    await expect(durableReactionRow.locator('[data-oria-core-message-reactions]')).toHaveText('👍');

    await sendDesktopFixtureCue(page, '[desktop-surface] strict-lifecycle');
    await expect
      .poll(async () => {
        const entries = await readJsonLines(markerPath);
        const entriesFor = (phase: string, requestId: string) =>
          entries.filter((entry) => entry.phase === phase && entry.requestId === requestId).length;
        return {
          missing: entriesFor('response', 'terminal-missing-reader'),
          duplicate: entriesFor('response', 'window-duplicate'),
          rejected: entriesFor('rejection', 'response-rejected'),
        };
      })
      .toEqual({ missing: 1, duplicate: 1, rejected: 1 });
    const lifecycle = await readJsonLines(markerPath);
    const count = (phase: string, requestId: string) =>
      lifecycle.filter((entry) => entry.phase === phase && entry.requestId === requestId).length;
    expect(count('request', 'terminal-missing-reader')).toBe(1);
    expect(count('response', 'terminal-missing-reader')).toBe(1);
    expect(
      lifecycle.find(
        (entry) => entry.phase === 'response' && entry.requestId === 'terminal-missing-reader'
      )?.text
    ).toBe('');
    expect(count('request', 'window-duplicate')).toBe(2);
    expect(count('response', 'window-duplicate')).toBe(1);
    expect(count('request', 'preview-expired-e2e')).toBe(1);
    expect(count('expiry', 'preview-expired-e2e')).toBe(1);
    expect(count('response', 'preview-expired-e2e')).toBe(0);
    expect(count('request', 'response-rejected')).toBe(2);
    expect(count('response', 'response-rejected')).toBe(1);
    expect(count('rejection', 'response-rejected')).toBe(1);
    // 预览 tab 非单开（id 为 url:/file: 逐目标），且 surfaceError 为会话级：
    // 激活任一预览 tab 即渲染“不能送达”错误横幅（原「preview」视图切换钮已随
    // tab 条消亡——legacyView 'preview' 不镜像成 tab）。
    await page
      .locator('[data-oria-core-workspace-tab^="url:"], [data-oria-core-workspace-tab^="file:"]')
      .first()
      .click();
    await expect(desktopWorkspace).toContainText(/response could not be delivered/i);

    // The compatibility bridge must not route a prompt to a nonexistent session.
    const sessionsBeforeCompat = await authoritativeDurableSessionIds(page);
    const legacyAgentIpc = await page.evaluate(() =>
      window.electronAPI.agent?.sendMessage({
        sessionId: 'desktop-surface-must-not-run',
        message: 'must not run',
        mode: 'chat',
        modelProvider: 'none',
        modelName: 'none',
      })
    );
    expect(legacyAgentIpc).toMatchObject({ role: 'assistant', source: 'oria-core-compat' });
    expect(legacyAgentIpc).not.toHaveProperty('accepted');
    expect(await authoritativeDurableSessionIds(page)).toEqual(sessionsBeforeCompat);

    await sendDesktopFixtureCue(page, '[desktop-surface] pane files');
    const surfaceGeometry = [];
    const sidebarRow = page.locator('[data-shell-sidebar-row]');
    const rightSurfaceRow = page.locator('[data-shell-right-surface-row]');
    for (const viewport of VIEWPORTS) {
      if ((await workspaceToggle.getAttribute('data-workspace-close-button')) === 'true') {
        await workspaceToggle.click();
        await expect(workspaceToggle).not.toHaveAttribute('data-workspace-close-button');
        await waitForSurfaceTransition(rightSurfaceRow);
      }
      await setElectronViewport(launched.app, page, viewport.width, viewport.height);
      if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
        await sidebarToggle.click();
        await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
        await waitForSurfaceTransition(sidebarRow);
      }
      await expectInsideViewport(
        page,
        page.locator('[data-shell-sidebar]'),
        'closed-state sidebar'
      );
      await expectInsideViewport(
        page,
        page.locator('[data-composer-shell]'),
        'closed-state composer'
      );
      await expectInsideViewport(
        page,
        page.locator('.shell-dock-user-button'),
        'closed-state Account footer'
      );
      if (viewport.width === 640) {
        await sidebarToggle.click();
        await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'false');
        await waitForSurfaceTransition(sidebarRow);
      }
      await workspaceToggle.click();
      await expect(workspaceToggle).toHaveAttribute('data-workspace-close-button', 'true');
      await waitForSurfaceTransition(rightSurfaceRow);
      const settledSurfaceLayout = await page.evaluate(() => {
        const read = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector);
          if (!element) return null;
          const bounds = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            selector,
            bounds: {
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
              right: bounds.right,
              bottom: bounds.bottom,
            },
            width: style.width,
            minWidth: style.minWidth,
            overflow: style.overflow,
            gridTemplateColumns: style.gridTemplateColumns,
          };
        };
        return [
          read('[data-shell-right-surface-row]'),
          read('[data-shell-right-surface-slot]'),
          read('[data-oria-core-desktop-workspace]'),
          read('[data-oria-core-workspace-view="files"]'),
        ];
      });
      const settledSurfacePath = testInfo.outputPath(
        `desktop-surface-settled-${viewport.width}x${viewport.height}.json`
      );
      await writeFile(settledSurfacePath, JSON.stringify(settledSurfaceLayout, null, 2));
      await testInfo.attach(`desktop-surface-settled-${viewport.width}x${viewport.height}.json`, {
        path: settledSurfacePath,
        contentType: 'application/json',
      });
      await expect
        .poll(
          async () => {
            const [workspaceBox, filesTabBox, stripBox, cssViewportWidth] = await Promise.all([
              desktopWorkspace.boundingBox(),
              activeView('files').boundingBox(),
              page.locator('[data-oria-core-workspace-tab-strip]').boundingBox(),
              page.evaluate(() => window.innerWidth),
            ]);
            return Boolean(
              workspaceBox &&
              filesTabBox &&
              stripBox &&
              filesTabBox.x >= stripBox.x - 1 &&
              filesTabBox.x + filesTabBox.width <= stripBox.x + stripBox.width + 1 &&
              workspaceBox.x + workspaceBox.width <= cssViewportWidth + 1 &&
              filesTabBox.x + filesTabBox.width <= cssViewportWidth + 1
            );
          },
          { message: 'responsive desktop workspace transition should settle inside the viewport' }
        )
        .toBe(true);
      await expectInsideViewport(page, desktopWorkspace, 'Hermes desktop workspace');
      await expectInsideViewport(page, activeView('files'), 'Files workspace tab');
      await expectInsideViewport(page, workspaceToggle, 'workspace header toggle');
      const geometry = await page.evaluate(() => {
        const node = document.querySelector<HTMLElement>('[data-oria-core-desktop-workspace]');
        const bounds = node?.getBoundingClientRect();
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          workspace: bounds
            ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
            : null,
          document: {
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            clientHeight: document.documentElement.clientHeight,
            scrollHeight: document.documentElement.scrollHeight,
          },
        };
      });
      expect(geometry.document.scrollWidth).toBe(geometry.document.clientWidth);
      expect(geometry.document.scrollHeight).toBe(geometry.document.clientHeight);
      surfaceGeometry.push(geometry);
      await page.screenshot({
        path: testInfo.outputPath(`desktop-surface-${viewport.width}x${viewport.height}.png`),
        fullPage: true,
      });
    }
    const surfaceGeometryPath = testInfo.outputPath('desktop-surface-geometry.json');
    await writeFile(surfaceGeometryPath, `${JSON.stringify(surfaceGeometry, null, 2)}\n`, 'utf8');
    await testInfo.attach('desktop-surface-geometry.json', {
      path: surfaceGeometryPath,
      contentType: 'application/json',
    });

    expect(pageErrors).toEqual([]);

    const mainWindow = await launched.app.browserWindow(page);
    const previousWindowId = await mainWindow.evaluate((win) => win.id);
    await page.close();
    // Renderer shutdown and the native window's closed callback are separate.
    await expect
      .poll(() =>
        launched.app.evaluate(
          ({ BrowserWindow }, id) => BrowserWindow.fromId(id) === null,
          previousWindowId
        )
      )
      .toBe(true);
    await expect
      .poll(async () => {
        try {
          return Number(await readFile(closeCountPath, 'utf8'));
        } catch {
          return 0;
        }
      })
      .toBe(2);
    await launched.app.evaluate(({ app }) => {
      app.emit('activate');
    });
    // macOS can reactivate the app before the close-count poll finishes.
    // Select the actual main renderer, including one already navigating.
    const coldPage = await getRendererWindow(launched.app);
    expect(coldPage).not.toBe(page);
    await coldPage.waitForLoadState('domcontentloaded');
    await coldPage.waitForFunction(
      () => typeof (window as Window & { electronAPI?: unknown }).electronAPI === 'object'
    );
    await expect(coldPage.locator('[data-shell-header-title]')).toHaveText(/^(新对话|New chat)$/);
    await openSeededThread(coldPage, 'Desktop surface fixture');
    const coldWorkspaceToggle = coldPage.locator('[data-shell-toggle-right-panel]');
    if ((await coldWorkspaceToggle.getAttribute('data-workspace-close-button')) !== 'true') {
      await coldWorkspaceToggle.click();
    }
    const coldWorkspace = coldPage.locator('[data-oria-core-desktop-workspace]');
    await expect(coldWorkspace).toBeVisible();
    // This gateway issues a fresh live ID on resume. No terminal from the
    // closed renderer may be inherited by that new session.
    await expect(coldPage.locator('[data-oria-core-chat-shell]')).not.toHaveAttribute(
      'data-oria-core-active-session-id',
      sessionIds.active
    );
    await expect(coldPage.locator('[data-oria-core-interactive-terminal]')).toHaveCount(0);
    await coldWorkspace.locator('[data-oria-core-new-tab-action="terminal"]').click();
    await expect(coldPage.locator('[data-oria-core-workspace-view="terminal"]')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(coldWorkspace.locator('[data-oria-core-new-terminal]')).toBeVisible();
  } finally {
    await launched.cleanup();
    await previewServer.close();
    await Promise.all([
      rm(textFixturePath, { force: true }),
      rm(agentPreviewFixturePath, { force: true }),
      rm(binaryFixturePath, { force: true }),
      rm(outsideFixturePath, { force: true }),
    ]);
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('projects live and hydrated Hermes tool activity', async ({}) => {
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'ready',
    },
  });
  try {
    const page = launched.page;
    const workspace = path.join(launched.userDataDir, 'structured-activity');
    await mkdir(workspace, { recursive: true });
    await page.evaluate(
      async ({ fixtureCwd }) => {
        const project = await window.electronAPI.oriaCore.upsertProjectPath({
          path: fixtureCwd,
          profile: null,
        });
        const created = await window.electronAPI.oriaCore.createSession({
          workspaceKind: 'project',
          projectId: project.id,
          cwd: fixtureCwd,
          title: 'Structured activity fixture',
        });
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: created.sessionId,
          text: 'persist fixture',
        });
        await window.electronAPI.oriaCore.closeSession(created.sessionId);
      },
      { fixtureCwd: workspace }
    );
    await page.reload();
    await openSeededThread(page, 'Structured activity fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Structured activity fixture'
    );

    await setElectronViewport(launched.app, page, 1024, 720);
    const composer = page.locator('[data-composer-input]');
    await composer.fill('[structured-activity] multi-tool');
    await composer.press('Enter');

    // Read the tool rows and outcome state in the same live render. The fixture
    // finishes shortly after its second tool completes.
    const blocks = page.locator('[data-run-step-id]:has([data-tool-activity-card])');
    const liveSteps = await page.waitForFunction(() => {
      const live = document.querySelector('[data-live-assistant-turn]');
      const rows = live?.querySelectorAll('[data-run-step-id]:has([data-tool-activity-card])');
      if (!live || rows?.length !== 2) return null;
      const outcomes = Array.from(document.querySelectorAll('[data-output-outcome-card]'));
      return {
        steps: Array.from(rows, (row) => ({
          id: row.getAttribute('data-run-step-id'),
          text: row.textContent,
        })),
        // Completed tools can already offer a preview inside the streaming row.
        terminalOutcomes: outcomes.filter((outcome) => !live.contains(outcome)).length,
        previewCount: outcomes.length,
      };
    });
    const liveSnapshot = await liveSteps.jsonValue();
    expect(liveSnapshot.previewCount).toBeLessThanOrEqual(1);
    expect(liveSnapshot).toMatchObject({
      steps: [
        { id: 'fixture-read', text: expect.stringContaining('main.ts') },
        { id: 'fixture-test', text: expect.stringContaining('npm test') },
      ],
      terminalOutcomes: 0,
    });

    const progressToggle = page.locator('[data-session-overview-trigger]');
    const overview = page.locator('[data-session-overview-surface]');
    await progressToggle.click();
    await expect(overview).toHaveAttribute('data-session-overview-surface', 'popover');
    await page.keyboard.press('Escape');
    await expect(overview).toHaveCount(0);

    await expect(page.getByText('Structured activity complete', { exact: true })).toBeVisible();
    const terminalOutcome = page.locator('[data-output-outcome-card]');
    await expect(terminalOutcome).toHaveCount(1);
    await expect(terminalOutcome).toContainText('Hermes report');
    await expect(terminalOutcome).toContainText('Published report');
    // 当前渲染为「已编辑 hermes-outcome.ts+3-1」（仅 basename，不含 src/ 前缀）。
    await expect(terminalOutcome).toContainText('hermes-outcome.ts');
    await progressToggle.click();
    await expect(overview).toBeVisible();
    await expect(overview).toContainText(/文件|Files/);
    await expect(overview).toContainText('Hermes report');
    await expect(overview.getByRole('button', { name: /后台任务|Background tasks/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overview).toHaveCount(0);
    const processBlock = page.locator('[data-oria-core-process-block]');
    await expect(processBlock).toHaveAttribute('data-tool-count', '2');
    await expect(processBlock).not.toHaveAttribute('open');
    const assistant = page.locator('[data-message-role="assistant"]');
    await expect(assistant).toHaveCount(1);
    expect(await assistant.innerText()).not.toMatch(/STRUCTURED_(READ|TEST)_RESULT/);

    await page.reload();
    await openSeededThread(page, 'Structured activity fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Structured activity fixture'
    );
    await expect(terminalOutcome).toHaveCount(1);
    await expect(terminalOutcome).toContainText('Hermes report');
    await expect(terminalOutcome).toContainText('Published report');
    await expect(terminalOutcome).toContainText('hermes-outcome.ts');
    await expect(processBlock).toHaveAttribute('data-tool-count', '2');
    await expect(processBlock).not.toHaveAttribute('open');
    await processBlock.locator(':scope > summary').click();
    // Distinct operations appear on the first expansion. Only repeated reads group.
    await expect(processBlock.locator('[data-collapsed-tool-group]')).toHaveCount(0);
    await expect(blocks).toHaveCount(2);
    await expect(blocks.nth(0)).toHaveAttribute('data-run-step-id', 'fixture-read');
    await expect(blocks.nth(1)).toHaveAttribute('data-run-step-id', 'fixture-test');
    for (const block of await blocks.all()) {
      const card = block.locator('[data-tool-activity-card]');
      await expect(card).toBeVisible();
      await card.locator('[aria-expanded="false"]').click();
    }
    await expect(blocks.nth(0)).toContainText('src/main.ts');
    await expect(blocks.nth(0)).toContainText('STRUCTURED_READ_RESULT');
    await expect(blocks.nth(1)).toContainText('STRUCTURED_TEST_RESULT');
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Hermes goal control sets from the composer and switches native permission modes', async ({}, testInfo) => {
  const fixtureStatePath = testInfo.outputPath('goal-permission-state.json');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'ready',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
    },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.evaluate(
      async ({ fixtureCwd }) => {
        const created = await window.electronAPI.oriaCore.createSession({
          workspaceKind: 'project',
          projectId: fixtureCwd,
          cwd: fixtureCwd,
          title: 'Native goal fixture',
        });
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: created.sessionId,
          text: 'persist native goal fixture',
        });
      },
      { fixtureCwd: workspace }
    );
    await page.reload();
    const sidebarRow = page.locator('[data-shell-sidebar-row]');
    if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) !== 'true') {
      await page.locator('[data-shell-toggle-sidebar]').click();
    }
    await page
      .locator('[data-sidebar-thread-row]')
      .getByRole('button', { name: /Native goal fixture/u })
      .click();

    const goalControl = page.locator('[data-oria-core-goal-control]');
    const composer = page.locator('[data-composer-input]');
    await test.step('arm the main composer as the native Hermes goal input', async () => {
      await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
      await expect(page.locator('[data-shell-header-title]')).toContainText('Native goal fixture');
      await expect(goalControl).toHaveCount(0);
      await page.locator('[data-composer-action="attach"]').click();
      await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeDisabled();
      await page.locator('[data-composer-add-goal]').click();
      await expect(page.locator('[data-oria-core-goal-input]')).toHaveCount(0);
      await expect(composer).toHaveAttribute(
        'placeholder',
        /^(Describe your goal, define measurable outcomes for best results|描述你的目标，定义可衡量的成果，以获得最佳效果)$/u
      );
      await expect(page.locator('[data-composer-action="send"]')).toHaveAttribute(
        'aria-label',
        /^(Set goal|设置目标)$/u
      );
      await page.getByRole('button', { name: /^(Cancel goal mode|取消目标模式)$/u }).click();
      await expect(composer).toHaveAttribute(
        'placeholder',
        /^(How can I help\?|如何帮你？|Describe the task to change, debug, or build\.\.\.|描述要修改、排查或实现的任务\.\.\.)$/u
      );
      await expect(page.locator('[data-composer-action="send"]')).toHaveAttribute(
        'aria-label',
        /^(Send|发送)$/u
      );
    });

    await test.step('set a goal and kick off the runtime-provided prompt', async () => {
      await composer.fill('Ship native goal UI');
      await page.locator('[data-composer-action="attach"]').click();
      await page.locator('[data-composer-add-goal]').click();
      await expect(page.locator('[data-composer-action="send"]')).toHaveAttribute(
        'aria-label',
        /^(Set goal|设置目标)$/u
      );
      await composer.press('Enter');
      await expect(goalControl).toContainText('Ship native goal UI');
      await expect(page.locator('[data-message-role="user"]').last()).toContainText(
        'Ship native goal UI'
      );
      await expect
        .poll(async () => {
          const state = JSON.parse(await readFile(fixtureStatePath, 'utf8')) as {
            rpcCalls?: Array<{ method: string; params: Record<string, unknown> }>;
          };
          return (state.rpcCalls ?? [])
            .filter(({ method }) => method === 'command.dispatch')
            .map(({ params }) => params.arg);
        })
        .toContain('draft Ship native goal UI');
    });

    await test.step('pause and resume the active goal', async () => {
      await page.locator('[data-oria-core-goal-action="pause"]').click();
      await expect(page.locator('[data-oria-core-goal-action="resume"]')).toBeVisible();
      await goalControl.click();
      await expect(page.locator('[data-oria-core-goal-input]')).toHaveValue('Ship native goal UI');
      await page
        .getByRole('dialog', { name: /^(目标|Goal)$/u })
        .getByRole('button', { name: /^(取消|Cancel)$/ })
        .first()
        .click();

      await page.locator('[data-oria-core-goal-action="resume"]').click();
      await expect(page.locator('[data-oria-core-goal-action="pause"]')).toBeVisible();
    });

    await test.step('switch the Hermes-owned permission mode through the visible selector', async () => {
      const permissionTrigger = page.locator('[data-oria-core-permission-mode-trigger]');
      await expect(permissionTrigger).toContainText(/^(Ask for approval|请求批准)$/u);
      await permissionTrigger.click();
      await page.locator('[data-oria-core-permission-mode="accept_edits"]').click();
      await expect(permissionTrigger).toContainText(/^(Approve for me|帮我批准)$/u);
      await permissionTrigger.click();
      await page.locator('[data-oria-core-permission-mode="default"]').click();
      await expect(permissionTrigger).toContainText(/^(Ask for approval|请求批准)$/u);
      await expect(page.locator('[data-oria-core-permission-mode="accept_edits"]')).toHaveCount(0);
      await permissionTrigger.click();
      await page.locator('[data-oria-core-permission-mode="accept_edits"]').click();
      await expect(permissionTrigger).toContainText(/^(Approve for me|帮我批准)$/u);
      await expect(page.locator('[data-oria-core-permission-mode="dont_ask"]')).toHaveCount(0);
      await permissionTrigger.click();
      await page.locator('[data-oria-core-permission-mode="dont_ask"]').click();
      // C2-1：完全访问切换需先经确认对话框（Codex fullAccessConfirm 镜像）。
      await expect(page.locator('[data-oria-core-full-access-confirm]')).toBeVisible();
      await expect(
        page.getByRole('dialog').getByText(/^(要开启完整访问权限吗？|Turn on Full Access\?)$/u)
      ).toBeVisible();
      await page.locator('[data-oria-core-full-access-confirm-submit]').click();
      await expect(page.locator('[data-oria-core-full-access-confirm]')).toHaveCount(0);
      await expect(permissionTrigger).toContainText(/^(Full access|完全访问)$/u);

      await expect
        .poll(async () => {
          const state = JSON.parse(await readFile(fixtureStatePath, 'utf8')) as {
            permissionModes?: Record<string, string>;
            rpcCalls?: Array<{ method: string; params: Record<string, unknown> }>;
          };
          return {
            modes: Object.values(state.permissionModes ?? {}),
            calls: (state.rpcCalls ?? [])
              .filter(({ method }) => method === 'session.mode.set')
              .map(({ params }) => params.mode_id)
              .slice(-3),
          };
        })
        .toEqual({
          modes: ['dont_ask'],
          calls: ['default', 'accept_edits', 'dont_ask'],
        });
    });

    await test.step('clear the goal without surfacing renderer errors', async () => {
      await page.locator('[data-oria-core-goal-action="clear"]').click();
      await expect(goalControl).toHaveCount(0);
      await expect(page.locator('[data-composer-action="attach"]')).toBeVisible();
      await expect(page.locator('[data-oria-core-goal-action="pause"]')).toHaveCount(0);
    });
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Hermes composer exposes Desktop parity affordances truthfully', async ({}, testInfo) => {
  const fixtureStatePath = testInfo.outputPath('composer-parity-state.json');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'composer-parity',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
    },
  });
  try {
    const page = launched.page;
    // Fresh userData starts behind the Hermes first-run gate; complete it so
    // the parity fixture reaches the app shell (same as the CI smoke specs).
    const composer = page.locator('[data-composer-input]');

    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await expect(composer).toBeVisible();
    await expect(page.locator('[data-composer-action="attach"]')).toBeVisible();

    await composer.fill('trigger typed composer failure');
    await composer.press('Enter');

    const errorRail = page.locator('[data-oria-shell-error]');
    // The friendly mapper turns this wrapped queue-owner failure into the
    // generic unknown copy (en/zh); the raw transport text must not leak.
    await expect(errorRail).toContainText(
      /Something went wrong\. Try again or run diagnostics\.|操作失败，请重试或运行诊断。/u
    );
    await expect(errorRail).not.toContainText('Error invoking remote method');
    await expect(errorRail.getByRole('button', { name: /^(重试|Retry)$/u })).toBeVisible();
    await expect(
      errorRail.getByRole('button', { name: /^(运行诊断|Run diagnostics)$/u })
    ).toBeVisible();

    // R9N-D03: the buttons must be hit-testable at their centers — the docked
    // composer form used to paint over the in-flow rail and intercept every
    // click. elementFromPoint on each center has to return the button (or a
    // child), never the FORM.
    for (const name of [/^(重试|Retry)$/u, /^(运行诊断|Run diagnostics)$/u]) {
      const button = errorRail.getByRole('button', { name });
      const hit = await button.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const point = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return {
          hitIsButtonOrChild: Boolean(point && (point === el || el.contains(point))),
          hitTag: point?.tagName ?? null,
          hitInsideComposerShell: Boolean(point?.closest('[data-composer-shell]')),
        };
      });
      expect(hit.hitIsButtonOrChild).toBe(true);
      expect(hit.hitTag).not.toBe('FORM');
      expect(hit.hitInsideComposerShell).toBe(false);
    }
  } finally {
    await launched.cleanup();
  }
});

/**
 * Hit-test a floating-rail control at its center: the hit must be the control
 * itself or a child — never the docked composer FORM, never the other rail.
 */
async function expectRailControlHitTestable(control: Locator, otherRailSelector: string) {
  const hit = await control.evaluate((el, otherRailSelector) => {
    const rect = el.getBoundingClientRect();
    const point = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      hitIsControlOrChild: Boolean(point && (point === el || el.contains(point))),
      hitTag: point?.tagName ?? null,
      hitInsideComposerShell: Boolean(point?.closest('[data-composer-shell]')),
      hitInsideOtherRail: Boolean(point?.closest(otherRailSelector)),
    };
  }, otherRailSelector);
  expect(hit.hitIsControlOrChild).toBe(true);
  expect(hit.hitTag).not.toBe('FORM');
  expect(hit.hitInsideComposerShell).toBe(false);
  expect(hit.hitInsideOtherRail).toBe(false);
}

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Hermes queues a conflicting error behind a pending prompt without covering either action', async ({}, testInfo) => {
  const fixtureStatePath = testInfo.outputPath('rail-stack-state.json');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'composer-parity',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
    },
  });
  try {
    const page = launched.page;
    // Fresh userData starts behind the Hermes first-run gate; complete it so
    // the parity fixture reaches the app shell (same as the CI smoke specs).
    const composer = page.locator('[data-composer-input]');
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await expect(composer).toBeVisible();

    // Plant the pending clarify prompt rail first.
    await composer.fill('trigger pending clarify prompt');
    await composer.press('Enter');
    const promptCard = page.locator('[data-oria-core-prompt]');
    await expect(promptCard).toBeVisible();
    await expect(promptCard).toContainText('Which environment');

    // Single-rail position (D03): prompt-only already floats just above the
    // docked composer form, clear of its rectangle.
    const promptRectBeforeError = await promptCard.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    const composerFormTop = await page
      .locator('[data-composer-shell]')
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(promptRectBeforeError.bottom).toBeLessThanOrEqual(composerFormTop + 1);

    // Then surface a long wrapped business error alongside it through the
    // product's own combined-state path: useOriaCoreChat's scheduleApprovalRefresh
    // failure raises chat.error without clearing projection.pendingPrompt.
    // While the clarify turn stays in flight the composer queues fresh sends
    // instead of submitting them, so the fixture arms the failing approval
    // refresh together with the clarify request; re-selecting the active
    // thread re-hydrates the session (the in-flight prompt is preserved) and
    // fires the approval refresh that fails. The long error band is the shape
    // that used to expand upward into the prompt's response input + 提交 button.
    const threadRow = page
      .locator('[data-sidebar-thread-row]')
      .filter({ hasText: 'trigger pending clarify' });
    await expect(threadRow.first()).toBeVisible();
    await threadRow.first().click();
    const errorCard = page.locator('[data-oria-shell-error]');
    const waiting = page.getByRole('status').filter({ hasText: /另有 1 项待处理|1 more/i });
    await expect(waiting).toBeVisible();
    await expect(errorCard).toHaveCount(0);
    await expect(promptCard).toBeVisible();
    const reply = promptCard.getByRole('textbox');
    const submit = promptCard.getByRole('button', { name: /^(提交|Submit)$/u });
    await reply.fill('staging');
    await expectRailControlHitTestable(reply, '[data-oria-core-error-rail]');
    await expectRailControlHitTestable(submit, '[data-oria-core-error-rail]');
    await submit.click();
    await expect(promptCard).toHaveCount(0);
    await expect(waiting).toHaveCount(0);
    await expect(errorCard).toBeVisible();
    await expectRailControlHitTestable(
      errorCard.getByRole('button', { name: /^(重试|Retry)$/u }),
      '[data-oria-core-prompt-rail]'
    );
    await expectRailControlHitTestable(
      errorCard.getByRole('button', { name: /^(运行诊断|Run diagnostics)$/u }),
      '[data-oria-core-prompt-rail]'
    );
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('Hermes Settings exposes direct runtime destinations truthfully', async ({}, testInfo) => {
  const fixtureStatePath = testInfo.outputPath('settings-parity-state.json');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'composer-parity',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: fixtureStatePath,
    },
  });
  try {
    const page = launched.page;
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();

    await page.locator('.shell-dock-user-button:visible').click();
    await expect(page.locator('[data-settings-shell]')).toBeVisible();

    const settings = page.locator('[data-settings-shell]');
    await settings.locator('[data-settings-nav-item="skills-plugins"]').click();
    await expect(settings.locator('[data-settings-view="skills-plugins"]')).toBeVisible();
    await expect(settings.locator('[data-oria-core-hub-panel-mode="embedded"]')).toBeVisible();
    await expect(page.locator('[data-settings-overlay]')).toBeVisible();

    await settings.getByRole('tab', { name: /MCP/ }).click();
    await expect(settings.getByRole('tabpanel', { name: /MCP/ })).toBeVisible();

    await settings.locator('[data-settings-nav-item="automations"]').click();
    await expect(settings.locator('[data-settings-view="automations"]')).toBeVisible();

    await settings.locator('[data-settings-nav-item="memory-context"]').click();
    await expect(settings.locator('[data-oria-core-memory-settings]')).toBeVisible();

    await settings.locator('[data-settings-nav-item="projects-workspaces"]').click();
    await expect(settings.locator('[data-settings-view="projects-workspaces"]')).toBeVisible();

    await settings.locator('[data-settings-subsection="environments"] > summary').click();
    await expect(settings.locator('[data-oria-core-env-credentials-settings]')).toBeVisible();

    await settings.locator('[data-settings-subsection="terminal-execution"] > summary').click();
    await expect(settings.locator('[data-oria-core-runtime-settings]')).toBeVisible();
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('runs the bounded Hermes product shell and native task lifecycle', async ({}, testInfo) => {
  // The fixture needs a state path for the crash-loop marker: a `crash now`
  // turn arms `<statePath>.crash-loop`, every respawn sees the marker and
  // exits, the bounded ladder saturates and the app surfaces the repair gate.
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'new-cc-bounded-shell-'));
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'create-error',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: path.join(fixtureRoot, 'gateway-state.json'),
    },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');

    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await persistFixtureSessions(
      page,
      workspace,
      Array.from({ length: 24 }, (_, index) => {
        if (index === 0) return 'Native fixture';
        if (index === 1) return 'Archive fixture';
        if (index === 2) return 'Activate failure fixture';
        return `Overflow fixture ${index + 1}`;
      })
    );
    await page.reload();

    const sidebarRow = page.locator('[data-shell-sidebar-row]');
    const sidebar = page.locator('[data-shell-sidebar]');
    await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
    await expect(sidebar).toBeVisible();
    await expect(page).toHaveTitle('Oria');
    await expect(sidebar.locator('[data-sidebar-brand-row]')).toHaveCount(0);
    await expect(sidebar.locator('[data-sidebar-search-trigger]')).toBeVisible();
    await expect(sidebar.locator('[data-agent-quick-switch-trigger]')).toHaveCount(0);
    await expect(
      sidebar.getByRole('button', { name: /^(?:代理|Agents)$/u, exact: true })
    ).toHaveCount(0);
    await page.locator('.shell-dock-user-button:visible').click();
    await expect(page.locator('[data-settings-nav-item="skills-plugins"]')).toBeVisible();
    await page.locator('[data-settings-back-button]').click();
    // A project initially shows five threads. Expand both pages so the
    // oldest fixture is selectable and the sidebar really overflows.
    const revealProjectThreads = async () => {
      const more = sidebar.locator('[data-sidebar-project-thread-show-more]');
      await more.click();
      await more.click();
      await expect(more).toHaveCount(0);
    };
    await revealProjectThreads();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-message-list-shell]')).toBeVisible();
    await expect(page.locator('[data-session-overview-trigger]')).toBeVisible();
    await expect(page.locator('[data-shell-fixed-right-panel-toggle]')).toBeVisible();
    await expect(page.locator('[data-composer-action="attach"]')).toBeVisible();

    // The window drag region is the sidebar's leading strip (window-row form:
    // 52px toolbar matching the shared topbar token, with no top padding).
    const topbar = sidebar.locator('[data-shell-sidebar-topbar]');
    await expect(topbar).toBeVisible();
    const dragStripHeight = await topbar.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).height)
    );
    expect(dragStripHeight).toBeCloseTo(52, 0);
    const dragStripPaddingTop = await topbar.evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).paddingTop)
    );
    expect(dragStripPaddingTop).toBe(0);

    await setElectronViewport(launched.app, page, 900, 700);
    const main = page.locator('[data-shell-sidebar-row] > main');
    await expectSidebarBoundarySettled(sidebar, main);
    const beforeWidth = (await sidebar.boundingBox())?.width ?? 0;
    const resizeHandle = page.locator('[data-shell-sidebar-resize-handle]');
    await resizeHandle.press('ArrowRight');
    await expect
      .poll(async () => (await sidebar.boundingBox())?.width ?? 0)
      .toBeGreaterThan(beforeWidth);
    await page.reload();
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await expect
      .poll(async () => (await page.locator('[data-shell-sidebar]').boundingBox())?.width ?? 0)
      .toBeGreaterThan(beforeWidth);
    await expectSidebarBoundarySettled(page.locator('[data-shell-sidebar-slot]'), main);

    await revealProjectThreads();
    await openSeededThread(page, 'Native fixture');
    const selectedTitle = 'Overflow fixture 12';
    const selectedRow = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText(selectedTitle, { exact: true }),
    });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(selectedRow).toHaveAttribute('data-sidebar-thread-active', 'false');
    await selectedRow.hover();
    await selectedRow.getByRole('button', { name: /^(对话操作|Thread actions)$/ }).click();
    await expect(page.getByRole('menuitem', { name: /^(删除对话|Delete thread)$/ })).toBeVisible();
    await page.getByRole('menuitem', { name: /^(归档对话|Archive thread)$/ }).click();
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    await expect(selectedRow).toHaveCount(0);
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    await expect(
      sidebar.locator('[data-sidebar-thread-row][data-sidebar-thread-active="true"]')
    ).toContainText('Native fixture');
    expect(pageErrors).toEqual([]);

    const activateFailureRow = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Activate failure fixture', { exact: true }),
    });
    await activateFailureRow.locator('button').first().click();
    const activationError = page.locator('[data-oria-shell-error]');
    await expect(activationError).toContainText(/操作失败|Operation failed/);
    await expect(activationError).not.toContainText('fixture activate failure');
    await expect(activationError.getByRole('button', { name: /^(重试|Retry)$/ })).toBeVisible();
    // Selection is optimistic. Keep the failed target selected for retry,
    // then explicitly return to the original session before sending anything.
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Activate failure fixture'
    );
    await expect(activateFailureRow).toHaveAttribute('data-sidebar-thread-active', 'true');
    await openSeededThread(page, 'Native fixture');
    await expect(activationError).toHaveCount(0);
    expect(pageErrors).toEqual([]);

    const composer = page.locator('[data-composer-input]');
    await expect(composer).toBeEnabled();
    await composer.fill('hello');
    await composer.press('Enter');
    await expect(page.getByText('Hermes fixture reply', { exact: true })).toBeVisible();
    await expect(page.locator('[data-message-role="user"]')).toContainText('hello');
    await expect(page.locator('[data-composer-action="send"]')).toBeVisible();

    await composer.fill('approval please');
    await composer.press('Enter');
    const approvalId = 'fixture-approval-1';
    const approvalCard = page.locator(`[data-oria-core-approval-card="${approvalId}"]`);
    const approvalTool = page.locator('[data-run-step-id="approval-tool"]');
    await expect(approvalCard).toBeVisible();
    const command = 'rm -f /tmp/hermes-fixture-artifact';
    await expect(approvalTool).toContainText(command);
    await expect(approvalTool).toHaveAttribute('data-run-block-status', 'running');
    await expect(
      page
        .locator('[data-workbench-pending-decision]')
        .locator(`[data-oria-core-approval-card="${approvalId}"]`)
    ).toHaveCount(1);
    await expect(page.locator('[data-oria-core-approval-card]')).toHaveCount(1);
    await expect(approvalCard.locator('[data-approval-command]')).toHaveText(command);
    await approvalCard.getByRole('button', { name: /^(批准一次|Allow once)$/ }).click();
    await expect(approvalCard).toHaveAttribute('data-oria-core-approval-status', 'approved_once');
    await expect(approvalCard.getByRole('button')).toHaveCount(0);
    await expect(page.locator('[data-workbench-pending-decision]')).toHaveCount(0);
    await expect(
      approvalTool.locator(`[data-oria-core-approval-card="${approvalId}"]`)
    ).toHaveCount(1);
    await expect(page.getByText('Approved continuation', { exact: true })).toBeVisible();

    await composer.fill('interrupt this');
    await composer.press('Enter');
    await expect(page.locator('[data-oria-core-streaming]')).toContainText('Hermes fixture reply');
    await expect(page.locator('[data-composer-action="steer"]')).toHaveCount(0);
    await expect(page.locator('[data-composer-action="queue"]')).toHaveCount(0);
    await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
    await composer.fill('steer the active task');
    await expect(page.locator('[data-composer-action="queue"]')).toBeVisible();
    await expect(page.locator('[data-composer-action="steer"]')).toBeVisible();
    await composer.press('Meta+Enter');
    await expect(page.locator('[data-oria-core-streaming]')).toContainText('steer the active task');
    await page.locator('[data-composer-action="stop"]').click();
    await expect(page.locator('[data-composer-action="send"]')).toBeVisible();
    await expect(page.locator('[data-shell-header-title]')).not.toContainText('正在执行');
    await expect(page.locator('[data-turn-status="cancelled"]')).toHaveText(/^(已停止|Stopped)$/);
    await expect(page.locator('[data-oria-core-streaming]')).toHaveCount(0);

    const longPrompt = Array.from(
      { length: 100 },
      (_, index) => `Transcript overflow evidence line ${String(index + 1).padStart(3, '0')}`
    ).join('\n');
    const assistantCountBefore = await page.locator('[data-message-role="assistant"]').count();
    await composer.fill(longPrompt);
    await composer.press('Enter');
    await expect(page.locator('[data-message-role="assistant"]')).toHaveCount(
      assistantCountBefore + 1
    );

    const geometryEvidence = [];
    for (const viewport of VIEWPORTS) {
      await setElectronViewport(launched.app, page, viewport.width, viewport.height);
      if (viewport.width === 640) {
        const layoutChainPath = testInfo.outputPath('closed-workspace-layout-chain.json');
        await writeFile(
          layoutChainPath,
          `${JSON.stringify(await readOriaCoreLayoutChain(page), null, 2)}\n`,
          'utf8'
        );
        await testInfo.attach('closed-workspace-layout-chain.json', {
          path: layoutChainPath,
          contentType: 'application/json',
        });
      }
      // The narrow layout unmounts the sidebar. A remounted project starts
      // with only its most recent threads, so expand it before testing scroll.
      await waitForSurfaceTransition(sidebarRow);
      if (viewport.width === 640) {
        await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'false');
      } else {
        if ((await sidebarRow.getAttribute('data-shell-sidebar-open')) === 'false') {
          await main.locator('[data-shell-toggle-sidebar]').click();
          await waitForSurfaceTransition(sidebarRow);
        }
        await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
        await expect(sidebar.locator('[data-sidebar-project-row]').first()).toBeVisible();
        if (await sidebar.locator('[data-sidebar-project-thread-show-more]').isVisible()) {
          await revealProjectThreads();
        }
      }
      const frame = await expectBoundedProductFrame(page);
      geometryEvidence.push(frame.geometry);
      const composerBoxBefore = await frame.composer.boundingBox();

      if (frame.sidebarScroller) {
        const accountBoxBefore = await frame.account.boundingBox();
        await moveScrollPosition(frame.sidebarScroller, 'sidebar content');
        const accountBoxAfter = await frame.account.boundingBox();
        expect(
          accountBoxAfter?.y,
          'sidebar footer should stay fixed while content scrolls'
        ).toBeCloseTo(accountBoxBefore!.y, 0);
      }
      await moveScrollPosition(frame.transcriptScroller, 'message transcript');

      const composerBoxAfter = await frame.composer.boundingBox();
      expect(composerBoxAfter?.y, 'composer should stay fixed while content scrolls').toBeCloseTo(
        composerBoxBefore!.y,
        0
      );
    }
    const geometryPath = testInfo.outputPath('product-frame-geometry.json');
    await writeFile(geometryPath, `${JSON.stringify(geometryEvidence, null, 2)}\n`, 'utf8');
    await testInfo.attach('product-frame-geometry.json', {
      path: geometryPath,
      contentType: 'application/json',
    });

    await setElectronViewport(launched.app, page, 640, 480);
    // The narrow shell auto-collapses the sidebar; reopen it so the account
    // menu (in the sidebar footer) is reachable again.
    await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'false');
    await waitForSurfaceTransition(sidebarRow);
    await main.locator('[data-shell-toggle-sidebar]').click();
    await expect(sidebarRow).toHaveAttribute('data-shell-sidebar-open', 'true');
    await waitForSurfaceTransition(sidebarRow);
    const account = page.locator('.shell-dock-user-button');
    await expectInsideViewport(page, account, 'Account button before opening Settings');
    await account.click();
    await expect(page.getByRole('menuitem', { name: /^(帮助与关于|Help & About)$/ })).toHaveCount(
      0
    );
    // The account button now opens Settings directly.
    await expect(page.getByRole('menuitem', { name: /^(设置|Settings)$/ })).toHaveCount(0);
    await expect(page.locator('[data-settings-shell]')).toBeVisible();
    await expect(page.locator('[data-settings-nav-item="general"]')).toBeVisible();
    await expect(page.locator('[data-settings-nav-group="personal"]')).toBeVisible();
    await expect(page.locator('[data-settings-nav-item="appearance"]')).toBeVisible();
    await expect(page.locator('[data-settings-nav-item="models"]')).toBeVisible();
    // The Hermes settings expose the Permissions section (settings.sections.permissions
    // is enabled and the preload carries the safety bindings).
    await expect(page.locator('[data-settings-nav-item="permissions"]')).toBeVisible();
    await expect(page.locator('[data-settings-nav-item="capabilities"]')).toHaveCount(0);
    await expect(page.locator('[data-settings-nav-item="skills-plugins"]')).toBeVisible();
    await page.locator('[data-settings-nav-item="memory-context"]').click();
    await expect(page.locator('[data-oria-core-memory-settings]')).toBeVisible();
    await expect(page.locator('[data-settings-anchor="app-data"]')).toBeVisible();
    await page.locator('[data-settings-back-button]').click();
    await expect(page.locator('[data-settings-shell]')).toHaveCount(0);

    await setElectronViewport(launched.app, page, 900, 700);
    await page.screenshot({
      path: testInfo.outputPath('compact-product-frame.png'),
      fullPage: true,
    });
    await setElectronViewport(launched.app, page, 1440, 900);
    await page.screenshot({
      path: testInfo.outputPath('wide-product-frame.png'),
      fullPage: true,
    });

    await composer.fill('crash now');
    await composer.press('Enter');
    // The ladder needs ~8s of backoff plus respawn starts before the repair
    // gate appears; give the crash section more than the default timeout.
    await expect(page.locator('[data-oria-core-runtime-repair]')).toBeVisible({ timeout: 30_000 });
    await page.getByText(/^(技术诊断详情|Technical diagnostics)$/).click();
    await expect(page.locator('[data-oria-core-repair-evidence]')).toBeVisible();
    await expect(page.locator('[data-oria-core-repair-evidence]')).toContainText(
      'ORIA_CORE_PROCESS_EXIT'
    );
  } finally {
    await launched.cleanup();
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('keeps the final session selection when history responses complete out of order', async ({}) => {
  const launched = await launchInitializedApp({
    env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    await persistFixtureSessions(page, workspace, [
      'Native fixture',
      'Race slow fixture',
      'Race fast fixture',
    ]);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');

    const sidebar = page.locator('[data-shell-sidebar]');
    const slowRow = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Race slow fixture', { exact: true }),
    });
    const fastRow = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Race fast fixture', { exact: true }),
    });
    await slowRow.locator('button').first().click();
    await fastRow.locator('button').first().click();
    await page.waitForTimeout(250);

    await expect(page.locator('[data-shell-header-title]')).toContainText('Race fast fixture');
    await expect(fastRow).toHaveAttribute('data-sidebar-thread-active', 'true');
    await expect(slowRow).toHaveAttribute('data-sidebar-thread-active', 'false');

    await fastRow.click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: /^(归档对话|Archive thread|Archive conversation)$/i })
      .click();
    await expect(fastRow).toHaveCount(0);
    await expect(page.locator('[data-shell-header-title]')).toContainText('Race slow fixture');
    await expect(slowRow).toHaveAttribute('data-sidebar-thread-active', 'true');
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('keeps a newly persisted live session active after archiving another durable row', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Native fixture', 'Delete target fixture']);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');

    const sidebar = page.locator('[data-shell-sidebar]');
    const projectRow = sidebar.locator('[data-sidebar-project-row]').first();
    await projectRow.hover();
    await projectRow
      .getByRole('button', { name: /^(在此项目中新建对话|New chat in this project)$/u })
      .click();
    const composer = page.locator('[data-composer-input]');
    await expect(composer).toBeEnabled();
    await composer.fill('persist new session');
    await composer.press('Enter');
    await expect(page.getByText('Hermes fixture reply', { exact: true })).toBeVisible();

    const target = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Delete target fixture', { exact: true }),
    });
    await target.hover();
    await target.getByRole('button', { name: /^(对话操作|Thread actions)$/ }).press('Enter');
    await page.getByRole('menuitem', { name: /^(归档对话|Archive thread)$/ }).click();
    await expect(target).toHaveCount(0);

    const activeRow = sidebar.locator(
      '[data-sidebar-thread-row][data-sidebar-thread-active="true"]'
    );
    await expect(activeRow).toHaveCount(1);
    await expect(activeRow).toContainText('Hermes fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Hermes fixture');
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('keeps a user selection made while current-session archiving is pending', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, [
      'Archive current fixture',
      'Automatic successor fixture',
      'User choice fixture',
    ]);
    await page.reload();
    await openSeededThread(page, 'Archive current fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Archive current fixture'
    );

    await page.locator('[data-sidebar-thread-active="true"]').first().click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: /^(归档对话|Archive thread|Archive conversation)$/i })
      .click();
    const userChoice = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('User choice fixture', { exact: true }),
    });
    await userChoice.locator('button').first().click();

    await expect(page.locator('[data-shell-header-title]')).toContainText('User choice fixture');
    await page.waitForTimeout(350);
    await expect(page.locator('[data-shell-header-title]')).toContainText('User choice fixture');
    await expect(userChoice).toHaveAttribute('data-sidebar-thread-active', 'true');
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('does not commit hydration for a session archived while its history is pending', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Native fixture', 'Delete hydrate fixture']);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');

    const sidebar = page.locator('[data-shell-sidebar]');
    const target = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Delete hydrate fixture', { exact: true }),
    });
    await target.locator('button').first().click();
    await target.hover();
    await target.getByRole('button', { name: /^(对话操作|Thread actions)$/ }).click();
    await page.getByRole('menuitem', { name: /^(归档对话|Archive thread)$/ }).click();
    await expect(target).toHaveCount(0);
    await page.waitForTimeout(1100);

    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    await expect(
      sidebar.locator('[data-sidebar-thread-row][data-sidebar-thread-active="true"]')
    ).toContainText('Native fixture');
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('keeps a first-prompt-accepted conversation when initial history hydration fails', async ({}, testInfo) => {
  const closeCountPath = testInfo.outputPath('accepted-hydration-close-count.txt');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'create-hydrate-error',
      FAKE_ORIA_CORE_CLOSE_COUNT_FILE: closeCountPath,
    },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Native fixture']);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    const beforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);
    const beforeDurableIds = await authoritativeDurableSessionIds(page);

    const sidebar = page.locator('[data-shell-sidebar]');
    const projectRow = sidebar.locator('[data-sidebar-project-row]').first();
    await clickProjectNewConversationAction(projectRow);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );

    const firstPrompt = 'accepted prompt survives hydration failure';
    const composer = page.locator('[data-composer-input]');
    await composer.fill(firstPrompt);
    await composer.press('Enter');
    const acceptedSessionId = await expectOneAcceptedSession(page, beforeAuthoritativeIds);
    // Accepted first turns now render from the live stream. Explicitly exercise
    // the failing history read through the same IPC used by a later hydration.
    await expect(
      page.evaluate((id) => window.electronAPI.oriaCore.getHistory(id), acceptedSessionId)
    ).rejects.toThrow(/fixture create hydrate failure/);
    await expect(sidebarSessionRow(page, acceptedSessionId)).toHaveCount(1);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      acceptedSessionId
    );
    await expect(page.locator('[data-message-role="user"]')).toContainText(firstPrompt);
    await expect
      .poll(async () => {
        const current = await authoritativeDurableSessionIds(page);
        return current.filter((sessionId) => !beforeDurableIds.includes(sessionId));
      })
      .toHaveLength(1);
    expect(Number(await readFile(closeCountPath, 'utf8'))).toBe(1);
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('does not let a delayed create response replace a later user selection', async ({}, testInfo) => {
  const closeCountPath = testInfo.outputPath('close-request-count.txt');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'create-response-delay',
      FAKE_ORIA_CORE_CLOSE_COUNT_FILE: closeCountPath,
    },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Native fixture', 'User choice fixture']);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    const beforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);

    const sidebar = page.locator('[data-shell-sidebar]');
    const projectRow = sidebar.locator('[data-sidebar-project-row]').first();
    const userChoice = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('User choice fixture', { exact: true }),
    });
    await clickProjectNewConversationAction(projectRow);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );
    const abandonedPrompt = 'delayed create must not replace the later user selection';
    await page.locator('[data-composer-input]').fill(abandonedPrompt);
    await page.locator('[data-composer-input]').press('Enter');
    await userChoice.locator('button').first().click();
    await expect.poll(async () => Number(await readFile(closeCountPath, 'utf8'))).toBe(3);

    await expect(page.locator('[data-shell-header-title]')).toContainText('User choice fixture');
    await expect(userChoice).toHaveAttribute('data-sidebar-thread-active', 'true');
    await expect.poll(() => authoritativeSidebarSessionIds(page)).toEqual(beforeAuthoritativeIds);
    await expect(
      sidebar.locator('[data-sidebar-thread-row]').filter({
        has: page.getByText(abandonedPrompt, { exact: true }),
      })
    ).toHaveCount(0);
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('does not let a delayed first-prompt rollback clear a later user selection', async ({}, testInfo) => {
  const closeRequestCountPath = testInfo.outputPath('rollback-close-request-count.txt');
  const closeCompleteCountPath = testInfo.outputPath('rollback-close-complete-count.txt');
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'create-submit-error-rollback-delay',
      FAKE_ORIA_CORE_CLOSE_COUNT_FILE: closeRequestCountPath,
      FAKE_ORIA_CORE_CLOSE_COMPLETE_COUNT_FILE: closeCompleteCountPath,
    },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Native fixture', 'User choice fixture']);
    await page.reload();
    await openSeededThread(page, 'Native fixture');
    await expect(page.locator('[data-shell-header-title]')).toContainText('Native fixture');
    const beforeAuthoritativeIds = await authoritativeSidebarSessionIds(page);

    const sidebar = page.locator('[data-shell-sidebar]');
    const projectRow = sidebar.locator('[data-sidebar-project-row]').first();
    const userChoice = sidebar.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('User choice fixture', { exact: true }),
    });
    await clickProjectNewConversationAction(projectRow);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );
    const rejectedPrompt = 'first prompt rollback must not clear the later selection';
    await page.locator('[data-composer-input]').fill(rejectedPrompt);
    await page.locator('[data-composer-input]').press('Enter');
    await expect.poll(async () => Number(await readFile(closeRequestCountPath, 'utf8'))).toBe(3);
    await userChoice.locator('button').first().click();
    await expect.poll(async () => Number(await readFile(closeCompleteCountPath, 'utf8'))).toBe(3);

    await expect(page.locator('[data-shell-header-title]')).toContainText('User choice fixture');
    await expect(userChoice).toHaveAttribute('data-sidebar-thread-active', 'true');
    await expect(page.locator('[data-oria-shell-error]')).toHaveCount(0);
    await expect.poll(() => authoritativeSidebarSessionIds(page)).toEqual(beforeAuthoritativeIds);
    await expect(
      sidebar.locator('[data-sidebar-thread-row]').filter({
        has: page.getByText(rejectedPrompt, { exact: true }),
      })
    ).toHaveCount(0);
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('keeps a user click ahead of a pending automatic initial hydration', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await persistFixtureSessions(page, workspace, ['Init slow fixture', 'User choice fixture']);
    await page.reload();
    const userChoice = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('User choice fixture', { exact: true }),
    });
    await userChoice.locator('button').first().click();
    await page.waitForTimeout(350);

    await expect(page.locator('[data-shell-header-title]')).toContainText('User choice fixture');
    await expect(userChoice).toHaveAttribute('data-sidebar-thread-active', 'true');
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('persists Hermes session metadata, exports JSON, and reuses its dedicated window', async ({}, testInfo) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  const exportPath = testInfo.outputPath('oria-core-session-export.json');
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await page.evaluate(async (cwd) => {
      const created = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'project',
        projectId: cwd,
        cwd,
        title: 'Advanced actions fixture',
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: created.sessionId,
        text: '[structured-activity] multi-tool',
      });
      await window.electronAPI.oriaCore.closeSession(created.sessionId);
    }, workspace);
    await page.reload();

    const durableId = await page.evaluate(async () => {
      const sessions = await window.electronAPI.oriaCore.listSessions();
      return sessions.find((session) => session.title === 'Advanced actions fixture')?.sessionId;
    });
    expect(durableId).toBeTruthy();
    let row = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Advanced actions fixture', { exact: true }),
    });
    await row.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^(Rename|重命名)$/u }).click();
    const renameInput = page.getByRole('textbox', { name: /^(Rename|重命名)$/u });
    await expect(renameInput).toHaveValue('Advanced actions fixture');
    await renameInput.fill('Renamed & pinned fixture');
    await renameInput.press('Enter');
    row = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Renamed & pinned fixture', { exact: true }),
    });
    await expect(row.first()).toBeVisible();

    await row.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /(Pin|固定|置顶)/ }).click();
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const sessions = await window.electronAPI.oriaCore.listSessions();
          return sessions.find((session) => session.sessionId === id)?.pinned;
        }, durableId)
      )
      .toBe(true);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(row.first()).toBeVisible();

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => localStorage.setItem('copied-deep-link', text),
        },
      });
    });
    await row.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^(Copy|复制)$/u }).hover();
    const copyLinkItem = page.getByRole('menuitem', {
      name: /^(Copy deeplink|复制链接)$/,
    });
    await expect(copyLinkItem).toBeVisible();
    await copyLinkItem.click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('copied-deep-link')))
      .toBe(`oria://threads/${encodeURIComponent(durableId!)}`);

    await launched.app.evaluate(async ({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, exportPath);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await row.first().getByRole('button').first().click();
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Renamed & pinned fixture'
    );
    await page.locator('[data-shell-header-actions-trigger]').click();
    await page.getByRole('menuitem', { name: /^(导出对话|Export thread)$/ }).click();
    await expect
      .poll(async () => {
        try {
          return JSON.parse(await readFile(exportPath, 'utf8')).schemaVersion;
        } catch {
          return null;
        }
      })
      .toBe(1);
    const exported = JSON.parse(await readFile(exportPath, 'utf8'));
    expect(exported).toMatchObject({
      schemaVersion: 1,
      session: { id: durableId, title: 'Renamed & pinned fixture', pinned: true },
    });
    expect(exported.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'tool',
          toolId: 'fixture-test',
          toolArgs: { command: 'npm test' },
        }),
      ])
    );

    const newWindow = launched.app.waitForEvent('window');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await row.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^(Open in new window|在新窗口中打开)$/ }).click();
    const threadWindow = await newWindow;
    await threadWindow.waitForLoadState('domcontentloaded');
    expect(new URL(threadWindow.url()).searchParams.get('sessionId')).toBe(durableId);
    await expect(threadWindow.locator('[data-shell-header-title]')).toContainText(
      'Renamed & pinned fixture',
      { timeout: 15000 }
    );
    const countBefore = launched.app.windows().length;
    await page.evaluate((id) => window.electronAPI.openThreadWindow?.(id!), durableId);
    await page.waitForTimeout(100);
    expect(launched.app.windows()).toHaveLength(countBefore);

    await page.evaluate(async (cwd) => {
      const created = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'project',
        projectId: cwd,
        cwd,
        title: 'Deep link source fixture',
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: created.sessionId,
        text: 'persist deep link source',
      });
      await window.electronAPI.oriaCore.closeSession(created.sessionId);
    }, workspace);
    await page.reload();
    const sourceRow = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Deep link source fixture', { exact: true }),
    });
    await sourceRow.first().getByRole('button').first().click();
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Deep link source fixture'
    );
    await launched.app.evaluate(
      ({ app }, url) => app.emit('open-url', { preventDefault() {} } as never, url),
      `newcc://threads/${encodeURIComponent(durableId!)}`
    );
    await expect(page).toHaveURL(new RegExp(`sessionId=${encodeURIComponent(durableId!)}`));
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Renamed & pinned fixture'
    );

    const countBeforeMissing = await page.evaluate(
      async () => (await window.electronAPI.oriaCore.listSessions()).length
    );
    await launched.app.evaluate(
      ({ app }, url) => app.emit('open-url', { preventDefault() {} } as never, url),
      'oria://threads/missing-deep-link-fixture'
    );
    const missing = page.locator('[data-oria-shell-error]');
    await expect(missing).toContainText(
      /此对话暂不可用，请重新打开。|This conversation is no longer available\. Open it again\./u
    );
    await expect(missing).not.toContainText(
      /missing-deep-link-fixture|Error invoking|session not found/iu
    );
    await expect(missing.getByRole('button', { name: /^(重试|Retry)$/u })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.electronAPI.oriaCore.listSessions()).length)
      )
      .toBe(countBeforeMissing);
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('archives selected Hermes sessions and manages them from Settings', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await page.evaluate(async (cwd) => {
      for (const title of ['Native fixture', 'Batch remove one', 'Batch remove two']) {
        const created = await window.electronAPI.oriaCore.createSession({
          workspaceKind: 'project',
          projectId: cwd,
          cwd,
          title,
        });
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: created.sessionId,
          text: 'persist fixture',
        });
        await window.electronAPI.oriaCore.closeSession(created.sessionId);
      }
    }, workspace);
    await page.reload();

    const chatsSection = page.locator('[data-sidebar-section="chats"]');
    await chatsSection.hover();
    await chatsSection.locator('button[aria-label]').last().click();
    await page.locator('[data-conversation-management-start]').click();
    await expect(page.locator('[data-conversation-management-toolbar]')).toBeVisible();
    await page.getByRole('checkbox', { name: /Native fixture/ }).click();
    await page.getByRole('checkbox', { name: /Batch remove one/ }).click();
    await expect(page.locator('[data-conversation-management-selected-count]')).toHaveText('2');
    await page.locator('[data-conversation-management-archive]').click();

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Native fixture' })
    ).toHaveCount(0);
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Batch remove one' })
    ).toHaveCount(0);
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Batch remove two' })
    ).toBeVisible();

    await page.locator('.shell-dock-user-button:visible').click();
    await page.locator('[data-settings-nav-item="archived-chats"]').click();
    const settings = page.locator('[data-settings-shell]');
    await expect(settings.locator('[data-settings-nav-item="archived-chats"]')).toHaveAttribute(
      'aria-current',
      'page'
    );
    await expect(settings.locator('[data-archived-conversation-manager]')).toBeVisible();
    await expect(settings.getByText('Native fixture', { exact: true })).toBeVisible();
    await expect(settings.getByText('Batch remove one', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /(?:恢复|Restore) Native fixture/ }).click();
    await expect(settings.getByText('Native fixture', { exact: true })).toHaveCount(0);
    await page
      .getByRole('button', {
        name: /(?:永久删除全部|Permanently delete everything) Batch remove one/,
      })
      .click();
    const permanentDeleteDialog = page.getByRole('alertdialog');
    await permanentDeleteDialog
      .getByRole('button', { name: /(?:永久删除全部|Permanently delete everything)/ })
      .click();
    await expect(settings.getByText('Batch remove one', { exact: true })).toHaveCount(0);

    await page.locator('[data-settings-back-button]').click();
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Native fixture' })
    ).toBeVisible();
    await page.reload();
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Native fixture' })
    ).toBeVisible();
    await expect(
      page.locator('[data-sidebar-thread-row]').filter({ hasText: 'Batch remove one' })
    ).toHaveCount(0);
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('reviews, retains, purges, and continues a Hermes semantic archive', async ({}) => {
  const launched = await launchInitializedApp({ env: { NEW_CC_RUNTIME_AUTHORITY: 'oriaCore' } });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await page.evaluate(async (cwd) => {
      const created = await window.electronAPI.oriaCore.createSession({
        workspaceKind: 'project',
        projectId: cwd,
        cwd,
        title: 'Semantic fixture task',
      });
      await window.electronAPI.oriaCore.submitPrompt({
        sessionId: created.sessionId,
        text: 'persist fixture',
      });
      await window.electronAPI.oriaCore.setSessionArchived(created.sessionId, true);
    }, workspace);
    await page.reload();

    await page.locator('.shell-dock-user-button:visible').click();
    await page.locator('[data-settings-nav-item="archived-chats"]').click();
    const settings = page.locator('[data-settings-shell]');
    await expect(settings.locator('[data-settings-nav-item="archived-chats"]')).toHaveAttribute(
      'aria-current',
      'page'
    );
    await expect(settings.locator('[data-archived-conversation-manager]')).toBeVisible();
    await setElectronViewport(launched.app, page, 720, 650);
    await expect(settings.getByText('Semantic fixture task', { exact: true })).toBeVisible();

    await settings.getByRole('button', { name: /(?:精炼并清理|Refine and clean up)/ }).click();
    const review = settings.locator('[data-semantic-archive-review]');
    await expect(review).toBeVisible();
    await expect(review).toContainText(
      /(?:不能逐字还原原对话|cannot reproduce the original chat word for word)/
    );
    await expect(review).toContainText('Hermes fixture semantic archive');
    await expect(review).toContainText('12');

    await review.getByRole('button', { name: /(?:接受档案|Accept archive)/ }).click();
    await expect(settings).toContainText(/(?:原文保留至|Original retained until)/);
    await review
      .getByRole('button', { name: /(?:永久保留原文|Keep original indefinitely)/ })
      .click();
    await expect(settings).toContainText(/(?:原文永久保留|Original retained indefinitely)/);
    await review.getByRole('button', { name: /(?:恢复 30 天清理|Resume 30-day cleanup)/ }).click();

    await review.getByRole('button', { name: /(?:立即清理原文|Purge original now)/ }).click();
    const purgeDialog = page.getByRole('alertdialog');
    await purgeDialog.getByRole('button', { name: /(?:立即清理原文|Purge original now)/ }).click();
    await expect(settings).toContainText(/(?:仅语义档案|Semantic archive only)/);
    expect(await settings.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      false
    );

    await settings
      .getByRole('button', { name: /(?:从档案继续|Continue from archive)/ })
      .first()
      .click();
    await expect(settings).toHaveCount(0);
    await expect(page.locator('[data-shell-header-title]')).toContainText(
      'Semantic fixture task — from archive'
    );
    const sidebar = page.locator('[data-shell-sidebar-row]');
    if ((await sidebar.getAttribute('data-shell-sidebar-open')) === 'false')
      await page.locator('[data-shell-toggle-sidebar]').click();
    await expect(
      page
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: 'Semantic fixture task — from archive' })
    ).toBeVisible();
  } finally {
    await launched.cleanup();
  }
});

// Playwright's trace transform requires the fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test('manages selected Hermes semantic archives through visible Settings UI', async ({}, testInfo) => {
  const statePath = testInfo.outputPath('semantic-archive-batch-state.json');
  const fixtureProfile = 'batch-profile';
  const launched = await launchInitializedApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
      NEW_CC_E2E_ORIA_CORE_PROJECT_PROFILE: fixtureProfile,
    },
  });
  try {
    const page = launched.page;
    const workspace = path.resolve(__dirname, '../..');
    await mkdir(path.join(launched.userDataDir, 'oria-core', 'profiles', fixtureProfile), {
      recursive: true,
    });
    await page.evaluate(
      async ({ cwd, namedProfile }) => {
        for (const input of [
          { title: 'Batch archive alpha', profile: null },
          { title: 'Batch archive beta', profile: namedProfile },
          { title: 'Batch archive failure', profile: namedProfile },
        ]) {
          const created = await window.electronAPI.oriaCore.createSession({
            workspaceKind: 'project',
            projectId: cwd,
            cwd,
            title: input.title,
            ...(input.profile ? { profile: input.profile } : {}),
          });
          await window.electronAPI.oriaCore.submitPrompt({
            sessionId: created.sessionId,
            text: 'persist fixture',
          });
          await window.electronAPI.oriaCore.setSessionArchived(created.sessionId, true);
        }
      },
      { cwd: workspace, namedProfile: fixtureProfile }
    );
    await page.reload();

    const openArchivedSettings = async () => {
      await page.locator('.shell-dock-user-button:visible').click();
      await page.locator('[data-settings-nav-item="archived-chats"]').click();
      const settings = page.locator('[data-settings-shell]');
      await expect(settings).toBeVisible();
      await expect(settings.locator('[data-settings-nav-item="archived-chats"]')).toHaveAttribute(
        'aria-current',
        'page'
      );
      await expect(settings.locator('[data-archived-conversation-manager]')).toBeVisible();
      return settings;
    };
    let settingsOverlay = await openArchivedSettings();
    const search = settingsOverlay.getByRole('searchbox', {
      name: /(?:搜索已归档对话|Search archived chats)/,
    });

    await search.fill('Batch archive alpha');
    await expect(settingsOverlay.getByText('Batch archive alpha', { exact: true })).toBeVisible();
    await expect(settingsOverlay.getByText('Batch archive beta', { exact: true })).toHaveCount(0);
    await search.fill('');

    await settingsOverlay
      .getByRole('button', { name: /(?:管理已归档对话|Manage archived chats)/ })
      .click();
    await settingsOverlay
      .getByRole('button', { name: /(?:选择当前可见项|Select visible)/ })
      .click();
    await expect(settingsOverlay.getByTestId('archived-management-selected-count')).toContainText(
      '3'
    );
    await settingsOverlay.getByRole('button', { name: /(?:精炼所选对话|Refine selected)/ }).click();

    const alphaRow = archivedSessionRow(settingsOverlay, 'Batch archive alpha');
    const betaRow = archivedSessionRow(settingsOverlay, 'Batch archive beta');
    const failureRow = archivedSessionRow(settingsOverlay, 'Batch archive failure');
    await expect(alphaRow).toContainText(/(?:有效预览|Valid preview)/);
    await expect(betaRow).toContainText(/(?:有效预览|Valid preview)/);
    await expect(failureRow).toContainText('fixture batch semantic archive failure');
    await settingsOverlay
      .getByRole('button', { name: /(?:接受全部有效档案|Accept all valid archives)/ })
      .click();

    await expect
      .poll(async () => {
        const rawState = await readFile(statePath, 'utf8');
        type SemanticArchiveFixtureState = {
          sessions: Array<{
            session_id: string;
            title: string;
            profile: string | null;
            semanticArchive?: {
              archive_id: string;
              logical_session_id: string;
              source_session_ids: string[];
            } | null;
          }>;
        };
        let state: SemanticArchiveFixtureState;
        try {
          state = JSON.parse(rawState) as SemanticArchiveFixtureState;
        } catch {
          return [];
        }
        return state.sessions
          .filter((session) => session.semanticArchive)
          .map((session) => ({
            title: session.title,
            profile: session.profile,
            archiveId: session.semanticArchive!.archive_id,
            logicalSessionId: session.semanticArchive!.logical_session_id,
            sourceSessionIds: session.semanticArchive!.source_session_ids,
            storedSessionId: session.session_id,
          }))
          .sort((left, right) => left.title.localeCompare(right.title));
      })
      .toEqual([
        expect.objectContaining({
          title: 'Batch archive alpha',
          profile: null,
          logicalSessionId: expect.any(String),
          sourceSessionIds: [expect.any(String)],
        }),
        expect.objectContaining({
          title: 'Batch archive beta',
          profile: fixtureProfile,
          logicalSessionId: expect.any(String),
          sourceSessionIds: [expect.any(String)],
        }),
      ]);
    const committedState = JSON.parse(await readFile(statePath, 'utf8')) as {
      sessions: Array<{
        session_id: string;
        title: string;
        semanticArchive?: {
          archive_id: string;
          logical_session_id: string;
          source_session_ids: string[];
        } | null;
      }>;
    };
    const committed = committedState.sessions.filter((session) => session.semanticArchive);
    expect(new Set(committed.map((session) => session.semanticArchive!.archive_id)).size).toBe(2);
    for (const session of committed) {
      expect(session.semanticArchive).toMatchObject({
        logical_session_id: session.session_id,
        source_session_ids: [session.session_id],
      });
    }
    expect(
      Object.keys(committedState).filter((key) => key.toLowerCase().includes('topic'))
    ).toEqual([]);
    expect(committedState.sessions.some((session) => 'topicArchive' in session)).toBe(false);

    await page.reload();
    settingsOverlay = await openArchivedSettings();
    const archiveSearch = settingsOverlay.getByRole('searchbox', {
      name: /(?:搜索已归档对话|Search archived chats)/,
    });
    await archiveSearch.fill('runtime and persistence authority');
    await expect(settingsOverlay.getByText('Batch archive alpha', { exact: true })).toBeVisible();
    await expect(settingsOverlay.getByText('Batch archive beta', { exact: true })).toBeVisible();
    await expect(settingsOverlay.getByText('Batch archive failure', { exact: true })).toHaveCount(
      0
    );
    await archiveSearch.fill('');

    await settingsOverlay
      .getByRole('button', { name: /(?:管理已归档对话|Manage archived chats)/ })
      .click();
    for (const title of ['Batch archive alpha', 'Batch archive beta']) {
      await settingsOverlay.getByRole('checkbox', { name: new RegExp(title) }).check();
    }
    await settingsOverlay
      .getByRole('button', { name: /(?:永久保留原文|Keep original indefinitely)/ })
      .click();
    await expect(alphaRow).toContainText(/(?:原文永久保留|Original retained indefinitely)/);
    await expect(betaRow).toContainText(/(?:原文永久保留|Original retained indefinitely)/);
    await settingsOverlay
      .getByRole('button', { name: /(?:恢复 30 天清理|Resume 30-day cleanup)/ })
      .click();
    await expect(alphaRow).toContainText(/(?:原文保留至|Original retained until)/);
    await expect(betaRow).toContainText(/(?:原文保留至|Original retained until)/);

    await settingsOverlay.getByRole('button', { name: /(?:清除选择|Clear selection)/ }).click();
    await settingsOverlay.getByRole('checkbox', { name: /Batch archive alpha/ }).check();
    await settingsOverlay
      .getByRole('button', { name: /(?:立即清理原文|Purge original now)/ })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /(?:立即清理原文|Purge original now)/ })
      .click();
    await expect(alphaRow).toContainText(/(?:仅语义档案|Semantic archive only)/);
    await expect(betaRow).toContainText(/(?:原文保留至|Original retained until)/);

    await page.reload();
    settingsOverlay = await openArchivedSettings();
    const reloadedAlpha = archivedSessionRow(settingsOverlay, 'Batch archive alpha');
    const reloadedBeta = archivedSessionRow(settingsOverlay, 'Batch archive beta');
    await expect(reloadedAlpha).toContainText(/(?:仅语义档案|Semantic archive only)/);
    await expect(reloadedBeta).toContainText(/(?:原文保留至|Original retained until)/);
    const reloadedState = JSON.parse(await readFile(statePath, 'utf8')) as {
      sessions: Array<{
        title: string;
        semanticArchive?: { state: string; source_purged_at: number | null } | null;
      }>;
    };
    expect(
      reloadedState.sessions.find((session) => session.title === 'Batch archive alpha')
    ).toEqual(
      expect.objectContaining({
        semanticArchive: expect.objectContaining({
          state: 'semantic_only',
          source_purged_at: expect.any(Number),
        }),
      })
    );
    expect(
      reloadedState.sessions.find((session) => session.title === 'Batch archive beta')
    ).toEqual(
      expect.objectContaining({
        semanticArchive: expect.objectContaining({ state: 'committed', source_purged_at: null }),
      })
    );

    await settingsOverlay
      .getByRole('button', { name: /(?:管理已归档对话|Manage archived chats)/ })
      .click();
    await settingsOverlay.getByRole('checkbox', { name: /Batch archive alpha/ }).check();
    await settingsOverlay.getByRole('checkbox', { name: /Batch archive failure/ }).check();
    await settingsOverlay
      .getByRole('button', { name: /(?:永久删除所选对话|Permanently delete selected)/ })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /(?:永久删除所选对话|Permanently delete selected)/ })
      .click();
    await expect(settingsOverlay.getByText('Batch archive alpha', { exact: true })).toHaveCount(0);
    const retainedFailure = archivedSessionRow(settingsOverlay, 'Batch archive failure');
    await expect(retainedFailure).toBeVisible();
    await expect(retainedFailure).toContainText('fixture batch permanent delete failure');

    const finalState = JSON.parse(await readFile(statePath, 'utf8')) as {
      sessions: Array<{
        archived: boolean;
        title: string;
        semanticArchive?: {
          state: string;
          source_purged_at: number | null;
          source_session_ids: string[];
        } | null;
      }>;
    };
    expect(finalState.sessions.find((session) => session.title === 'Batch archive alpha')).toBe(
      undefined
    );
    expect(
      finalState.sessions.find((session) => session.title === 'Batch archive failure')
    ).toEqual(expect.objectContaining({ archived: true, semanticArchive: null }));
    expect(finalState.sessions.find((session) => session.title === 'Batch archive beta')).toEqual(
      expect.objectContaining({
        archived: true,
        semanticArchive: expect.objectContaining({
          state: 'committed',
          source_purged_at: null,
          source_session_ids: [expect.any(String)],
        }),
      })
    );
    expect(Object.keys(finalState).filter((key) => key.toLowerCase().includes('topic'))).toEqual(
      []
    );
    expect(finalState.sessions.some((session) => 'topicArchive' in session)).toBe(false);
  } finally {
    await launched.cleanup();
  }
});
