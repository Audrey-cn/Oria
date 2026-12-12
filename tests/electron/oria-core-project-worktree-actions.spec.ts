import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { launchInitializedApp } from './electron-launch';

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return stdout.trim();
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function projectRow(page: Page, name: string): Promise<Locator> {
  const row = page.locator('[data-sidebar-project-row]').filter({
    has: page.getByText(name, { exact: true }),
  });
  await expect(row).toHaveCount(1);
  return row;
}

async function openProjectAction(page: Page, row: Locator, action: RegExp): Promise<void> {
  const menu = row.getByRole('button', { name: /^(Project actions|项目操作)$/ });
  await menu.focus();
  await menu.click();
  await page.getByRole('menuitem', { name: action }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
}

async function installPicker(app: ElectronApplication, selectedPath: string): Promise<void> {
  await app.evaluate(({ dialog }, value) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
  }, selectedPath);
}

async function installFolderMarker(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const state = globalThis as unknown as { __newCcProjectFolderOpens?: string[] };
    state.__newCcProjectFolderOpens = [];
    shell.openPath = async (value: string) => {
      state.__newCcProjectFolderOpens!.push(value);
      return '';
    };
  });
}

async function openedFolders(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(
    () =>
      (globalThis as unknown as { __newCcProjectFolderOpens?: string[] })
        .__newCcProjectFolderOpens ?? []
  );
}

async function addVisibleProject(page: Page): Promise<void> {
  const section = page.locator('[data-sidebar-section="projects"]');
  await section.hover();
  await section.getByRole('button', { name: /^(Add project folder|添加项目文件夹)$/ }).click();
  await page
    .getByRole('button', { name: /^(Choose local project folder|选择本地项目文件夹)$/ })
    .click();
}

async function deleteManagedTask(page: Page, taskRow: Locator): Promise<void> {
  await taskRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^(Delete thread|删除对话)$/ }).click();
  await page.getByRole('button', { name: /^(Delete task|删除任务)$/ }).click();
}

// Playwright's trace transform requires object destructuring for the fixture argument.
// eslint-disable-next-line no-empty-pattern
test('runs visible Hermes project and managed-worktree actions without crossing lifecycles', async ({}) => {
  // This lifecycle includes five isolated launches and two real Git worktrees.
  test.setTimeout(120_000);
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'new-cc-project-actions-'));
  const realRepoRoot = path.join(fixtureRoot, 'fixture-repo-real');
  const repoRoot = path.join(fixtureRoot, 'fixture-repo-alias');
  const realZeroSessionRoot = path.join(fixtureRoot, 'zero-session-project-real');
  const zeroSessionRoot = path.join(fixtureRoot, 'zero-session-project-alias');
  const statePath = path.join(fixtureRoot, 'gateway-state.json');
  const userDataDir = path.join(fixtureRoot, 'user-data');
  const fixtureProfile = 'fixture-profile';
  await mkdir(realRepoRoot, { recursive: true });
  await mkdir(realZeroSessionRoot, { recursive: true });
  await mkdir(userDataDir, { recursive: true });
  await symlink(realRepoRoot, repoRoot);
  await symlink(realZeroSessionRoot, zeroSessionRoot);
  await git(realRepoRoot, 'init');
  await git(realRepoRoot, 'config', 'user.email', 'fixture@example.invalid');
  await git(realRepoRoot, 'config', 'user.name', 'New CC fixture');
  await writeFile(path.join(realRepoRoot, 'fixture.txt'), 'fixture\n', 'utf8');
  await git(realRepoRoot, 'add', 'fixture.txt');
  await git(realRepoRoot, 'commit', '-m', 'fixture baseline');
  const canonicalRepoRoot = await realpath(repoRoot);
  const canonicalZeroSessionRoot = await realpath(zeroSessionRoot);

  const env = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_MODE: 'project-worktree-actions',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: statePath,
    NEW_CC_E2E_ORIA_CORE_PROJECT_REPO_ROOT: repoRoot,
    NEW_CC_E2E_ORIA_CORE_ZERO_SESSION_PROJECT_ROOT: zeroSessionRoot,
    NEW_CC_E2E_ORIA_CORE_PROJECT_PROFILE: fixtureProfile,
  };
  let launched = await launchInitializedApp({ env, userDataDir });
  try {
    // Provision the named profile inside the initialized, isolated runtime home.
    await mkdir(path.join(userDataDir, 'oria-core', 'profiles', fixtureProfile), {
      recursive: true,
    });
    let { page } = launched;
    await expect(page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    const routedSessions = await page.evaluate(async (profile) => {
      const [launch, named, unrelated] = await Promise.all([
        window.electronAPI.oriaCore.listSessions({ archived: 'exclude' }),
        window.electronAPI.oriaCore.listSessions({ archived: 'exclude', profile }),
        window.electronAPI.oriaCore.listSessions({ archived: 'exclude', profile: 'unrelated' }),
      ]);
      return {
        launch: launch.map((session) => session.storedSessionId),
        named: named.map((session) => session.storedSessionId),
        unrelated: unrelated.map((session) => session.storedSessionId),
      };
    }, fixtureProfile);
    expect(routedSessions).toEqual({
      launch: ['fixture-stored-root', 'fixture-stored-named'],
      named: ['fixture-stored-named'],
      unrelated: [],
    });

    const registryPath = path.join(userDataDir, 'managed-worktrees', 'registry.json');
    const registryBindingFor = async (profile: string | null) => {
      const bindings = JSON.parse(await readFile(registryPath, 'utf8')).bindings;
      // `?? null` so an absent binding is polled as missing instead of
      // satisfying `.not.toBeNull()` with an undefined value.
      return (
        bindings.find(
          (candidate: { owner?: { profile?: string | null } }) =>
            candidate.owner?.profile === profile
        ) ?? null
      );
    };

    // The same-root project bindings merge into one logical row whose
    // representative is the named-profile binding (both roots tie on
    // last-active and the non-auto binding wins), so a worktree task created
    // here is owned by the fixture-profile binding.
    const namedProject = await projectRow(page, 'Named profile project');
    await openProjectAction(
      page,
      namedProject,
      /^(New task in worktree|在新 Worktree 中创建任务)$/
    );
    let namedBinding: Awaited<ReturnType<typeof registryBindingFor>> = null;
    await expect
      .poll(async () => {
        try {
          namedBinding = (await registryBindingFor(fixtureProfile)) ?? null;
        } catch {
          namedBinding = null;
        }
        return namedBinding;
      })
      .not.toBeNull();
    expect(namedBinding!.repoRoot).toBe(canonicalRepoRoot);
    expect(namedBinding!.project).toEqual({
      profile: fixtureProfile,
      projectId: 'p_fixture_named',
    });
    const namedManagedSession = JSON.parse(await readFile(statePath, 'utf8')).sessions.find(
      (session: { session_id: string }) =>
        session.session_id === namedBinding!.owner.storedSessionId
    );
    expect(namedManagedSession).toMatchObject({
      session_id: namedBinding!.owner.storedSessionId,
      cwd: namedBinding!.worktreeRoot,
      profile: fixtureProfile,
    });
    const namedTaskRow = page.locator('[data-sidebar-thread-row]').filter({
      has: page.getByText('Hermes fixture', { exact: true }),
    });
    await expect(namedTaskRow).toHaveCount(1);
    await expect(namedTaskRow.locator('[data-sidebar-worktree-badge]')).toBeVisible();
    await expect(namedTaskRow).toHaveAttribute('data-sidebar-thread-active', 'true');

    await installPicker(launched.app, zeroSessionRoot);
    await addVisibleProject(page);
    await expect(await projectRow(page, 'Zero session project')).toBeVisible();

    await openProjectAction(page, namedProject, /^(Rename project|重命名项目)$/);
    const rename = page.getByRole('textbox', { name: /^(Rename project|重命名项目)$/ });
    await rename.fill('Durable project name');
    await rename.press('Enter');
    await expect(await projectRow(page, 'Durable project name')).toBeVisible();

    await launched.cleanup();
    launched = await launchInitializedApp({ env, userDataDir });
    page = launched.page;
    const durableProject = await projectRow(page, 'Durable project name');
    await installFolderMarker(launched.app);
    await openProjectAction(
      page,
      durableProject,
      /^(Open project files|Open project folder|打开项目文件|打开项目文件夹)$/
    );
    await expect.poll(() => openedFolders(launched.app)).toEqual([canonicalRepoRoot]);

    const activeConversationBeforeTerminal = await page
      .locator('[data-oria-core-chat-shell]')
      .getAttribute('data-oria-core-active-session-id');
    const zeroProject = await projectRow(page, 'Zero session project');
    await openProjectAction(page, zeroProject, /^(Open terminal here|在此处打开终端)$/);
    const workspace = page.locator('[data-oria-core-desktop-workspace]');
    await expect(workspace).toBeVisible();
    await workspace.locator('[data-oria-core-new-terminal]').click();
    // Once the PTY connects, the fallback command box is replaced by xterm.
    const terminal = workspace.locator('[data-terminal-view]:not([data-terminal-loading])');
    const input = terminal.locator('.xterm-helper-textarea');
    await input.focus();
    await input.pressSequentially('pwd -P');
    await input.press('Enter');
    await expect(terminal.locator('.xterm-rows')).toContainText(canonicalZeroSessionRoot);
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      activeConversationBeforeTerminal!
    );

    await openProjectAction(
      page,
      durableProject,
      /^(New task in worktree|在新 Worktree 中创建任务)$/
    );
    // Select only the newly activated task with a managed binding.
    const taskRow = page
      .locator('[data-sidebar-thread-row][data-sidebar-thread-active="true"]')
      .filter({ has: page.locator('[data-sidebar-worktree-badge]') });
    await expect(taskRow).toHaveCount(1);
    await expect(taskRow).toHaveAttribute('data-sidebar-thread-active', 'true');

    let binding: Awaited<ReturnType<typeof registryBindingFor>> = null;
    await expect
      .poll(async () => {
        try {
          binding = (await registryBindingFor(null)) ?? null;
        } catch {
          binding = null;
        }
        return binding;
      })
      .not.toBeNull();
    expect(binding!.repoRoot).toBe(canonicalRepoRoot);
    expect(binding!.branch).toMatch(/^oria\/task-[a-f0-9]{8}$/);
    expect(await git(binding!.worktreeRoot, 'rev-parse', '--show-toplevel')).toBe(
      binding!.worktreeRoot
    );
    expect(
      await git(binding!.worktreeRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    ).toBe(path.join(canonicalRepoRoot, '.git'));
    expect(binding!.owner).toEqual({
      profile: null,
      storedSessionId: expect.stringMatching(/^fake-stored-/),
    });
    expect(binding!.project).toEqual({
      profile: null,
      projectId: expect.stringMatching(/^p_fixture_promoted_/),
    });
    const managedSession = JSON.parse(await readFile(statePath, 'utf8')).sessions.find(
      (session: { session_id: string }) => session.session_id === binding!.owner.storedSessionId
    );
    expect(managedSession).toMatchObject({
      session_id: binding!.owner.storedSessionId,
      cwd: binding!.worktreeRoot,
      profile: binding!.owner.profile,
    });

    const conversationCount = JSON.parse(await readFile(statePath, 'utf8')).sessions.length;
    await openProjectAction(
      page,
      await projectRow(page, 'Durable project name'),
      /^(Remove project|移除项目)$/
    );
    const removeDialog = page.getByRole('alertdialog');
    await expect(removeDialog).toContainText(/files|\u6587\u4ef6/i);
    await expect(removeDialog).toContainText(/conversations|\u5bf9\u8bdd/i);
    await expect(removeDialog).toContainText(/branches|\u5206\u652f/i);
    await expect(removeDialog).toContainText(/worktrees/i);
    await removeDialog.getByRole('button', { name: /^(Remove project|移除项目)$/ }).click();
    await expect(page.getByText('Durable project name', { exact: true })).toHaveCount(0);
    expect(await exists(repoRoot)).toBe(true);
    expect(await exists(binding.worktreeRoot)).toBe(true);
    expect(await git(repoRoot, 'show-ref', '--verify', `refs/heads/${binding.branch}`)).not.toBe(
      ''
    );
    expect(JSON.parse(await readFile(statePath, 'utf8')).sessions).toHaveLength(conversationCount);

    await installPicker(launched.app, repoRoot);
    await addVisibleProject(page);
    // A picker selection creates only a draft. Cancel it, then restore the
    // removed project explicitly from its surviving original conversation.
    await expect(page.locator('[data-oria-core-workspace-trigger]')).toContainText(
      'fixture-repo-alias'
    );
    await page.locator('[data-composer-cancel-draft]').click();
    await expect(taskRow).toHaveCount(1);
    const recovered = page
      .locator('[data-sidebar-project-row]')
      .filter({ hasText: 'fixture-repo-alias' });
    const restore = recovered.getByRole('button', { name: /^(重新添加项目|Re-add project)$/u });
    await restore.focus();
    await restore.press('Enter');
    await expect(await projectRow(page, 'Durable project name')).toBeVisible();
    // The composer's workspace context chip also carries the project label (the
    // active worktree-task session belongs to this project), so scope the
    // duplicate check to the sidebar project rows.
    await expect(
      page.locator('[data-sidebar-project-row]').getByText('Durable project name', { exact: true })
    ).toHaveCount(1);

    const activeSessionId = await page
      .locator('[data-oria-core-chat-shell]')
      .getAttribute('data-oria-core-active-session-id');
    await page.evaluate(
      async ({ sessionId }) => {
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: sessionId!,
          text: '[worktree-fixture] stay active',
        });
      },
      { sessionId: activeSessionId }
    );
    await deleteManagedTask(page, taskRow);
    await expect(page.locator('[data-oria-shell-error]')).toContainText(/task-active/i);
    expect(await exists(binding.worktreeRoot)).toBe(true);

    await expect(
      page.getByRole('alertdialog').getByRole('button', { name: /^(Cancel|取消)$/ })
    ).toBeEnabled();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^(Cancel|取消)$/ })
      .click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.locator('[data-composer-action="stop"]').click();
    await expect(page.locator('[data-composer-action="stop"]')).toHaveCount(0);
    await writeFile(path.join(binding.worktreeRoot, 'dirty.txt'), 'dirty\n', 'utf8');
    await deleteManagedTask(page, taskRow);
    await expect(page.locator('[data-oria-shell-error]')).toContainText(/dirty/i);
    expect(await exists(binding.worktreeRoot)).toBe(true);

    await expect(
      page.getByRole('alertdialog').getByRole('button', { name: /^(Cancel|取消)$/ })
    ).toBeEnabled();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^(Cancel|取消)$/ })
      .click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await rm(path.join(binding.worktreeRoot, 'dirty.txt'));

    await launched.cleanup();
    launched = await launchInitializedApp({ env, userDataDir });
    page = launched.page;
    // The inactive default-profile task is listed by its durable stored ID.
    // The named-profile task is tested separately through its scoped link.
    const inactiveTaskRow = page
      .locator(
        `[data-sidebar-thread-row][data-sidebar-session-id="${binding!.owner.storedSessionId}"]`
      )
      .filter({ has: page.locator('[data-sidebar-worktree-badge]') });
    await expect(inactiveTaskRow).toHaveCount(1);
    await expect(inactiveTaskRow).toHaveAttribute('data-sidebar-thread-active', 'false');
    const relaunchedBinding = await registryBindingFor(null);
    expect(relaunchedBinding.owner).toEqual(binding.owner);
    const relaunchedManagedSession = JSON.parse(await readFile(statePath, 'utf8')).sessions.find(
      (session: { session_id: string }) =>
        session.session_id === relaunchedBinding.owner.storedSessionId
    );
    expect(relaunchedManagedSession).toMatchObject({
      session_id: binding.owner.storedSessionId,
      cwd: binding.worktreeRoot,
      profile: binding.owner.profile,
    });
    await deleteManagedTask(page, inactiveTaskRow);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(inactiveTaskRow).toHaveCount(0);
    expect(await exists(binding.worktreeRoot)).toBe(false);
    expect(JSON.parse(await readFile(registryPath, 'utf8')).bindings).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ owner: binding.owner })])
    );
    expect(JSON.parse(await readFile(statePath, 'utf8')).sessions).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ session_id: binding.owner.storedSessionId }),
      ])
    );
    expect(await git(repoRoot, 'show-ref', '--verify', `refs/heads/${binding.branch}`)).not.toBe(
      ''
    );

    // Named profile sessions are intentionally absent from an idle workbench.
    // The authorized deep link restores the named task and its managed binding.
    const namedId = async (target: Page) =>
      target.evaluate(
        async ({ profile, storedId }) => {
          const listed = await window.electronAPI.oriaCore.listSessions({ profile });
          return listed.find((session) => session.storedSessionId === storedId)?.sessionId;
        },
        { profile: fixtureProfile, storedId: namedBinding!.owner.storedSessionId }
      );
    const activateNamedTask = async (target: Page) => {
      const id = await namedId(target);
      expect(id).toBe(`oria-core-profile:${fixtureProfile}:${namedBinding!.owner.storedSessionId}`);
      const url = new URL(target.url());
      url.searchParams.set('sessionId', id!);
      await target.goto(url.toString());
      const row = target.locator(`[data-sidebar-thread-row][data-sidebar-session-id="${id}"]`);
      await expect(row).toHaveCount(1);
      await expect(row.locator('[data-sidebar-worktree-badge]')).toBeVisible();
      await expect(row).toHaveAttribute('data-sidebar-thread-active', 'true');
      return row;
    };
    await activateNamedTask(page);

    await launched.cleanup();
    launched = await launchInitializedApp({ env, userDataDir });
    page = launched.page;
    const relaunchedNamedTaskRow = await activateNamedTask(page);
    await relaunchedNamedTaskRow.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: /^(Delete thread|删除对话)$/ })).toBeEnabled();
    await page.keyboard.press('Escape');

    await launched.cleanup();
    launched = await launchInitializedApp({ env, userDataDir });
    page = launched.page;
    const id = await namedId(page);
    expect(id).toBeTruthy();
    await expect(page.locator('[data-oria-core-chat-shell]')).toHaveAttribute(
      'data-oria-core-active-session-id',
      ''
    );
    await expect(
      page.locator(`[data-sidebar-thread-row][data-sidebar-session-id="${id}"]`)
    ).toHaveCount(0);
    // Delete through the same authorized binding API while the owner is inactive.
    const deleted = await page.evaluate(
      ({ sessionId, bindingId }) =>
        window.electronAPI.worktree!.oriaCore!.delete({ sessionId, bindingId }),
      { sessionId: id!, bindingId: namedBinding!.id }
    );
    expect(deleted).toMatchObject({ ok: true });
    expect(await namedId(page)).toBeUndefined();
    expect(await registryBindingFor(fixtureProfile)).toBeNull();
    expect(
      await git(repoRoot, 'show-ref', '--verify', `refs/heads/${namedBinding!.branch}`)
    ).not.toBe('');
    expect(await exists(namedBinding.worktreeRoot)).toBe(false);
  } finally {
    await launched.cleanup();
    await execFileAsync('git', ['-C', realRepoRoot, 'worktree', 'prune']).catch(() => undefined);
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('project PTY survives renderer reload and retains only an interruption after restart', async () => {
  test.setTimeout(90_000);
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-project-terminal-')));
  const userDataDir = path.join(root, 'desktop');
  const workspace = path.join(root, 'project');
  const other = path.join(root, 'other');
  const env = {
    NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
    NEW_CC_E2E_ORIA_CORE_MODE: 'project-worktree-actions',
    NEW_CC_E2E_ORIA_CORE_STATE_PATH: path.join(root, 'state.json'),
    NEW_CC_E2E_ORIA_CORE_ZERO_SESSION_PROJECT_ROOT: workspace,
    NEW_CC_E2E_ORIA_CORE_PROJECT_REPO_ROOT: other,
  };
  const project = { id: 'p_fixture_zero', path: workspace, profile: null, isAuto: false };
  const unrelated = { id: other, path: other, profile: null, isAuto: true };
  let desktop: Awaited<ReturnType<typeof launchInitializedApp>> | undefined;
  const reconnect = (target = project) =>
    desktop!.page.evaluate(
      async (projectRef) =>
        (await window.electronAPI.terminal!.reconnectProject({ project: projectRef })).sessions,
      target
    );
  const output = async () =>
    (await reconnect())
      .flatMap((session) =>
        session.events.flatMap((event) => (event.kind === 'data' ? [event.data] : []))
      )
      .join('');
  try {
    await Promise.all([mkdir(workspace), mkdir(other), mkdir(userDataDir)]);
    desktop = await launchInitializedApp({ env, userDataDir });
    await expect(desktop.page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    const pty = await desktop.page.evaluate(
      (projectRef) => window.electronAPI.terminal!.createProject({ project: projectRef }),
      project
    );
    expect(pty.cwd).toBe(workspace);
    const write = (marker: string) => {
      // Split the marker so that shell input echo cannot satisfy the output assertion.
      const command =
        process.platform === 'win32'
          ? `[Console]::WriteLine('project-' + '${marker}')\r`
          : `printf 'project-%s\\n' '${marker}'\r`;
      return desktop!.page.evaluate(
        ({ id, data }) => window.electronAPI.terminal!.write(id, data),
        { id: pty.sessionId, data: command }
      );
    };
    expect(await write('before-reload')).toMatchObject({ ok: true });
    await expect.poll(output).toContain('project-before-reload');
    await desktop.page.reload();
    await expect(desktop.page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    expect(await reconnect(unrelated)).toEqual([]);
    expect(await reconnect()).toMatchObject([
      { sessionId: pty.sessionId, status: 'running', cwd: workspace },
    ]);
    expect(await output()).toContain('project-before-reload');
    expect(await write('after-reload')).toMatchObject({ ok: true });
    await expect.poll(output).toContain('project-after-reload');

    await desktop.cleanup();
    desktop = undefined;
    desktop = await launchInitializedApp({ env, userDataDir });
    await expect(desktop.page.locator('[data-oria-core-chat-shell]')).toBeVisible();
    expect(await reconnect(unrelated)).toEqual([]);
    expect(await reconnect()).toMatchObject([
      { sessionId: pty.sessionId, status: 'exited', cwd: workspace },
    ]);
    const restored = await output();
    expect(restored).toMatch(/interrupted.*restart/i);
    expect(restored).not.toContain('project-before-reload');
    expect(restored).not.toContain('project-after-reload');
    expect(await write('stale')).toMatchObject({ ok: false, error: 'Terminal session not found.' });
  } finally {
    try {
      await desktop?.cleanup();
    } finally {
      await rm(root, { force: true, recursive: true, maxRetries: 10, retryDelay: 250 });
    }
  }
});
