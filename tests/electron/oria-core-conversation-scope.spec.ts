import { selectDraftProfile } from './oria-core-first-run';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { launchInitializedApp } from './electron-launch';

interface FixtureSession {
  session_id: string;
  title: string;
  cwd: string | null;
  workspace_kind: 'project' | 'projectless';
  project_id: string | null;
  profile: string | null;
}

interface FixtureState {
  rpcCalls: Array<{ method: string; params: Record<string, unknown> }>;
  projects: Array<{ id: string; path: string; profile: string | null }>;
  sessions: FixtureSession[];
  managedProjectlessWorkspaces: Array<{
    storedSessionId: string;
    work: string;
    outputs: string;
  }>;
}

async function installWorkspacePicker(app: ElectronApplication, workspacePath: string) {
  await app.evaluate(({ ipcMain }, selectedPath) => {
    ipcMain.removeHandler('filesystem:selectWorkspace');
    ipcMain.handle('filesystem:selectWorkspace', () => selectedPath);
  }, workspacePath);
}

async function showSidebar(page: Page) {
  await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
  const row = page.locator('[data-shell-sidebar-row]');
  if ((await row.getAttribute('data-shell-sidebar-open')) !== 'true') {
    await page.locator('[data-shell-toggle-sidebar]').click();
  }
  await expect(row).toHaveAttribute('data-shell-sidebar-open', 'true');
  return page.locator('[data-shell-sidebar]');
}

function conversationWithAgent(scope: Locator, profile: string) {
  return scope.locator(`[data-sidebar-thread-row]:has([data-sidebar-agent-badge="${profile}"])`);
}

async function chooseAgent(page: Page, profile: string) {
  await selectDraftProfile(page, profile);
}

async function createDraft(page: Page) {
  const sidebar = await showSidebar(page);
  await sidebar
    .locator('[data-shell-sidebar-header]')
    .getByRole('button', { name: /^(新对话|New chat)$/u })
    .click();
  await expect(page.locator('[data-oria-core-workspace-trigger]')).toBeEnabled();
  await expect(page.locator('[data-oria-core-agent-trigger]')).toHaveCount(0);
  return sidebar;
}

async function sendPrompt(page: Page, text: string) {
  const composer = page.locator('[data-composer-input]');
  await composer.fill(text);
  await composer.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Error invoking' })).toHaveCount(0);
}

// The workbench starts with a blank draft and hides unrelated named Profiles.
// Open the exact public identity through the desktop's supported session link.
async function openNamedSession(page: Page, profile: string, title: string) {
  const sessions = await page.evaluate(
    (profile) => window.electronAPI.oriaCore.listSessions({ profile }),
    profile
  );
  const matches = sessions.filter((row) => row.profile === profile && row.title === title);
  expect(matches).toHaveLength(1);
  const id = matches[0]!.sessionId;
  const link = new URL(page.url());
  link.searchParams.set('sessionId', id);
  await page.goto(link.href);
  await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
    'data-oria-core-active-session-id',
    id
  );
  await showSidebar(page);
}

async function duplicateConversation(page: Page, row: Locator) {
  await expect(row).toBeVisible();
  const reply = page.locator('[data-message-role="assistant"]').last();
  await reply.hover();
  await reply
    .getByRole('button', { name: /^(Branch into new chat|Branch to new chat|分支到新聊天)$/iu })
    .click();
}

test.describe.serial('Hermes explicit conversation scope', () => {
  // Playwright's trace transform requires the fixture argument to use object destructuring.
  // eslint-disable-next-line no-empty-pattern
  test('preserves Workspace classification and independent Agent identity across relaunch', async ({}) => {
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'new-cc-conversation-scope-'));
    const statePath = path.join(fixtureRoot, 'gateway-state.json');
    const userDataDir = path.join(fixtureRoot, 'user-data');
    const projectPath = path.join(fixtureRoot, 'selected-project');
    await Promise.all([
      mkdir(userDataDir, { recursive: true }),
      mkdir(projectPath, { recursive: true }),
    ]);
    await writeFile(
      statePath,
      `${JSON.stringify({
        nextSession: 1,
        projects: [],
        sessions: [
          {
            session_id: 'fixture-context-session',
            title: 'Attachment context evidence',
            cwd: null,
            workspace_kind: 'projectless',
            project_id: null,
            profile: null,
            updated_at: '2026-08-21T00:00:00.000Z',
            archived: false,
            pinned: false,
            messages: [{ role: 'assistant', content: 'Attachment context is durable.' }],
            handoff_context: {
              schema_version: 1,
              objective: 'Review the attached specification',
              original_request: 'Continue with evidence',
              facts: [],
              decisions: [],
              completed: [],
              remaining: ['Review attachment'],
              risks: [],
              workspace: null,
              attachments: [{ id: 'scope-evidence', filename: 'scope-evidence.pdf' }],
            },
          },
        ],
      })}\n`
    );

    const env = {
      NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
      NEW_CC_E2E_ORIA_CORE_MODE: 'agents-and-channels',
      NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    };
    let launched = await launchInitializedApp({ env, userDataDir });

    try {
      for (const name of ['research', 'work'])
        await mkdir(path.join(userDataDir, 'oria-core', 'profiles', name), { recursive: true });
      await installWorkspacePicker(launched.app, projectPath);
      let page = launched.page;
      let sidebar = await createDraft(page);

      const workspaceTrigger = page.locator('[data-oria-core-workspace-trigger]');
      await expect(workspaceTrigger).toContainText('无项目 · 最近');
      await chooseAgent(page, 'research');
      await expect(page.locator('[data-composer-context-chip]')).toContainText('research');
      await expect(page.locator('[data-composer-context-detail]')).toHaveCount(0);

      const recentTitle = 'Scope acceptance recent';
      await sendPrompt(page, recentTitle);
      const recentSection = sidebar.locator('[data-sidebar-section="chats"]').locator('..');
      const recentRow = conversationWithAgent(recentSection, 'research');
      await expect(recentRow).toBeVisible();
      await expect(recentRow.locator('[data-sidebar-agent-badge="research"]')).toBeVisible();
      await expect(
        sidebar
          .locator('[data-sidebar-project-row]')
          .locator('..')
          .filter({
            has: page.locator('[data-sidebar-agent-badge="research"]'),
          })
      ).toHaveCount(0);

      const projectTitle = 'Scope acceptance project';
      sidebar = await createDraft(page);
      await chooseAgent(page, 'work');
      await workspaceTrigger.click();
      await page.locator('[data-oria-core-add-project]').click();
      await expect(workspaceTrigger).toContainText(path.basename(projectPath));
      await expect(page.locator('[data-composer-context-chip]')).toContainText('work');
      await sendPrompt(page, projectTitle);

      const projectGroup = sidebar
        .locator('[data-sidebar-project-row]')
        .filter({ hasText: path.basename(projectPath) })
        .locator('..');
      const projectRow = conversationWithAgent(projectGroup, 'work');
      await expect(projectRow).toBeVisible();
      await expect(projectRow.locator('[data-sidebar-agent-badge="work"]')).toBeVisible();
      await expect(
        recentSection.locator('[data-sidebar-thread-row]').filter({ hasText: projectTitle })
      ).toHaveCount(0);

      const persisted = JSON.parse(await readFile(statePath, 'utf8')) as FixtureState;
      const selectedProject = persisted.projects.find(
        (project) => project.path === projectPath && project.profile === 'work'
      );
      expect(selectedProject).toBeDefined();
      expect(persisted.sessions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: recentTitle,
            cwd: null,
            workspace_kind: 'projectless',
            project_id: null,
            profile: 'research',
          }),
          expect.objectContaining({
            title: projectTitle,
            cwd: projectPath,
            workspace_kind: 'project',
            project_id: selectedProject!.id,
            profile: 'work',
          }),
        ])
      );
      expect(persisted.sessions.some((session) => session.title === 'Hermes fixture')).toBe(false);
      const recentSession = persisted.sessions.find((session) => session.title === recentTitle)!;
      const managedRecent = persisted.managedProjectlessWorkspaces.find(
        (entry) => entry.storedSessionId === recentSession.session_id
      );
      expect(managedRecent).toMatchObject({
        work: expect.stringMatching(/\/work$/),
        outputs: expect.stringMatching(/\/outputs$/),
      });
      expect(path.dirname(managedRecent!.work)).toBe(path.dirname(managedRecent!.outputs));
      await expect(stat(managedRecent!.work)).resolves.toMatchObject({});
      await expect(stat(managedRecent!.outputs)).resolves.toMatchObject({});

      await launched.cleanup();
      launched = await launchInitializedApp({ env, userDataDir });
      for (const name of ['research', 'work'])
        await mkdir(path.join(userDataDir, 'oria-core', 'profiles', name), { recursive: true });
      await installWorkspacePicker(launched.app, projectPath);
      page = launched.page;
      sidebar = await showSidebar(page);

      const relaunchedRecent = sidebar
        .locator('[data-sidebar-section="chats"]')
        .locator('..')
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: recentTitle });
      await expect(relaunchedRecent).toHaveCount(0);
      await openNamedSession(page, 'research', recentTitle);
      await expect(relaunchedRecent).toBeVisible();
      await expect(relaunchedRecent.locator('[data-sidebar-agent-badge="research"]')).toBeVisible();
      const relaunchedProjectGroup = sidebar
        .locator('[data-sidebar-project-row]')
        .filter({ hasText: path.basename(projectPath) })
        .locator('..');
      const relaunchedProject = relaunchedProjectGroup
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: projectTitle });
      await expect(relaunchedProject).toHaveCount(0);
      await openNamedSession(page, 'work', projectTitle);
      await expect(relaunchedProject).toBeVisible();
      await expect(relaunchedProject.locator('[data-sidebar-agent-badge="work"]')).toBeVisible();

      await openNamedSession(page, 'research', recentTitle);
      await expect(page.locator('[data-oria-core-workspace-trigger]')).toHaveCount(0);
      await expect(page.locator('[data-oria-core-agent-trigger]')).toHaveCount(0);
      await expect(relaunchedRecent.locator('[data-sidebar-agent-badge="research"]')).toBeVisible();
      await expect(page.locator('[data-composer-context-chip]')).toHaveCount(0);
      await expect(page.locator('[data-composer-context-detail]')).toHaveCount(0);

      const attachmentRow = sidebar
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: 'Attachment context evidence' });
      await attachmentRow.getByRole('button').first().click();
      const attachmentChip = page
        .locator('[data-composer-context-chip]')
        .filter({ hasText: 'scope-evidence.pdf' });
      await expect(attachmentChip).toBeVisible();
      await attachmentChip.click();
      await expect(page.locator('[data-composer-context-detail]')).toContainText(
        'scope-evidence.pdf'
      );

      await openNamedSession(page, 'research', recentTitle);
      await duplicateConversation(page, relaunchedRecent);
      const recentBranchTitle = `${recentTitle} (branch)`;
      const recentBranch = sidebar
        .locator('[data-sidebar-section="chats"]')
        .locator('..')
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: recentBranchTitle });
      await expect(recentBranch).toBeVisible();
      await expect(recentBranch.locator('[data-sidebar-agent-badge="research"]')).toBeVisible();
      await recentBranch.getByRole('button').first().click();
      await expect(
        page.locator('[data-message-role="user"]').filter({ hasText: recentTitle })
      ).toHaveCount(1);

      await openNamedSession(page, 'work', projectTitle);
      await duplicateConversation(page, relaunchedProject);
      const projectBranchTitle = `${projectTitle} (branch)`;
      const projectBranch = relaunchedProjectGroup
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: projectBranchTitle });
      await expect(projectBranch).toBeVisible();
      await expect(projectBranch.locator('[data-sidebar-agent-badge="work"]')).toBeVisible();
      await projectBranch.getByRole('button').first().click();
      await expect(
        page.locator('[data-message-role="user"]').filter({ hasText: projectTitle })
      ).toHaveCount(1);

      const branched = JSON.parse(await readFile(statePath, 'utf8')) as FixtureState;
      expect(
        branched.rpcCalls
          .filter((call) => call.method === 'session.branch')
          .map((call) => call.params.anchor_row_id)
      ).toEqual([2, 2]);
      expect(branched.sessions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: recentBranchTitle,
            cwd: null,
            workspace_kind: 'projectless',
            project_id: null,
            profile: 'research',
          }),
          expect.objectContaining({
            title: projectBranchTitle,
            cwd: projectPath,
            workspace_kind: 'project',
            project_id: selectedProject!.id,
            profile: 'work',
          }),
        ])
      );
      const recentBranchSession = branched.sessions.find(
        (session) => session.title === recentBranchTitle
      )!;
      const managedRecentBranch = branched.managedProjectlessWorkspaces.find(
        (entry) => entry.storedSessionId === recentBranchSession.session_id
      );
      expect(managedRecentBranch).toEqual({
        storedSessionId: recentBranchSession.session_id,
        work: managedRecent!.work,
        outputs: managedRecent!.outputs,
      });
      const publicRecentSessions = await page.evaluate(() =>
        window.electronAPI.oriaCore.listSessions({ profile: 'research' })
      );
      expect(
        publicRecentSessions.find((session) => session.title === recentBranchTitle)
      ).toMatchObject({ workspaceKind: 'projectless', projectId: null, cwd: null });

      await launched.cleanup();
      launched = await launchInitializedApp({ env, userDataDir });
      page = launched.page;
      sidebar = await showSidebar(page);
      const twiceRelaunchedRecentBranch = sidebar
        .locator('[data-sidebar-section="chats"]')
        .locator('..')
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: recentBranchTitle });
      await openNamedSession(page, 'research', recentBranchTitle);
      await expect(twiceRelaunchedRecentBranch).toBeVisible();
      await twiceRelaunchedRecentBranch.getByRole('button').first().click();
      await expect(
        page.locator('[data-message-role="user"]').filter({ hasText: recentTitle })
      ).toHaveCount(1);
      const twiceRelaunchedProjectBranch = sidebar
        .locator('[data-sidebar-project-row]')
        .filter({ hasText: path.basename(projectPath) })
        .locator('..')
        .locator('[data-sidebar-thread-row]')
        .filter({ hasText: projectBranchTitle });
      await openNamedSession(page, 'work', projectBranchTitle);
      await expect(twiceRelaunchedProjectBranch).toBeVisible();
      await twiceRelaunchedProjectBranch.getByRole('button').first().click();
      await expect(
        page.locator('[data-message-role="user"]').filter({ hasText: projectTitle })
      ).toHaveCount(1);
      const twiceRelaunched = JSON.parse(await readFile(statePath, 'utf8')) as FixtureState;
      const twiceRelaunchedManagedBranch = twiceRelaunched.managedProjectlessWorkspaces.find(
        (entry) => entry.storedSessionId === recentBranchSession.session_id
      );
      expect(twiceRelaunchedManagedBranch).toEqual(managedRecentBranch);
      const twiceRelaunchedPublicRecentSessions = await page.evaluate(() =>
        window.electronAPI.oriaCore.listSessions({ profile: 'research' })
      );
      expect(
        twiceRelaunchedPublicRecentSessions.find((session) => session.title === recentBranchTitle)
      ).toMatchObject({ workspaceKind: 'projectless', projectId: null, cwd: null });
      expect(launched.rendererErrors).toEqual([]);
    } finally {
      await launched.cleanup();
      await rm(fixtureRoot, { recursive: true, force: true });
    }

    await expect
      .poll(async () => {
        try {
          await readFile(statePath);
          return false;
        } catch {
          return true;
        }
      })
      .toBe(true);
  });
});
