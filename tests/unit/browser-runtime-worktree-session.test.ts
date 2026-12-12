import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

afterEach(() => {
  vi.unstubAllGlobals();
});

function installBrowserStorage(search = '') {
  const values = new Map<string, string>();
  vi.stubGlobal('window', {
    location: { search },
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
    setTimeout,
  });
}

describe('browser runtime worktree session parity', () => {
  it('always provides chat config in the browser mock runtime', async () => {
    installBrowserStorage();
    let api = createMockApi(readState());
    await expect(api.oriaCore.getChatConfig({ profile: null })).resolves.toEqual({
      profile: null,
      values: {
        personality: '',
        timezone: '',
        showReasoning: true,
        imageInputMode: 'auto',
      },
    });

    installBrowserStorage('?mockOriaCore=1');
    api = createMockApi(readState());
    await expect(api.oriaCore.getChatConfig({ profile: null })).resolves.toEqual({
      profile: null,
      values: {
        personality: '',
        timezone: '',
        showReasoning: true,
        imageInputMode: 'auto',
      },
    });
    await expect(
      api.oriaCore.saveChatConfig({ profile: null, patch: { personality: 'Concise' } })
    ).resolves.toMatchObject({
      ok: true,
      values: { personality: 'Concise' },
    });
  });

  it('accepts only strict public Profile clone sources in the browser mock', async () => {
    installBrowserStorage();
    const api = createMockApi(readState());

    for (const input of [
      { name: 'blank', cloneSource: { kind: 'none' } },
      { name: 'from-default', cloneSource: { kind: 'profile', profile: null } },
      { name: 'from-work', cloneSource: { kind: 'profile', profile: 'work' } },
    ] as const) {
      await expect(api.oriaCore.createProfile(input)).resolves.toMatchObject({
        name: input.name,
        profile: input.name,
      });
    }

    for (const input of [
      { name: 'default', cloneSource: { kind: 'none' } },
      { name: ' work ', cloneSource: { kind: 'none' } },
      { name: 'copy', cloneSource: { kind: 'profile', profile: 'default' } },
      { name: 'copy', cloneSource: { kind: 'profile', profile: ' work ' } },
      { name: 'copy', cloneSource: { kind: 'profile', profile: 'Work' } },
      { name: 'copy', cloneSource: { kind: 'profile' } },
      { name: 'copy', cloneSource: { kind: 'none', profile: null } },
      {
        name: 'copy',
        cloneSource: { kind: 'profile', profile: null, unexpected: true },
      },
      { name: 'copy', cloneFrom: null },
      { name: 'copy', cloneSource: null },
      { name: 'copy', cloneSource: {} },
      { name: 'copy', cloneSource: { kind: 'none' }, unexpected: true },
    ]) {
      await expect(api.oriaCore.createProfile(input as never)).rejects.toThrow(
        /invalid Profile create input/i
      );
    }
  });

  it('keeps mock Hermes project upserts within the public project-ref shape', async () => {
    installBrowserStorage();
    const api = createMockApi(readState());

    await expect(
      api.oriaCore.upsertProjectPath({ path: '/repo', profile: null, name: 'Repo' })
    ).resolves.toEqual({ id: '/repo', path: '/repo', profile: null, isAuto: false });
  });

  it('returns project cwd only for project-scoped mock Hermes sessions', async () => {
    installBrowserStorage();
    const api = createMockApi(readState());

    await expect(
      api.oriaCore.createSession({ workspaceKind: 'project', cwd: '/repo/project' })
    ).resolves.toMatchObject({ workspaceKind: 'project', cwd: '/repo/project' });
    await expect(
      api.oriaCore.createSession({ workspaceKind: 'projectless' })
    ).resolves.toMatchObject({
      workspaceKind: 'projectless',
      cwd: null,
    });
  });

  it('round-trips root ownership while a subagent inherits only the workspace root', async () => {
    installBrowserStorage();
    const state = readState();
    const api = createMockApi(state);
    const database = api.database!;
    const worktree = api.worktree!;

    await database.createProject({
      id: 'project-worktree',
      name: 'Worktree project',
      rootPath: '/repo',
    });
    const begun = await worktree.beginCreate({
      projectId: 'project-worktree',
      baseRef: 'HEAD',
      branchName: 'newcc/test-browser-runtime',
    });
    expect(begun).toMatchObject({ ok: true });
    expect(begun.creationId).toBeTruthy();
    expect(begun.binding).toBeTruthy();
    const binding = begun.binding!;

    await expect(
      database.createSession({
        id: 'root-task',
        title: 'Root task',
        description: '',
        mode: 'code',
        projectId: 'project-worktree',
        workspaceRoot: binding.worktreeRoot,
        workspaceKind: 'project',
        worktreeBindingId: binding.id,
        kind: 'root',
      })
    ).resolves.toBe(true);
    await expect(
      worktree.finalizeCreate({ creationId: begun.creationId!, sessionId: 'root-task' })
    ).resolves.toMatchObject({ ok: true, sessionId: 'root-task' });

    await expect(
      database.createSession({
        id: 'subagent-child',
        title: 'Child task',
        description: '',
        mode: 'code',
        projectId: 'project-worktree',
        workspaceRoot: binding.worktreeRoot,
        workspaceKind: 'project',
        kind: 'subagent',
        parentSessionId: 'root-task',
      })
    ).resolves.toBe(true);

    await expect(database.getSessionById('root-task')).resolves.toMatchObject({
      workspace_kind: 'project',
      workspace_root: binding.worktreeRoot,
      worktree_binding_id: binding.id,
      session_kind: 'root',
    });
    await expect(database.getSessionById('subagent-child')).resolves.toMatchObject({
      workspace_kind: 'project',
      workspace_root: binding.worktreeRoot,
      worktree_binding_id: null,
      session_kind: 'subagent',
      parent_session_id: 'root-task',
    });
  });
});
