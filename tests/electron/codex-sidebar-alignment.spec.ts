import { completeOriaCoreFirstRun } from './oria-core-first-run';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { launchElectronApp } from './electron-launch';

function project(index: number, root: string, profile: string | null = null) {
  const suffix = String(index).padStart(2, '0');
  return {
    id: `sidebar-project-${profile ?? 'default'}-${suffix}`,
    path: root,
    label: profile ? `${profile} Sidebar Project ${suffix}` : `Sidebar Project ${suffix}`,
    profile,
    is_auto: false,
    visible: true,
  };
}

function session(input: {
  id: string;
  title: string;
  updatedAt: string;
  root?: string;
  profile?: string | null;
  pinned?: boolean;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: { profile: string | null; stored_session_id: string };
  handoffOrdinal?: number;
}) {
  return {
    session_id: input.id,
    title: input.title,
    cwd: input.root ?? null,
    workspace_kind: input.root ? 'project' : 'projectless',
    profile: input.profile ?? null,
    updated_at: input.updatedAt,
    archived: false,
    pinned: input.pinned ?? false,
    messages: [{ role: 'assistant', content: `${input.title} history remains durable.` }],
    semanticArchive: null,
    ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
    ...(input.handoffId ? { handoff_id: input.handoffId } : {}),
    ...(input.handoffFrom ? { handoff_from: input.handoffFrom } : {}),
    ...(input.handoffOrdinal !== undefined ? { handoff_ordinal: input.handoffOrdinal } : {}),
  };
}

function committedWorkflow(root: string) {
  return {
    handoff_id: 'sidebar-handoff-1',
    workflow_id: 'sidebar-workflow-1',
    source: { profile: null, stored_session_id: 'sidebar-workflow-root' },
    target_profile: 'compliance',
    target: { profile: 'compliance', stored_session_id: 'sidebar-workflow-target' },
    handoff_ordinal: 1,
    package_json: {
      schema_version: 1,
      objective: 'Preserve one pinned workflow row',
      original_request: 'Verify sidebar workflow exclusivity',
      facts: [],
      decisions: [],
      completed: [],
      remaining: [],
      risks: [],
      workspace: root,
      attachments: [],
    },
    package_hash: 'sidebar-package-hash',
    source_revision: 'sidebar-source-revision',
    title: 'Pinned profile workflow',
    status: 'committed',
    error: null,
    prepared_at: 1_786_492_800,
    committing_at: 1_786_492_801,
    committed_at: 1_786_492_802,
    cancelled_at: null,
    recovery_required_at: null,
    archived: false,
    source_tombstone_title: null,
  };
}

async function writeSidebarState(
  statePath: string,
  roots: string[],
  options: { projectTreeResponses?: string[]; empty?: boolean; withSessions?: boolean } = {}
) {
  const projects = options.empty
    ? []
    : [
        ...roots.map((root, index) => project(index + 1, root)),
        ...(options.withSessions === false
          ? []
          : [project(1, path.join(roots[0], '.'), 'compliance')]),
      ];
  const sessions =
    options.empty || options.withSessions === false
      ? []
      : [
          session({
            id: 'sidebar-pinned-projectless',
            title: 'Pinned projectless acceptance',
            updatedAt: '2026-08-20T12:00:00.000Z',
            pinned: true,
          }),
          session({
            id: 'sidebar-pinned-project',
            title: 'Pinned project acceptance',
            updatedAt: '2026-08-20T11:00:00.000Z',
            root: roots[0],
            pinned: true,
          }),
          session({
            id: 'sidebar-recent',
            title: 'Recent projectless acceptance',
            updatedAt: '2026-08-20T10:00:00.000Z',
          }),
          session({
            id: 'sidebar-project-session',
            title: 'Persisted project acceptance',
            updatedAt: '2026-08-20T09:00:00.000Z',
            root: roots[0],
          }),
          session({
            id: 'sidebar-queued',
            title: 'Queued projectless acceptance',
            updatedAt: '2026-08-20T08:45:00.000Z',
          }),
          session({
            id: 'sidebar-compliance-session',
            title: 'Compliance same-root acceptance',
            updatedAt: '2026-08-20T08:40:00.000Z',
            root: path.join(roots[0], '.'),
            profile: 'compliance',
          }),
          session({
            id: 'sidebar-workflow-root',
            title: 'Pinned workflow source',
            updatedAt: '2026-08-20T08:00:00.000Z',
            root: roots[0],
            pinned: true,
            workflowId: 'sidebar-workflow-1',
          }),
          session({
            id: 'sidebar-workflow-target',
            title: 'Pinned workflow target',
            updatedAt: '2026-08-20T08:30:00.000Z',
            root: roots[0],
            profile: 'compliance',
            workflowId: 'sidebar-workflow-1',
            handoffId: 'sidebar-handoff-1',
            handoffFrom: { profile: null, stored_session_id: 'sidebar-workflow-root' },
            handoffOrdinal: 1,
          }),
        ];
  await writeFile(
    statePath,
    `${JSON.stringify({
      nextSession: 20,
      projects,
      sessions,
      profileHandoffs:
        options.empty || options.withSessions === false ? [] : [committedWorkflow(roots[0] ?? '')],
      profileHandoffTombstones: [],
      profileHandoffCrashEvents: [],
      profileHandoffWorkflowArchives: {},
      queueControllers:
        options.empty || options.withSessions === false
          ? []
          : [
              {
                profile: null,
                stored_session_id: 'sidebar-queued',
                state: 'paused-by-stop',
                pause_reason: 'user-paused',
                revision: 1,
                items: [
                  {
                    queue_item_id: 'sidebar-queued-item',
                    position: 0,
                    text: 'Queued fixture turn',
                    status: 'queued',
                    dispatch_token: null,
                    turn_id: null,
                    created_at: 1_776_492_800,
                    updated_at: 1_776_492_801,
                  },
                ],
              },
            ],
      ...(options.projectTreeResponses
        ? { projectTreeResponses: options.projectTreeResponses }
        : {}),
    })}\n`,
    'utf8'
  );
}

async function startCronFixture() {
  const token = 'sidebar-electron-rest-token';
  const requests: Array<{ method: string; path: string; token: string | undefined }> = [];
  let job = {
    id: 'sidebar-electron-automation',
    name: 'Electron nightly automation',
    prompt: 'Verify the Sidebar Task 7 journey',
    schedule: { kind: 'cron', expr: '0 2 * * *', display: 'Daily at 02:00' },
    schedule_display: 'Daily at 02:00',
    enabled: true,
    deliver: 'local',
    model: null,
    provider: null,
    last_run_at: '2026-08-20T12:00:00.000Z',
    last_error: null,
    next_run_at: '2026-08-21T02:00:00.000Z',
    state: 'running',
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    requests.push({
      method: request.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      token: request.headers['x-oria-core-session-token'] as string | undefined,
    });
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET' && url.pathname === '/api/cron/jobs') {
      response.end(JSON.stringify([job]));
      return;
    }
    if (
      request.method === 'POST' &&
      url.pathname === '/api/cron/jobs/sidebar-electron-automation/pause'
    ) {
      job = { ...job, enabled: false, state: 'paused' };
      response.end(JSON.stringify(job));
      return;
    }
    response.statusCode = 404;
    response.end(
      JSON.stringify({ detail: `Unhandled fixture route: ${request.method} ${url.pathname}` })
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    token,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function showSidebar(page: Page) {
  await completeOriaCoreFirstRun(page);
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  const row = page.locator('[data-shell-sidebar-row]');
  if ((await row.getAttribute('data-shell-sidebar-open')) !== 'true') {
    await page.locator('[data-shell-toggle-sidebar]').click();
  }
  await expect(row).toHaveAttribute('data-shell-sidebar-open', 'true');
  return page.locator('[data-shell-sidebar]');
}

async function projectRow(sidebar: Locator, title: string) {
  const exactTitle = new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u');
  const row = sidebar
    .locator('[data-sidebar-project-title]')
    .filter({ hasText: exactTitle })
    .locator('xpath=ancestor::*[@data-sidebar-project-row]');
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  return row;
}

// Playwright trace transformation requires a destructured fixture argument.
// eslint-disable-next-line no-empty-pattern
test('runs the Codex-aligned sidebar contract through the authoritative Hermes shell', async ({}, testInfo) => {
  const fixtureRoot = testInfo.outputPath('sidebar-acceptance');
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  const roots = Array.from({ length: 17 }, (_, index) =>
    path.join(fixtureRoot, `project-${String(index + 1).padStart(2, '0')}`)
  );
  await Promise.all([
    mkdir(userDataDir, { recursive: true }),
    ...roots.map((root) => mkdir(root, { recursive: true })),
  ]);
  await writeSidebarState(statePath, roots);
  const cron = await startCronFixture();
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'profile-handoff-workflows',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
      NEW_CC_E2E_ORIA_CORE_REST_BASE_URL: cron.baseUrl,
      NEW_CC_E2E_ORIA_CORE_REST_TOKEN: cron.token,
    },
    userDataDir,
  });
  try {
    const page = launched.page;
    const sidebar = await showSidebar(page);
    await expect(page).toHaveTitle('Oria');
    await expect(sidebar.locator('[data-sidebar-brand-row]')).toHaveCount(0);
    await expect(
      sidebar.locator('[data-shell-sidebar-topbar] [data-sidebar-search-trigger]')
    ).toBeVisible();

    const pinned = sidebar.locator('[data-sidebar-section="pinned"]').locator('..');
    const recent = sidebar.locator('[data-sidebar-section="chats"]').locator('..');
    await expect(pinned.getByText('Pinned projectless acceptance', { exact: true })).toHaveCount(1);
    await expect(pinned.getByText('Pinned project acceptance', { exact: true })).toHaveCount(1);
    await expect(pinned.getByText('Pinned profile workflow', { exact: true })).toHaveCount(1);
    await expect(sidebar.getByText('Pinned projectless acceptance', { exact: true })).toHaveCount(
      1
    );
    await expect(sidebar.getByText('Pinned project acceptance', { exact: true })).toHaveCount(1);
    await expect(sidebar.getByText('Pinned profile workflow', { exact: true })).toHaveCount(1);
    await expect(recent.getByText('Recent projectless acceptance', { exact: true })).toBeVisible();
    await expect(recent.getByText('Persisted project acceptance', { exact: true })).toHaveCount(0);
    await expect(sidebar.getByText('Persisted project acceptance', { exact: true })).toBeVisible();

    // Inactive Bot profiles are hidden from the workbench. Deep-link to the
    // named conversation so that both sessions participate in the merged row.
    await expect(sidebar.getByText('Compliance same-root acceptance', { exact: true })).toHaveCount(
      0
    );
    await mkdir(path.join(userDataDir, 'oria-core', 'profiles', 'compliance'), { recursive: true });
    const named = await page.evaluate(async () => {
      const rows = await window.electronAPI.oriaCore.listSessions({ profile: 'compliance' });
      return rows.find((row) => row.storedSessionId === 'sidebar-compliance-session')?.sessionId;
    });
    expect(named).toBeTruthy();
    const target = new URL(page.url());
    target.searchParams.set('sessionId', named!);
    await page.goto(target.toString());
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      named!
    );
    const mergedProject = await projectRow(sidebar, 'Sidebar Project 01');
    await expect(
      mergedProject.locator('..').locator('[data-sidebar-agent-badge="compliance"]')
    ).toHaveCount(1);
    await expect(
      mergedProject.locator('..').getByText('Compliance same-root acceptance', { exact: true })
    ).toBeVisible();
    await expect(
      mergedProject.locator('..').getByText('Persisted project acceptance', { exact: true })
    ).toBeVisible();
    await expect(sidebar.getByText('compliance Sidebar Project 01', { exact: true })).toHaveCount(
      0
    );

    // batch-2 \u00a72.1: the inline search view is retired; the sidebar search button
    // opens the chat-search command menu instead (single \u2318K source at the shell).
    const commandMenu = page.getByRole('dialog', {
      name: /^(Command menu|\u547d\u4ee4\u83dc\u5355)$/,
    });
    const commandInput = commandMenu.getByRole('combobox');
    const search = sidebar.getByRole('button', {
      name: /^(Search|\u641c\u7d22)$/,
    });
    const overview = page.locator('[data-session-overview-surface="docked"]');
    await expect(overview).toBeVisible();
    await search.click();
    await expect(commandMenu).toBeVisible();
    await expect(commandInput).toBeFocused();
    await commandInput.fill('acceptance');
    await expect(
      commandMenu.getByRole('option').filter({ hasText: 'Pinned projectless acceptance' })
    ).toHaveCount(1);
    await expect(
      commandMenu.getByRole('option').filter({ hasText: 'Pinned project acceptance' })
    ).toHaveCount(1);
    await expect(
      commandMenu.getByRole('option').filter({ hasText: 'Recent projectless acceptance' })
    ).toHaveCount(1);
    await expect(
      commandMenu.getByRole('option').filter({ hasText: 'Persisted project acceptance' })
    ).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(commandMenu).toHaveCount(0);
    await expect(overview).toBeVisible();
    await expect(pinned.getByText('Pinned projectless acceptance', { exact: true })).toHaveCount(1);
    await expect(pinned.getByText('Pinned project acceptance', { exact: true })).toHaveCount(1);
    await expect(pinned.getByText('Pinned profile workflow', { exact: true })).toHaveCount(1);
    await expect(recent.getByText('Recent projectless acceptance', { exact: true })).toHaveCount(1);
    await expect(recent.getByText('Persisted project acceptance', { exact: true })).toHaveCount(0);
    await expect(sidebar.getByText('Persisted project acceptance', { exact: true })).toHaveCount(1);

    await expect(sidebar.locator('[data-sidebar-project-row]')).toHaveCount(5);
    const showMore = sidebar.locator('[data-sidebar-project-show-more]');
    await showMore.focus();
    await expect(showMore).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(sidebar.locator('[data-sidebar-project-row]')).toHaveCount(17);
    await expect(showMore).toHaveCount(0);

    const firstProject = await projectRow(sidebar, 'Sidebar Project 01');
    await firstProject.click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: /^(Remove project|\u79fb\u9664\u9879\u76ee)$/ })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^(Remove project|\u79fb\u9664\u9879\u76ee)$/ })
      .click();
    // Removing the merged row removes BOTH same-root bindings (the remove
    // action mutates every project mutation ref), so each profile recovers its
    // own project group; the session items sit under the group container, not
    // the row itself.
    const recoveredRows = sidebar
      .locator('[data-sidebar-project-row]')
      .filter({ hasText: /(?=.*(?:Not added|\u672a\u6dfb\u52a0))/ });
    await expect(recoveredRows).toHaveCount(2);
    const defaultRecovered = recoveredRows.locator('..').filter({
      hasText: 'Persisted project acceptance',
    });
    const complianceRecovered = recoveredRows.locator('..').filter({
      hasText: 'Compliance same-root acceptance',
    });
    await expect(defaultRecovered).toHaveCount(1);
    await expect(complianceRecovered).toHaveCount(1);
    await expect(
      defaultRecovered.getByText('Compliance same-root acceptance', { exact: true })
    ).toHaveCount(0);
    await expect(
      complianceRecovered.getByText('Persisted project acceptance', { exact: true })
    ).toHaveCount(0);
    const restore = defaultRecovered.locator('[data-sidebar-project-row]').getByRole('button', {
      name: /^(Re-add project|\u91cd\u65b0\u6dfb\u52a0\u9879\u76ee)$/,
    });
    await restore.focus();
    await expect(restore).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(await projectRow(sidebar, 'Sidebar Project 01')).toBeVisible();
    await expect(sidebar.getByText('Persisted project acceptance', { exact: true })).toHaveCount(1);
    // The compliance binding stays removed; its session falls back into the
    // re-added null-profile row via the shared normalized root, so the
    // compliance recovered group disappears again.
    await expect(complianceRecovered).toHaveCount(0);
    await expect(
      (await projectRow(sidebar, 'Sidebar Project 01'))
        .locator('..')
        .getByText('Compliance same-root acceptance', { exact: true })
    ).toBeVisible();
    await (
      await projectRow(sidebar, 'Sidebar Project 01')
    )
      .locator('..')
      .getByText('Persisted project acceptance', { exact: true })
      .click();
    await expect(
      page.getByText('Persisted project acceptance history remains durable.', { exact: true })
    ).toBeVisible();

    // Wait for the selected thread's identity and history before sending.
    // The previous thread's composer can remain mounted during a switch.
    const submitActivity = async (title: string, sessionId: string, text: string) => {
      await sidebar.getByText(title, { exact: true }).click();
      await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
        'data-oria-core-active-session-id',
        sessionId
      );
      await expect(
        page.getByText(`${title} history remains durable.`, { exact: true })
      ).toBeVisible();
      await expect(page.locator('[data-shell-right-surface-row]')).toHaveAttribute(
        'data-session-switching',
        'false'
      );
      const composer = page.locator('[data-composer-input]');
      await expect(composer).toBeEditable();
      await composer.fill(text);
      await composer.press('Enter');
      await expect(composer).toHaveValue('');
    };
    await submitActivity(
      'Pinned projectless acceptance',
      'sidebar-pinned-projectless',
      'approval required for activity fixture'
    );
    await expect(
      sidebar
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: 'Pinned projectless acceptance' })
        .locator('[data-thread-task-status="needs-approval"]')
    ).toBeVisible();

    await submitActivity(
      'Recent projectless acceptance',
      'sidebar-recent',
      '[worktree-fixture] stay active'
    );
    await expect(page.locator('[data-composer-action="stop"]')).toBeVisible();
    // Activity is now presented on each thread. The status is a sibling
    // of the conversation button, and the queue badge includes its pause state.
    const thread = (title: string) =>
      sidebar
        .locator('[data-sidebar-thread-row]')
        .filter({ has: page.getByText(title, { exact: true }) });
    await expect(
      thread('Recent projectless acceptance').locator('[data-thread-task-status="running"]')
    ).toBeVisible();
    await expect(
      thread('Pinned projectless acceptance').locator('[data-thread-task-status="needs-approval"]')
    ).toBeVisible();
    const queued = thread('Queued projectless acceptance');
    await expect(queued.locator('[data-sidebar-turn-queue-count="1"]')).toBeVisible();
    await expect(queued.locator('[data-sidebar-turn-queue-count="1"]')).toHaveAttribute(
      'data-sidebar-turn-queue-paused',
      'true'
    );
    // Open the current automation controls from the sidebar via keyboard.
    const automations = sidebar.getByRole('button', { name: /^(Automations|自动化)$/u });
    await automations.focus();
    await automations.press('Enter');
    const automation = page
      .locator('[data-oria-core-cron-row-stack] [data-settings-row="default"]')
      .filter({ hasText: 'Electron nightly automation' });
    await expect(automation).toHaveCount(1);
    const pause = automation.getByRole('switch');
    await expect(pause).toBeChecked();
    await pause.click();
    await expect(pause).not.toBeChecked();
    await expect
      .poll(
        () =>
          cron.requests.filter(
            (request) =>
              request.method === 'POST' &&
              request.path === '/api/cron/jobs/sidebar-electron-automation/pause' &&
              request.token === cron.token
          ).length
      )
      .toBe(1);
    await page.locator('[data-settings-back-button]').click();
    await expect(sidebar).toBeVisible();
    await expect(
      thread('Recent projectless acceptance').locator('[data-thread-task-status="running"]')
    ).toBeVisible();

    await expect(sidebar.locator('[data-agent-quick-switch-trigger]')).toHaveCount(0);
    await page.locator('.shell-dock-user-button:visible').click();
    const settings = page.locator('[data-settings-shell]');
    await settings.locator('[data-settings-nav-item="models"]').click();
    // This gateway supplies the session list but no Bot model catalog.
    // Keep the actual profile attached to its thread, and fail closed here.
    await expect(settings.locator('[data-settings-tab="models"]')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(settings.locator('[data-settings-model-tab="agents"]')).toHaveCount(0);
    await expect(settings.locator('[data-oria-core-model-binding-error]')).toContainText(
      /模型设置已禁用|Model settings are disabled/u
    );
    await expect(settings.locator('[data-oria-core-model-center]')).toHaveCount(0);
    await page.locator('[data-settings-back-button]').click();
    await expect(page.locator('[data-oria-core-composer-identity]')).toHaveCount(0);
    await expect(page.locator('[data-composer-context-chip]')).toHaveCount(0);
  } finally {
    await launched.cleanup();
    await cron.close();
  }
});

// eslint-disable-next-line no-empty-pattern
test('shows loading before authoritative projects resolve', async ({}, testInfo) => {
  const statePath = testInfo.outputPath('loading-state.json');
  const root = testInfo.outputPath('loading-project');
  await mkdir(root, { recursive: true });
  await writeSidebarState(statePath, [root], {
    projectTreeResponses: ['delay'],
    withSessions: false,
  });
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'profile-handoff-workflows',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
  });
  try {
    const sidebar = await showSidebar(launched.page);
    await expect(sidebar.locator('[data-sidebar-project-list-state="loading"]')).toBeVisible();
    await expect(sidebar.locator('[data-sidebar-project-skeleton-row]')).toHaveCount(3);
    await expect(await projectRow(sidebar, 'Sidebar Project 01')).toBeVisible();
  } finally {
    await launched.cleanup();
  }
});

// eslint-disable-next-line no-empty-pattern
test('retries an authoritative project error into the empty state with a keyboard-accessible header add', async ({}, testInfo) => {
  const statePath = testInfo.outputPath('error-empty-state.json');
  await writeSidebarState(statePath, [], {
    projectTreeResponses: ['error', 'empty'],
    empty: true,
  });
  const launched = await launchElectronApp({
    env: {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'profile-handoff-workflows',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    },
  });
  try {
    const page = launched.page;
    const sidebar = await showSidebar(page);
    const error = sidebar.locator('[data-sidebar-project-list-state="error"]');
    await expect(error).toBeVisible();
    await expect(error).toContainText(/失败|failed|error|unavailable/iu);
    const retry = sidebar.locator('[data-sidebar-project-retry]');
    await retry.focus();
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    const empty = sidebar.locator('[data-sidebar-project-list-state="empty"]');
    await expect(empty).toBeVisible();
    await expect(empty.getByRole('button')).toHaveCount(0);
    const add = sidebar.getByRole('button', {
      name: /^(?:添加项目文件夹|Add project folder)$/u,
    });
    await expect(add).toBeVisible();
    await add.focus();
    await expect(add).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      sidebar.getByRole('button', { name: /^(?:选择本地项目文件夹|Choose local project folder)$/u })
    ).toBeVisible();
  } finally {
    await launched.cleanup();
  }
});
