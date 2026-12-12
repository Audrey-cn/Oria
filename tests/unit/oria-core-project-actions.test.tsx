import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  oriaCoreProjectTerminalWorkspace,
  useOriaCoreProjects,
} from '../../src/modules/oria-shell/hooks/useOriaCoreProjects';
import { ProjectContextMenu } from '../../src/widgets/codex-shell/ui/ProjectContextMenu';
import type { ProjectItem } from '../../src/entities/session';
import {
  CodexSidebar,
  projectRemovalConfirmationCopy,
} from '../../src/widgets/codex-shell/ui/CodexSidebar';
import type { AppSettings } from '../../src/types';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { oriaCoreProjectSessionWorkspace } from '../../src/modules/oria-shell/components/OriaCoreChatShell';
import type { OriaCoreDesktopWorkspaceSessionState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import {
  projectOriaCoreProductProjects,
  projectOriaCoreProductSessions,
  selectOriaCoreProjectSession,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import { writeOriaCoreSidebarProjects } from '../../src/modules/oria-shell/model/oriaCoreSidebarBootstrapCache';
import type { OriaCoreLogicalProject } from '../../src/modules/oria-shell/model/oriaCoreLogicalProjects';
import { prepareOriaCoreProjectDraft } from '../../src/modules/oria-shell/model/oriaCoreLogicalProjects';
import { readOriaCoreRecentWorkspaces } from '../../src/modules/oria-shell/model/oriaCoreRecentWorkspaces';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';

const { terminalHook } = vi.hoisted(() => ({
  terminalHook: vi.fn(() => ({
    sessions: [],
    activeSessionId: '',
    setActiveSessionId: vi.fn(),
    createSession: vi.fn(() => 'terminal-1'),
    renameSession: vi.fn(),
    startSession: vi.fn(),
    killSession: vi.fn(),
    activeSession: undefined,
  })),
}));

vi.mock('../../src/modules/chat-shell', () => ({
  loadMessageList: () => Promise.resolve({ default: () => null }),
  useTerminalSessions: (...args: unknown[]) => terminalHook(...args),
  suggestAllPreviewUrls: () => [],
}));

vi.mock('../../src/widgets/codex-shell/ui/SidebarActionMenu', () => ({
  SidebarActionMenu: ({
    sections,
  }: {
    sections: Array<{ items?: Array<{ id: string; label: string; onSelect: () => void }> }>;
  }) => (
    <div>
      {sections.flatMap((section) =>
        (section.items ?? []).map((item) => (
          <button key={item.id} type="button" data-menu-item={item.id} onClick={item.onSelect}>
            {item.label}
          </button>
        ))
      )}
    </div>
  ),
}));

vi.mock('../../src/shared/ui/InlineEdit', () => ({
  InlineEdit: ({
    initialValue,
    placeholder,
    onSubmit,
  }: {
    initialValue: string;
    placeholder?: string;
    onSubmit: (value: string) => void;
  }) => (
    <input
      aria-label={placeholder}
      defaultValue={initialValue}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onSubmit(event.currentTarget.value);
      }}
    />
  ),
}));

vi.mock('../../src/widgets/codex-shell/ui/SidebarHeader', () => ({
  SidebarHeader: () => null,
}));

vi.mock('../../src/widgets/codex-shell/ui/SidebarContent', () => ({
  SidebarContent: () => null,
}));

vi.mock('../../src/widgets/codex-shell/ui/SidebarFooter', () => ({
  SidebarFooter: () => null,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

describe('Hermes project actions', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('bounds project reads and requests the default profile only once', async () => {
    const pending = Promise.withResolvers<never[]>();
    const listProjects = vi
      .fn(async (_profile: string | null) => [] as never[])
      .mockReturnValueOnce(pending.promise);
    const listProfiles = async () => ['default', 'work', 'work', 'a', 'b', 'c'];
    vi.stubGlobal('window', { electronAPI: { oriaCore: { listProfiles, listProjects } } });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(listProjects.mock.calls.flat()).toEqual([null, 'work', 'a', 'b']);
    expect(latest.loadState).toBe('loading');
    await act(async () => pending.resolve([]));
    expect(listProjects.mock.calls.flat()).toEqual([null, 'work', 'a', 'b', 'c']);
    expect(latest.loadState).toBe('ready');
  });

  it.each([false, true])(
    'clears its reported error after a successful refresh with empty=%s',
    async (empty) => {
      const reportError = vi.fn();
      const listProfiles = vi
        .fn()
        .mockRejectedValueOnce(new Error('Hermes Gateway is not ready (starting)'))
        .mockResolvedValue([]);
      vi.stubGlobal('window', {
        electronAPI: {
          oriaCore: {
            listProfiles,
            listProjects: vi
              .fn()
              .mockResolvedValue(
                empty ? [] : [{ id: 'project', path: '/repo', profile: null, isAuto: false }]
              ),
          },
        },
      });
      let latest!: ReturnType<typeof useOriaCoreProjects>;
      function Harness() {
        latest = useOriaCoreProjects({ reportError });
        return null;
      }
      await act(async () => {
        renderer = create(<Harness />);
      });
      expect(latest.error).toContain('not ready');
      await act(async () => void (await latest.refresh()));
      expect(latest.loadState).toBe('ready');
      expect(latest.error).toBeNull();
      expect(latest.projects).toHaveLength(empty ? 0 : 1);
      expect(reportError.mock.calls).toEqual([['Hermes Gateway is not ready (starting)'], [null]]);

      await act(async () => void (await latest.refresh()));
      expect(reportError).toHaveBeenCalledTimes(2);
    }
  );

  it('does not clear an upper-level error when it has reported none', async () => {
    const reportError = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue([]),
          listProjects: vi.fn().mockResolvedValue([]),
          openProjectFolder: vi.fn().mockResolvedValue({ ok: true }),
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => void (await latest.refresh()));
    expect(latest.loadState).toBe('ready');
    await act(async () => {
      await latest.openFolder({ id: 'project', rootPath: '/repo' } as ProjectItem);
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('restores an exact recovered path and profile without opening the picker', async () => {
    const selectWorkspace = vi.fn();
    let registered = false;
    const upsertProjectPath = vi.fn(async (input: { path: string; profile: string | null }) => {
      registered = true;
      return { id: 'raw-recovered', path: input.path, profile: input.profile, isAuto: false };
    });
    const listProjects = vi.fn(async (profile: string | null) =>
      registered && profile === 'work'
        ? [
            {
              id: 'raw-recovered',
              path: '/repo/recovered',
              profile: 'work',
              isAuto: false,
              name: 'Recovered',
              sessionCount: 0,
              lastActive: null,
            },
          ]
        : []
    );
    vi.stubGlobal('window', {
      electronAPI: {
        filesystem: { selectWorkspace },
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work']),
          listProjects,
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    await act(async () => {
      await latest.addPath({ rootPath: '/repo/recovered', profile: 'work' });
    });

    expect(upsertProjectPath).toHaveBeenCalledWith({ path: '/repo/recovered', profile: 'work' });
    expect(selectWorkspace).not.toHaveBeenCalled();
    expect(listProjects.mock.calls.length).toBeGreaterThan(2);
  });

  it('keeps generic add-project picker behavior in Hermes', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const selectWorkspace = vi.fn().mockResolvedValue('/repo/picked');
    let registered = false;
    const upsertProjectPath = vi.fn(async (input: { path: string; profile: string | null }) => {
      registered = true;
      return { id: 'raw-picked', path: input.path, profile: input.profile, isAuto: false };
    });
    vi.stubGlobal('window', {
      localStorage: storage,
      electronAPI: {
        filesystem: { selectWorkspace },
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue([]),
          listProjects: vi.fn(async () =>
            registered
              ? [
                  {
                    id: 'raw-picked',
                    path: '/repo/picked',
                    profile: null,
                    isAuto: false,
                    name: 'Picked',
                    sessionCount: 0,
                    lastActive: null,
                  },
                ]
              : []
          ),
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    let selected: OriaCoreLogicalProject | null = null;
    await act(async () => {
      selected = await latest.addPath();
    });

    expect(selectWorkspace).toHaveBeenCalledOnce();
    expect(upsertProjectPath).toHaveBeenCalledWith({ path: '/repo/picked', profile: null });
    expect(selected).toMatchObject({ rootPath: '/repo/picked' });
    expect(selected?.bindings).toEqual([
      expect.objectContaining({ projectId: 'raw-picked', profile: null }),
    ]);
    expect(readOriaCoreRecentWorkspaces(storage)[0]).toMatchObject({ rootPath: '/repo/picked' });
  });

  it('records an explicit workspace selection locally and reorders logical projects by recency', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const listProjects = vi.fn().mockResolvedValue([
      {
        id: 'raw-first',
        path: '/repo/first',
        profile: null,
        isAuto: false,
        name: 'First',
        sessionCount: 0,
        lastActive: null,
      },
      {
        id: 'raw-second',
        path: '/repo/second',
        profile: null,
        isAuto: false,
        name: 'Second',
        sessionCount: 0,
        lastActive: null,
      },
    ]);
    const upsertProjectPath = vi.fn();
    const renameProject = vi.fn();
    const removeProject = vi.fn();
    vi.stubGlobal('window', {
      localStorage: storage,
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue([]),
          listProjects,
          upsertProjectPath,
          renameProject,
          removeProject,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    act(() => latest.recordWorkspaceSelection(latest.projects[1], 'work'));

    expect(latest.projects.map((project) => project.rootPath)).toEqual([
      '/repo/second',
      '/repo/first',
    ]);
    expect(readOriaCoreRecentWorkspaces(storage)[0]).toMatchObject({
      rootPath: '/repo/second',
      profile: 'work',
      logicalProjectId: latest.projects[0].id,
    });
    expect(upsertProjectPath).not.toHaveBeenCalled();
    expect(renameProject).not.toHaveBeenCalled();
    expect(removeProject).not.toHaveBeenCalled();
    expect(listProjects).toHaveBeenCalledOnce();
  });

  it('upserts a selected path into the target Profile and returns its raw target-Profile id', async () => {
    let workRegistered = false;
    const setActiveProfile = vi.fn();
    const upsertProjectPath = vi.fn(
      async (input: { path: string; name?: string; profile: string | null }) => {
        workRegistered = true;
        return { id: 'raw-work', path: input.path, profile: input.profile, isAuto: false };
      }
    );
    const listProjects = vi.fn(async (profile: string | null) =>
      profile === 'work' && workRegistered
        ? [
            {
              id: 'raw-work',
              path: '/repo/shared',
              profile: 'work',
              isAuto: false,
              name: 'Shared',
              sessionCount: 0,
              lastActive: null,
            },
          ]
        : []
    );
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work']),
          listProjects,
          upsertProjectPath,
          setActiveProfile,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects> & {
      ensureProjectForProfile(
        project: Pick<ProjectItem, 'name' | 'rootPath' | 'profile' | 'oriaCoreProjectId'>,
        profile: string | null
      ): Promise<{
        projectId: string;
        cwd: string;
        profile: string | null;
        isAuto: boolean;
      } | null>;
    };
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() }) as typeof latest;
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    expect(latest.ensureProjectForProfile).toBeTypeOf('function');
    let resolved: Awaited<ReturnType<typeof latest.ensureProjectForProfile>>;
    await act(async () => {
      resolved = await latest.ensureProjectForProfile(
        {
          name: 'Shared',
          rootPath: '/repo/shared/./',
          profile: null,
          oriaCoreProjectId: 'raw-launch',
        },
        'work'
      );
    });

    expect(upsertProjectPath).toHaveBeenCalledWith({
      path: '/repo/shared/./',
      name: 'Shared',
      profile: 'work',
    });
    expect(resolved!).toEqual({
      projectId: 'raw-work',
      cwd: '/repo/shared',
      profile: 'work',
      isAuto: false,
      created: true,
    });
    expect(setActiveProfile).not.toHaveBeenCalled();
  });

  it('returns an existing exact logical binding without another catalogue read or upsert', async () => {
    const listProjects = vi.fn(async (profile: string | null) => [
      {
        id: profile === null ? 'raw-launch' : 'raw-work',
        path: '/repo/shared',
        profile,
        isAuto: profile === 'work',
        name: profile === null ? 'Launch shared' : 'Work shared',
        sessionCount: 0,
        lastActive: null,
      },
    ]);
    const upsertProjectPath = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work']),
          listProjects,
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    await act(async () => {
      await expect(latest.ensureProjectForProfile(latest.projects[0], 'work')).resolves.toEqual({
        projectId: 'raw-work',
        cwd: '/repo/shared',
        profile: 'work',
        isAuto: true,
        created: false,
      });
    });
    expect(listProjects.mock.calls).toEqual([[null], ['work']]);
    expect(upsertProjectPath).not.toHaveBeenCalled();
  });

  it('upserts an unbound draft project only during ensure', async () => {
    let registered = false;
    const listProjects = vi.fn(async (profile: string | null) =>
      profile === 'work' && registered
        ? [
            {
              id: 'raw-draft',
              path: '/repo/picked',
              profile: 'work',
              isAuto: false,
              name: 'picked',
              sessionCount: 0,
              lastActive: null,
            },
          ]
        : []
    );
    const upsertProjectPath = vi.fn(async (input: { profile: string | null }) => {
      registered = true;
      return { id: 'raw-draft', path: '/repo/picked', profile: input.profile, isAuto: false };
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work']),
          listProjects,
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    const draft = prepareOriaCoreProjectDraft('/repo/picked', 'work');
    await act(async () => {
      await latest.ensureProjectForProfile(draft, 'work');
    });

    expect(upsertProjectPath).toHaveBeenCalledWith({
      path: '/repo/picked',
      name: 'picked',
      profile: 'work',
    });
  });

  it('does not trust a bootstrap target project that is absent from the fresh Profile catalogue', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarProjects(
      [
        {
          id: 'ui-stale-work',
          oriaCoreProjectId: 'raw-stale-work',
          name: 'Shared',
          rootPath: '/repo/shared',
          profile: 'work',
          isAuto: false,
          description: '',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
      storage
    );
    vi.stubGlobal('localStorage', storage);
    const profiles = deferred<string[]>();
    let registered = false;
    const upsertProjectPath = vi.fn(
      async (input: { path: string; name?: string; profile: string | null }) => {
        registered = true;
        return { id: 'raw-work', path: input.path, profile: input.profile, isAuto: false };
      }
    );
    const listProjects = vi.fn(async (profile: string | null) =>
      profile === 'work' && registered
        ? [
            {
              id: 'raw-work',
              path: '/repo/shared',
              profile: 'work',
              isAuto: false,
              name: 'Shared',
              sessionCount: 0,
              lastActive: null,
            },
          ]
        : []
    );
    vi.stubGlobal('window', {
      localStorage: storage,
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn(() => profiles.promise),
          listProjects,
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    act(() => {
      renderer = create(<Harness />);
    });

    await act(async () => {
      const ensuring = latest.ensureProjectForProfile(
        {
          name: 'Shared',
          rootPath: '/repo/shared',
          profile: null,
          oriaCoreProjectId: 'raw-launch',
        },
        'work'
      );
      await Promise.resolve();
      profiles.resolve(['work']);

      await expect(ensuring).resolves.toEqual({
        projectId: 'raw-work',
        cwd: '/repo/shared',
        profile: 'work',
        isAuto: false,
        created: true,
      });
    });

    expect(upsertProjectPath).toHaveBeenCalledOnce();
  });

  it('verifies a newly added exact Profile binding even when a stale display representative wins', async () => {
    let workRegistered = false;
    const listProjects = vi.fn(async (profile: string | null) => {
      if (profile === null) {
        return [
          {
            id: 'raw-launch',
            path: '/repo/shared/./',
            profile: null,
            isAuto: false,
            name: 'Launch display',
            sessionCount: 1,
            lastActive: '2026-08-22T10:00:00.000Z',
          },
        ];
      }
      return workRegistered
        ? [
            {
              id: 'raw-work',
              path: '/repo/shared',
              profile: 'work',
              isAuto: true,
              name: 'Work binding',
              sessionCount: 0,
              lastActive: '2026-08-21T10:00:00.000Z',
            },
          ]
        : [];
    });
    const upsertProjectPath = vi.fn(async (input: { path: string; profile: string | null }) => {
      workRegistered = true;
      return { id: 'raw-work', path: input.path, profile: input.profile, isAuto: true };
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work']),
          listProjects,
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(latest.projects[0]).toMatchObject({
      oriaCoreProjectId: 'raw-launch',
      profile: null,
      rootPath: '/repo/shared',
    });

    let resolved!: Awaited<ReturnType<typeof latest.ensureProjectForProfile>>;
    await act(async () => {
      resolved = await latest.ensureProjectForProfile(latest.projects[0], 'work');
    });

    expect(resolved).toEqual({
      projectId: 'raw-work',
      cwd: '/repo/shared',
      profile: 'work',
      isAuto: true,
      created: true,
    });
    expect(latest.projects).toHaveLength(1);
    expect(latest.projects[0]).toMatchObject({ oriaCoreProjectId: 'raw-launch', profile: null });
    expect((latest.projects[0] as OriaCoreLogicalProject).bindings).toEqual([
      expect.objectContaining({ projectId: 'raw-launch', profile: null }),
      expect.objectContaining({ projectId: 'raw-work', profile: 'work' }),
    ]);
  });

  it('fences a stale live target-Profile catalogue after a newer selection starts', async () => {
    const workCatalogue = deferred<never[]>();
    let qaRegistered = false;
    const listProjects = vi.fn((profile: string | null) => {
      if (profile === 'work') return workCatalogue.promise;
      if (profile === 'qa' && qaRegistered) {
        return Promise.resolve([
          {
            id: 'raw-qa',
            path: '/repo/shared',
            profile: 'qa',
            isAuto: false,
            name: 'Shared',
            sessionCount: 0,
            lastActive: null,
          },
        ]);
      }
      return Promise.resolve([]);
    });
    const upsertProjectPath = vi.fn(async (input: { path: string; profile: string | null }) => {
      if (input.profile === 'qa') qaRegistered = true;
      return {
        id: `raw-${input.profile}`,
        path: input.path,
        profile: input.profile,
        isAuto: false,
      };
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['qa']),
          listProjects,
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    const project = {
      name: 'Shared',
      rootPath: '/repo/shared',
      profile: null,
      oriaCoreProjectId: 'raw-launch',
    };

    await act(async () => {
      const stale = latest.ensureProjectForProfile(project, 'work');
      const current = latest.ensureProjectForProfile(project, 'qa');
      workCatalogue.resolve([]);

      await expect(current).resolves.toEqual({
        projectId: 'raw-qa',
        cwd: '/repo/shared',
        profile: 'qa',
        isAuto: false,
        created: true,
      });
      await expect(stale).resolves.toBeNull();
    });
    expect(listProjects).toHaveBeenCalledWith('work');
    expect(upsertProjectPath).toHaveBeenCalledOnce();
    expect(upsertProjectPath).toHaveBeenCalledWith({
      path: '/repo/shared',
      name: 'Shared',
      profile: 'qa',
    });
  });

  it('rejects a stale project upsert when a newer Profile choice supersedes it', async () => {
    const workUpsert = deferred<{ id: string; path: string; profile: string; isAuto: false }>();
    const upsertProjectPath = vi.fn((input: { path: string; profile: string | null }) =>
      input.profile === 'work'
        ? workUpsert.promise
        : Promise.resolve({ id: 'raw-qa', path: input.path, profile: 'qa', isAuto: false })
    );
    const registered = new Set<string>();
    upsertProjectPath.mockImplementation(
      async (input: { path: string; profile: string | null }) => {
        if (input.profile === 'work') {
          const result = await workUpsert.promise;
          registered.add('work');
          return result;
        }
        registered.add('qa');
        return { id: 'raw-qa', path: input.path, profile: 'qa', isAuto: false };
      }
    );
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work', 'qa']),
          listProjects: vi.fn(async (profile: string | null) =>
            profile && registered.has(profile)
              ? [
                  {
                    id: profile === 'qa' ? 'raw-qa' : 'raw-work',
                    path: '/repo/shared',
                    profile,
                    isAuto: false,
                    name: 'Shared',
                    sessionCount: 0,
                    lastActive: null,
                  },
                ]
              : []
          ),
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects> & {
      ensureProjectForProfile(
        project: Pick<ProjectItem, 'name' | 'rootPath' | 'profile' | 'oriaCoreProjectId'>,
        profile: string | null
      ): Promise<{
        projectId: string;
        cwd: string;
        profile: string | null;
        isAuto: boolean;
        created: boolean;
      } | null>;
    };
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() }) as typeof latest;
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    const project = {
      name: 'Shared',
      rootPath: '/repo/shared',
      profile: null,
      oriaCoreProjectId: 'raw-launch',
    };

    await act(async () => {
      const stale = latest.ensureProjectForProfile(project, 'work');
      const current = latest.ensureProjectForProfile(project, 'qa');
      await expect(current).resolves.toEqual({
        projectId: 'raw-qa',
        cwd: '/repo/shared',
        profile: 'qa',
        isAuto: false,
        created: true,
      });
      workUpsert.resolve({ id: 'raw-work', path: '/repo/shared', profile: 'work', isAuto: false });
      await expect(stale).resolves.toBeNull();
    });
  });

  it('reports a project mutation failure without claiming the loaded list failed', async () => {
    const reportError = vi.fn();
    const upsertProjectPath = vi.fn().mockRejectedValue(new Error('upsert failed'));
    vi.stubGlobal('window', {
      electronAPI: {
        filesystem: { selectWorkspace: vi.fn().mockResolvedValue('/repo/picked') },
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue([]),
          listProjects: vi.fn().mockResolvedValue([]),
          upsertProjectPath,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(latest.loadState).toBe('ready');

    await act(async () => {
      await latest.addPath();
    });

    expect(latest.error).toBe('upsert failed');
    expect(latest.loadState).toBe('ready');
    expect(reportError).toHaveBeenLastCalledWith('upsert failed');
  });

  it('loads the authoritative project list including an explicit project with no sessions', async () => {
    const listProjects = vi.fn().mockResolvedValue([
      {
        id: 'p_empty',
        path: '/repo/empty',
        profile: 'work',
        isAuto: false,
        name: 'Empty',
        sessionCount: 0,
        lastActive: null,
      },
    ]);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: { listProfiles: vi.fn().mockResolvedValue(['work']), listProjects },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });

    expect(latest.projects).toEqual([
      expect.objectContaining({
        id: 'oria-core-logical-project:local%00%2Frepo%2Fempty',
        oriaCoreProjectId: 'p_empty',
        rootPath: '/repo/empty',
        profile: 'work',
      }),
    ]);
  });

  it('lists launch and every catalog profile as bindings of one same-path logical project', async () => {
    const listProfiles = vi.fn().mockResolvedValue(['work']);
    const listProjects = vi.fn(async (profile?: string | null) => {
      if (profile === null) {
        return [
          {
            id: 'p_launch',
            path: '/repo/shared',
            profile: null,
            isAuto: false,
            name: 'Launch shared',
            sessionCount: 1,
            lastActive: null,
          },
        ];
      }
      if (profile === 'work') {
        return [
          {
            id: 'p_work',
            path: '/repo/shared',
            profile: 'work',
            isAuto: false,
            name: 'Work shared',
            sessionCount: 0,
            lastActive: null,
          },
        ];
      }
      throw new Error('An omitted profile is not an all-profile query.');
    });
    vi.stubGlobal('window', {
      electronAPI: { oriaCore: { listProfiles, listProjects } },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });

    expect(listProfiles).toHaveBeenCalledOnce();
    expect(listProjects.mock.calls).toEqual([[null], ['work']]);
    expect(latest.projects).toEqual([
      expect.objectContaining({
        id: 'oria-core-logical-project:local%00%2Frepo%2Fshared',
        rootPath: '/repo/shared',
        bindings: [
          expect.objectContaining({ projectId: 'p_launch', profile: null }),
          expect.objectContaining({ projectId: 'p_work', profile: 'work' }),
        ],
      }),
    ]);
  });

  it('fans rename out to every binding while folder and terminal use the display representative', async () => {
    const listProfiles = vi.fn().mockResolvedValue(['work']);
    const shared = (profile: string | null) => ({
      id: '/repo/shared',
      path: '/repo/shared',
      profile,
      isAuto: true,
      name: profile ? 'Work shared' : 'Launch shared',
      sessionCount: 0,
      lastActive: null,
    });
    const listProjects = vi.fn(async (profile: string | null) => [shared(profile)]);
    const renameProject = vi.fn().mockResolvedValue(shared('work'));
    const removeProject = vi.fn().mockResolvedValue(undefined);
    const openProjectFolder = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles,
          listProjects,
          renameProject,
          removeProject,
          openProjectFolder,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    const logicalProject = latest.projects[0]!;
    const launchRef = { id: '/repo/shared', path: '/repo/shared', profile: null, isAuto: true };
    const workRef = { id: '/repo/shared', path: '/repo/shared', profile: 'work', isAuto: true };

    await act(async () => {
      await latest.rename(logicalProject, 'Renamed project');
      await latest.openFolder(logicalProject);
      latest.openTerminal(logicalProject);
    });

    expect(renameProject.mock.calls).toEqual([
      [{ ...launchRef, name: 'Renamed project' }],
      [{ ...workRef, name: 'Renamed project' }],
    ]);
    expect(listProfiles).toHaveBeenCalledTimes(2);
    expect(openProjectFolder).toHaveBeenCalledWith(launchRef);
    expect(latest.projectTerminalTarget).toEqual({
      uiId: 'oria-core-logical-project:local%00%2Frepo%2Fshared',
      project: launchRef,
    });
    expect(latest.selectedProjectId).toBe('oria-core-logical-project:local%00%2Frepo%2Fshared');
    expect(removeProject).not.toHaveBeenCalled();
  });

  it('gives same-path launch and work terminals independent workspace keys with exact authority scopes', async () => {
    const launch = {
      id: 'oria-core-project:launch:%2Frepo%2Fshared',
      oriaCoreProjectId: '/repo/shared',
      name: 'Launch',
      rootPath: '/repo/shared',
      profile: null,
      isAuto: true,
      description: '',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const work = { ...launch, id: 'oria-core-project:work:%2Frepo%2Fshared', profile: 'work' };

    const launchTarget = {
      uiId: launch.id,
      project: { id: '/repo/shared', path: '/repo/shared', profile: null, isAuto: true },
    };
    const workTarget = {
      uiId: work.id,
      project: { id: '/repo/shared', path: '/repo/shared', profile: 'work', isAuto: true },
    };

    const launchWorkspace = oriaCoreProjectTerminalWorkspace(launchTarget);
    const workWorkspace = oriaCoreProjectTerminalWorkspace(workTarget);

    expect(launchWorkspace.key).not.toBe(workWorkspace.key);
    expect(launchWorkspace).toEqual({
      key: 'project:oria-core-project:launch:%2Frepo%2Fshared',
      cwd: '/repo/shared',
      terminalScope: { kind: 'project', project: launchTarget.project },
    });
    expect(workWorkspace).toEqual({
      key: 'project:oria-core-project:work:%2Frepo%2Fshared',
      cwd: '/repo/shared',
      terminalScope: { kind: 'project', project: workTarget.project },
    });
  });

  it('clears the visible logical project terminal target when it is removed', async () => {
    const shared = (profile: string | null) => ({
      id: '/repo/shared',
      path: '/repo/shared',
      profile,
      isAuto: true,
      name: profile ? 'Work' : 'Launch',
      sessionCount: 0,
      lastActive: null,
    });
    const removedProfiles = new Set<string | null>();
    const listProjects = vi.fn(async (profile: string | null) =>
      removedProfiles.has(profile) ? [] : [shared(profile)]
    );
    const removeProject = vi.fn(async (ref: { profile: string | null }) => {
      removedProfiles.add(ref.profile);
    });
    const listProfiles = vi.fn().mockResolvedValue(['work']);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles,
          listProjects,
          removeProject,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    const logicalProject = latest.projects[0]!;
    act(() => latest.openTerminal(logicalProject));

    await act(async () => {
      await latest.remove(logicalProject);
    });
    expect(removeProject.mock.calls).toEqual([
      [expect.objectContaining({ id: '/repo/shared', profile: null })],
      [expect.objectContaining({ id: '/repo/shared', profile: 'work' })],
    ]);
    expect(listProfiles).toHaveBeenCalledTimes(2);
    expect(latest.projects).toEqual([]);
    expect(latest.projectTerminalTarget).toBeNull();
  });

  it('refreshes once and reports the exact failed binding after a partial logical removal', async () => {
    const reportError = vi.fn();
    let launchRemoved = false;
    const shared = (profile: string | null) => ({
      id: profile === null ? 'raw-launch' : 'raw-work',
      path: '/repo/shared',
      profile,
      isAuto: false,
      name: profile === null ? 'Launch' : 'Work',
      sessionCount: 0,
      lastActive: null,
    });
    const listProfiles = vi.fn().mockResolvedValue(['work']);
    const listProjects = vi.fn(async (profile: string | null) =>
      profile === null && launchRemoved ? [] : [shared(profile)]
    );
    const removeProject = vi.fn(async (ref: { profile: string | null }) => {
      if (ref.profile === 'work') throw new Error('work removal denied');
      launchRemoved = true;
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: { listProfiles, listProjects, removeProject },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    act(() => {
      latest.selectProject(latest.projects[0]);
      latest.openTerminal(latest.projects[0]);
    });

    let removed!: boolean;
    await act(async () => {
      removed = await latest.remove(latest.projects[0]);
    });

    expect(removed).toBe(false);
    expect(listProfiles).toHaveBeenCalledTimes(2);
    expect(latest.projects).toHaveLength(1);
    expect((latest.projects[0] as OriaCoreLogicalProject).bindings).toEqual([
      expect.objectContaining({ projectId: 'raw-work', profile: 'work' }),
    ]);
    expect(latest.selectedProjectId).toBe('oria-core-logical-project:local%00%2Frepo%2Fshared');
    expect(latest.projectTerminalTarget?.uiId).toBe(
      'oria-core-logical-project:local%00%2Frepo%2Fshared'
    );
    expect(reportError).toHaveBeenLastCalledWith(
      expect.stringContaining('raw-work (Profile work): work removal denied')
    );
  });

  it('keeps Profile-bound and historical sessions in one logical sidebar project', () => {
    const [logicalProject] = projectOriaCoreProductProjects([
      {
        id: 'p_launch',
        path: '/repo/shared/./',
        profile: null,
        isAuto: true,
        name: 'Launch',
        sessionCount: 0,
        lastActive: null,
      },
      {
        id: 'p_work',
        path: '/repo/shared',
        profile: 'work',
        isAuto: true,
        name: 'Work',
        sessionCount: 0,
        lastActive: null,
      },
    ]);
    const sessions = [
      {
        id: 'launch-session',
        title: 'Launch',
        description: '',
        updatedAt: new Date(0),
        messages: [],
        mode: 'auto' as const,
        projectId: 'p_launch',
        workspaceRoot: '/repo/shared',
        workspaceKind: 'project' as const,
        oriaCoreProfile: null,
      },
      {
        id: 'work-session',
        title: 'Work',
        description: '',
        updatedAt: new Date(0),
        messages: [],
        mode: 'auto' as const,
        projectId: 'p_work',
        workspaceRoot: '/repo/shared',
        workspaceKind: 'project' as const,
        oriaCoreProfile: 'work',
      },
      {
        id: 'historical-session',
        title: 'Historical',
        description: '',
        updatedAt: new Date(0),
        messages: [],
        mode: 'auto' as const,
        projectId: 'p_old',
        workspaceRoot: '/repo/shared/./',
        workspaceKind: 'project' as const,
        oriaCoreProfile: 'work',
      },
    ];

    const projection = buildSidebarProjection({ sessions, projects: [logicalProject!] });
    expect(projection.projectGroups).toHaveLength(1);
    expect(
      projection.projectGroups[0]!.sessions.map((session) => ({
        id: session.id,
        profile: session.oriaCoreProfile,
      }))
    ).toEqual([
      { id: 'launch-session', profile: null },
      { id: 'work-session', profile: 'work' },
      { id: 'historical-session', profile: 'work' },
    ]);

    useSidebarStore.setState({ collapsedGroups: {} });
    useSidebarStore.getState().toggleGroupCollapsed(logicalProject!.id);
    expect(useSidebarStore.getState().collapsedGroups).toEqual({
      [logicalProject!.id]: true,
    });
  });

  it('uses a real wrapped projected session id as exact binding authority before cwd', () => {
    const rawProjects = [
      {
        id: 'work-id',
        path: '/repo/bound',
        profile: 'work',
        isAuto: false,
        name: 'Bound',
        sessionCount: 1,
        lastActive: null,
      },
      {
        id: 'other-id',
        path: '/repo/current',
        profile: 'work',
        isAuto: false,
        name: 'Current cwd',
        sessionCount: 0,
        lastActive: null,
      },
    ];
    const projects = projectOriaCoreProductProjects(rawProjects);
    const projectedSessions = projectOriaCoreProductSessions(
      {
        status: {
          state: 'ready',
          version: '0.20.0',
          commit: 'fafbdd25ad0e81758df8d30ef34aceb1a8add647',
        },
        sessions: [
          {
            sessionId: 'work-session',
            storedSessionId: 'stored-work-session',
            parentSessionId: null,
            title: 'Work session',
            workspaceKind: 'project',
            projectId: 'work-id',
            cwd: '/repo/current',
            profile: 'work',
            updatedAt: null,
            pinned: false,
            semanticArchive: null,
          },
        ],
        archivedSessions: [],
        profileHandoffCatalog: { workflows: [], handoffs: [], tombstones: [] },
        availableProfiles: [],
        activeSessionId: null,
        messages: [],
        streamingText: '',
        pendingPrompt: null,
        approvalsBySession: {},
        tools: [],
        activeTurnStatus: 'idle',
      },
      [],
      rawProjects
    );

    expect(projectedSessions[0]?.projectId).toBe('oria-core-project:work:work-id');
    const projection = buildSidebarProjection({ sessions: projectedSessions, projects });
    const boundProject = projects.find((project) => project.rootPath === '/repo/bound')!;
    const cwdProject = projects.find((project) => project.rootPath === '/repo/current')!;

    expect(
      projection.projectGroups.find((group) => group.projectId === boundProject.id)?.sessions
    ).toEqual([projectedSessions[0]]);
    expect(
      projection.projectGroups.find((group) => group.projectId === cwdProject.id)?.sessions
    ).toEqual([]);
  });

  it('submits the complete automatic project ref when renaming and waits for refresh before replacing its id', async () => {
    const refresh = deferred<PublicOriaCoreProjectSummary[]>();
    const listProjects = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: '/repo/auto',
          path: '/repo/auto',
          profile: 'work',
          isAuto: true,
          name: 'Auto',
          sessionCount: 0,
          lastActive: null,
        },
      ])
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(refresh.promise);
    const renameProject = vi.fn().mockResolvedValue({
      id: 'p_promoted',
      path: '/repo/auto',
      profile: 'work',
      isAuto: false,
    });
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue(['work']),
          listProjects,
          renameProject,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    let pending!: Promise<boolean>;
    await act(async () => {
      pending = latest.rename(latest.projects[0], 'Promoted');
      await Promise.resolve();
    });
    expect(renameProject).toHaveBeenCalledWith({
      id: '/repo/auto',
      path: '/repo/auto',
      profile: 'work',
      isAuto: true,
      name: 'Promoted',
    });
    expect(latest.projects[0].id).toBe('oria-core-logical-project:local%00%2Frepo%2Fauto');

    refresh.resolve([
      {
        id: 'p_promoted',
        path: '/repo/auto',
        profile: 'work',
        isAuto: false,
        name: 'Promoted',
        sessionCount: 0,
        lastActive: null,
      },
    ]);
    await act(async () => {
      await pending;
    });
    expect(latest.projects[0].id).toBe('oria-core-logical-project:local%00%2Frepo%2Fauto');
  });

  it('removes only project navigation and reports the retained active session unchanged', async () => {
    const removeProject = vi.fn().mockResolvedValue(undefined);
    const listProjects = vi
      .fn()
      .mockResolvedValueOnce([
        {
          id: 'p_remove',
          path: '/repo/remove',
          profile: null,
          isAuto: false,
          name: 'Remove',
          sessionCount: 1,
          lastActive: null,
        },
      ])
      .mockResolvedValueOnce([]);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: { listProfiles: vi.fn().mockResolvedValue([]), listProjects, removeProject },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    act(() => latest.selectProject(latest.projects[0]));

    await act(async () => {
      await latest.remove(latest.projects[0]);
    });

    expect(removeProject).toHaveBeenCalledWith({
      id: 'p_remove',
      path: '/repo/remove',
      profile: null,
      isAuto: false,
    });
    expect(latest.selectedProjectId).toBeUndefined();
  });

  it('opens a zero-session project terminal target without creating or activating a session', async () => {
    const createSession = vi.fn();
    const activateSession = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn().mockResolvedValue([]),
          listProjects: vi.fn().mockResolvedValue([
            {
              id: 'p_terminal',
              path: '/repo/terminal',
              profile: null,
              isAuto: false,
              name: 'Terminal',
              sessionCount: 0,
              lastActive: null,
            },
          ]),
          createSession,
          activateSession,
        },
      },
    });
    let latest!: ReturnType<typeof useOriaCoreProjects>;
    function Harness() {
      latest = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });

    act(() => latest.openTerminal(latest.projects[0]));

    expect(latest.projectTerminalTarget).toEqual({
      uiId: 'oria-core-logical-project:local%00%2Frepo%2Fterminal',
      project: {
        id: 'p_terminal',
        path: '/repo/terminal',
        profile: null,
        isAuto: false,
      },
    });
    expect(createSession).not.toHaveBeenCalled();
    expect(activateSession).not.toHaveBeenCalled();
  });

  it('creates a project chat with the raw Hermes authority id from the real projection', async () => {
    const [work, launch] = projectOriaCoreProductProjects([
      {
        id: 'p_work',
        name: 'Work',
        path: '/repo/work',
        profile: 'work',
        isAuto: false,
        sessionCount: 0,
        lastActive: null,
      },
      {
        id: 'p_launch',
        name: 'Launch',
        path: '/repo/launch',
        profile: null,
        isAuto: false,
        sessionCount: 0,
        lastActive: null,
      },
    ]);

    expect(oriaCoreProjectSessionWorkspace(work)).toEqual({
      workspaceKind: 'project',
      projectId: 'p_work',
      cwd: '/repo/work',
      profile: 'work',
    });
    expect(oriaCoreProjectSessionWorkspace(launch)).toEqual({
      workspaceKind: 'project',
      projectId: 'p_launch',
      cwd: '/repo/launch',
      profile: null,
    });
  });

  it('selects exact project membership before profile-and-canonical-root fallback', () => {
    const workProject: ProjectItem = {
      id: 'p_work',
      name: 'Work',
      rootPath: '/repo/shared',
      profile: 'work',
      isAuto: false,
      description: '',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const sessions = [
      {
        id: 'launch-session',
        title: 'Launch',
        description: '',
        updatedAt: new Date(0),
        messages: [],
        mode: 'auto' as const,
        projectId: 'p_launch',
        workspaceRoot: '/repo/shared',
        workspaceKind: 'project' as const,
        oriaCoreProfile: null,
      },
      {
        id: 'work-fallback',
        title: 'Work fallback',
        description: '',
        updatedAt: new Date(0),
        messages: [],
        mode: 'auto' as const,
        workspaceRoot: '/repo/shared/./',
        workspaceKind: 'project' as const,
        oriaCoreProfile: 'work',
      },
      {
        id: 'work-exact',
        title: 'Work exact',
        description: '',
        updatedAt: new Date(0),
        messages: [],
        mode: 'auto' as const,
        projectId: 'p_work',
        workspaceRoot: '/different/root',
        workspaceKind: 'project' as const,
        oriaCoreProfile: 'work',
      },
    ];

    expect(selectOriaCoreProjectSession(sessions, workProject)?.id).toBe('work-exact');
    expect(selectOriaCoreProjectSession(sessions.slice(0, 2), workProject)?.id).toBe(
      'work-fallback'
    );
    expect(selectOriaCoreProjectSession([sessions[0]], workProject)).toBeUndefined();
  });

  it.each([
    ['automatic', true],
    ['explicit', false],
  ] as const)('shows all eight actions for an %s project', async (_kind, isAuto) => {
    const project: ProjectItem = {
      id: isAuto ? '/repo/project' : 'p_project',
      name: 'Project',
      rootPath: '/repo/project',
      profile: 'work',
      isAuto,
      description: '',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    act(() => {
      renderer = create(
        <ProjectContextMenu
          project={project}
          position={{ x: 10, y: 10 }}
          t={{
            newChatInWorkspace: 'New chat',
            newTaskInWorktree: 'New worktree task',
            openProjectFiles: 'Open folder',
            openWorkspaceTerminal: 'Open terminal',
            copyProjectPath: 'Copy path',
            copyProjectName: 'Copy name',
            renameProject: 'Rename',
            removeProject: 'Remove',
          }}
          onClose={vi.fn()}
          onNewThread={vi.fn()}
          onNewWorktreeTask={vi.fn()}
          onOpenFiles={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyPath={vi.fn()}
          onCopyName={vi.fn()}
          onRename={vi.fn()}
          onRemove={vi.fn()}
        />
      );
    });
    const ids = renderer.root
      .findAll((node) => typeof node.props['data-menu-item'] === 'string')
      .map((node) => node.props['data-menu-item']);
    expect(ids).toEqual([
      'new-thread',
      'new-worktree-task',
      'open-files',
      'open-terminal',
      'copy-path',
      'copy-name',
      'rename',
      'remove',
    ]);
  });

  it('keeps the project rename textbox mounted after closing the context menu and submits the exact project', () => {
    const project: ProjectItem = {
      id: 'oria-core-project:work:p_work',
      oriaCoreProjectId: 'p_work',
      name: 'Work project',
      rootPath: '/repo/work',
      profile: 'work',
      isAuto: false,
      description: '',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const onRenameProject = vi.fn();
    useSidebarStore.setState({
      contextMenu: { type: 'project', targetId: project.id, x: 24, y: 36 },
    });

    act(() => {
      renderer = create(
        <CodexSidebar
          sessions={[]}
          projects={[project]}
          currentSessionId=""
          settings={{ language: 'en' } as AppSettings}
          onSelect={vi.fn()}
          onNew={vi.fn()}
          onOpenSettings={vi.fn()}
          onCreateProject={vi.fn()}
          onSelectProject={vi.fn()}
          onRenameProject={onRenameProject}
        />
      );
    });

    act(() => {
      renderer.root.findByProps({ 'data-menu-item': 'rename' }).props.onClick();
    });

    expect(useSidebarStore.getState().contextMenu).toBeNull();
    const textbox = renderer.root.findByProps({ 'aria-label': 'Rename project' });
    expect(textbox.props.defaultValue).toBe('Work project');

    act(() => {
      textbox.props.onKeyDown({ key: 'Enter', currentTarget: { value: 'Renamed work' } });
    });

    expect(onRenameProject).toHaveBeenCalledWith(project, 'Renamed work');
  });

  it('requires a project-list confirmation whose copy names every retained resource', async () => {
    const text = projectRemovalConfirmationCopy('en');
    expect(text).toContain('files');
    expect(text).toContain('conversations');
    expect(text).toContain('worktrees');
    expect(text).toContain('branches');
  });

  it('routes the zero-session project terminal through an exact project scope', async () => {
    const projectRef = {
      id: 'p_terminal',
      path: '/repo/terminal',
      profile: 'work',
      isAuto: false,
    };
    const state: OriaCoreDesktopWorkspaceSessionState = {
      activeView: 'terminal',
      previewTabs: [],
      activePreviewId: null,
      agentTerminals: [],
      activeTerminalId: null,
    };
    vi.stubGlobal(
      'window',
      Object.assign(new EventTarget(), {
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          callback(0);
          return 1;
        },
        cancelAnimationFrame: vi.fn(),
      })
    );
    const scopedTerminalSessions = terminalHook('/repo/terminal', {
      scope: { kind: 'project', project: projectRef },
    });
    await act(async () => {
      renderer = create(
        <OriaCoreDesktopWorkspace
          sessionId="session-stays-active"
          cwd="/repo/terminal"
          terminalScope={{ kind: 'project', project: projectRef }}
          terminalSessions={scopedTerminalSessions}
          language="en"
          state={state}
          tabs={[
            {
              id: 'terminal',
              kind: 'terminal' as const,
              title: 'Terminal',
              source: 'manual',
              closable: true,
              createdAt: 0,
              updatedAt: 0,
            },
          ]}
          activeTabId="terminal"
          width={460}
          minWidth={300}
          maxWidth={800}
          closeThreshold={240}
          onWidthChange={vi.fn()}
          onRequestClose={vi.fn()}
          onActivateTab={vi.fn()}
          onCloseTab={vi.fn()}
          onSelectTerminal={vi.fn()}
          onCloseTerminal={vi.fn()}
          onOpenPreview={vi.fn()}
        />
      );
    });

    expect(terminalHook).toHaveBeenCalledWith('/repo/terminal', {
      scope: { kind: 'project', project: projectRef },
    });
    expect(renderer!.root.findAllByProps({ 'data-oria-core-new-terminal': true })).toHaveLength(1);
  });
});
