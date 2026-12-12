import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getBotAppearance,
  saveBotAppearance,
} from '../../src/modules/bot-shell/model/botAppearance';
import { useOriaCoreProfiles } from '../../src/modules/oria-shell/hooks/useOriaCoreProfiles';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';
import {
  readBotBackendConfig,
  writeBotBackendConfig,
} from '../../src/shared/lib/botBackendStorage';

type ProfileCatalog = Awaited<ReturnType<ElectronAPI['oriaCore']['getProfileCatalog']>>;
type ProfileCatalogEntry = ProfileCatalog['profiles'][number];

const defaultEntry: ProfileCatalogEntry = {
  name: 'Default',
  profile: null,
  isDefault: true,
  path: '/profiles/default',
  gatewayRunning: true,
  model: 'claude-sonnet',
  provider: 'anthropic',
  skillCount: 2,
  description: 'Default Agent',
  descriptionAuto: true,
};

function namedEntry(profile: string): ProfileCatalogEntry {
  return {
    name: profile,
    profile,
    isDefault: false,
    path: `/profiles/${profile}`,
    gatewayRunning: false,
    model: null,
    provider: null,
    skillCount: 0,
    description: '',
    descriptionAuto: false,
  };
}

function catalog(activeProfile: string | null, names: string[] = []): ProfileCatalog {
  return {
    activeProfile,
    profiles: [defaultEntry, ...names.map(namedEntry)],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function TestProbe({ onValue }: { onValue(value: ReturnType<typeof useOriaCoreProfiles>): void }) {
  const controller = useOriaCoreProfiles();
  onValue(controller);
  return null;
}

function installOriaCoreApi(api: Partial<ElectronAPI['oriaCore']>) {
  vi.stubGlobal('window', {
    localStorage,
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    dispatchEvent: window.dispatchEvent.bind(window),
    electronAPI: {
      oriaCore: api,
    },
  });
}

let renderer: RenderedTree | null = null;

beforeEach(() => {
  localStorage.removeItem('oria:bot-appearance:v1');
  localStorage.removeItem('new-cc-bot-backend:v1');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  act(() => renderer?.unmount());
  oriaCoreInvalidationBus.resetForTests();
  vi.useRealTimers();
  renderer = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem('oria:bot-appearance:v1');
  localStorage.removeItem('new-cc-bot-backend:v1');
});

describe('useOriaCoreProfiles', () => {
  it.each(['before', 'after'] as const)(
    'keeps a profile switch live when bus catalog refresh resolves %s its acknowledgement',
    async (order) => {
      vi.useFakeTimers();
      type ProfileState = Awaited<ReturnType<ElectronAPI['oriaCore']['getProfileContext']>>;
      const switchProfile = deferred<ProfileState>();
      const backgroundCatalog = deferred<ProfileCatalog>();
      const getProfileCatalog = vi
        .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
        .mockResolvedValueOnce(catalog(null, ['work']))
        .mockImplementationOnce(() => backgroundCatalog.promise)
        .mockResolvedValue(catalog('work', ['work', 'new-bot']));
      const exportProfile = vi.fn(async () => ({ cancelled: true, filePath: null }));
      installOriaCoreApi({
        getProfileCatalog,
        setActiveProfile: vi.fn(() => switchProfile.promise),
        exportProfile,
      });
      let latest!: ReturnType<typeof useOriaCoreProfiles>;
      await act(async () => {
        renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
      });
      let selected: boolean | undefined;
      act(() => {
        void latest.select('work').then((value) => {
          selected = value;
        });
      });
      await act(async () => {
        oriaCoreInvalidationBus.emit(['profiles']);
        await vi.advanceTimersByTimeAsync(200);
      });
      if (order === 'before')
        await act(async () => backgroundCatalog.resolve(catalog('work', ['work', 'new-bot'])));
      await act(async () =>
        switchProfile.resolve({
          activeProfile: 'work',
          profiles: catalog('work', ['work']).profiles,
        })
      );
      if (order === 'after')
        await act(async () => backgroundCatalog.resolve(catalog(null, ['work'])));
      expect(selected).toBe(true);
      expect(latest.scope).toEqual({ kind: 'profile', profile: 'work' });
      expect(latest.activeProfile).toBe('work');
      expect(latest.switching).toBe(false);
      expect(latest.profiles.some((profile) => profile.profile === 'new-bot')).toBe(true);
      await act(async () => {
        expect(await latest.exportProfile('work')).toEqual({ cancelled: true, filePath: null });
      });
      expect(exportProfile).toHaveBeenCalledOnce();
    }
  );

  it('updates newly created external profiles through the shared bus and unsubscribes on unmount', async () => {
    vi.useFakeTimers();
    const getProfileCatalog = vi
      .fn()
      .mockResolvedValueOnce(catalog(null))
      .mockResolvedValue(catalog(null, ['new-bot']));
    installOriaCoreApi({ getProfileCatalog });
    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    act(() => oriaCoreInvalidationBus.emit(['profiles']));
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(latest.profiles.map((profile) => profile.profile)).toEqual([null, 'new-bot']);
    act(() => renderer?.unmount());
    renderer = null;
    oriaCoreInvalidationBus.emit(['profiles']);
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(getProfileCatalog).toHaveBeenCalledTimes(2);
  });

  it('creates from the exact clone source, accepts the canonical result, and refreshes once', async () => {
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog(null, ['work']))
      .mockResolvedValueOnce(catalog(null, ['work', 'writer']));
    const createProfile = vi.fn(async () => namedEntry('writer'));
    installOriaCoreApi({
      getProfileContext: vi.fn(async () => ({
        activeProfile: null,
        profiles: catalog(null, ['work']).profiles,
      })),
      getProfileCatalog,
      createProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });

    let created!: ProfileCatalogEntry | null;
    await act(async () => {
      created = await latest.create({
        name: 'writer',
        cloneSource: { kind: 'profile', profile: 'work' },
      });
    });

    expect(createProfile).toHaveBeenCalledWith({
      name: 'writer',
      cloneSource: { kind: 'profile', profile: 'work' },
    });
    expect(created?.profile).toBe('writer');
    expect(latest.profiles.map((profile) => profile.profile)).toEqual([null, 'work', 'writer']);
    expect(getProfileCatalog).toHaveBeenCalledTimes(2);
  });

  it('re-homes to public Default before deleting the active named Agent', async () => {
    const order: string[] = [];
    installOriaCoreApi({
      getProfileContext: vi.fn(async () => ({
        activeProfile: 'work',
        profiles: catalog('work', ['work']).profiles,
      })),
      getProfileCatalog: vi
        .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
        .mockResolvedValueOnce(catalog('work', ['work']))
        .mockResolvedValueOnce(catalog(null)),
      setActiveProfile: vi.fn(async ({ profile }) => {
        order.push(`switch:${String(profile)}`);
        return {
          activeProfile: null,
          profiles: catalog(null, ['work']).profiles,
        };
      }),
      deleteProfile: vi.fn(async ({ profile }) => {
        order.push(`delete:${profile}`);
        return { deletedProfile: profile };
      }),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      await latest.delete('work');
    });

    expect(order).toEqual(['switch:null', 'delete:work']);
    expect(latest.activeProfile).toBeNull();
    expect(latest.scope).toEqual({ kind: 'all' });
    expect(latest.profiles.map((profile) => profile.profile)).toEqual([null]);
  });

  it('does not allow a concrete switch to race after delete re-homes the active Agent', async () => {
    const deletion = deferred<{ deletedProfile: string }>();
    const setActiveProfile = vi.fn(async ({ profile }: { profile: string | null }) => ({
      activeProfile: profile,
      profiles: catalog(profile, ['work']).profiles,
    }));
    installOriaCoreApi({
      getProfileCatalog: vi
        .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
        .mockResolvedValueOnce(catalog('work', ['work']))
        .mockResolvedValueOnce(catalog(null)),
      setActiveProfile,
      deleteProfile: vi.fn(() => deletion.promise),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    let deleted!: boolean;
    await act(async () => {
      void latest.delete('work').then((result) => (deleted = result));
      await Promise.resolve();
    });
    await act(async () => {
      expect(await latest.select('work')).toBe(false);
    });
    expect(setActiveProfile).toHaveBeenCalledTimes(1);
    expect(setActiveProfile).toHaveBeenCalledWith({ profile: null });

    await act(async () => deletion.resolve({ deletedProfile: 'work' }));
    expect(deleted).toBe(true);
    expect(latest.activeProfile).toBeNull();
  });

  it('does not start delete while a concrete Agent switch is awaiting acknowledgement', async () => {
    type ProfileState = Awaited<ReturnType<ElectronAPI['oriaCore']['setActiveProfile']>>;
    const switchProfile = deferred<ProfileState>();
    const deleteProfile = vi.fn(async () => ({ deletedProfile: 'work' }));
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile: vi.fn(() => switchProfile.promise),
      deleteProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    let switched!: boolean;
    act(() => {
      void latest.select('work').then((result) => (switched = result));
    });
    await act(async () => {
      expect(await latest.delete('work')).toBe(false);
    });
    expect(deleteProfile).not.toHaveBeenCalled();

    await act(async () =>
      switchProfile.resolve({
        activeProfile: 'work',
        profiles: catalog('work', ['work']).profiles,
      })
    );
    expect(switched).toBe(true);
    expect(latest.activeProfile).toBe('work');
  });

  it('keeps lifecycle mutations fenced when All is selected during a pending concrete switch', async () => {
    type ProfileState = Awaited<ReturnType<ElectronAPI['oriaCore']['setActiveProfile']>>;
    const switchProfile = deferred<ProfileState>();
    const deleteProfile = vi.fn(async () => ({ deletedProfile: 'work' }));
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile: vi.fn(() => switchProfile.promise),
      deleteProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    let switched!: boolean;
    act(() => {
      void latest.select('work').then((result) => (switched = result));
    });
    await act(async () => {
      expect(await latest.selectScope({ kind: 'all' })).toBe(true);
      expect(await latest.delete('work')).toBe(false);
    });

    expect(latest.scope).toEqual({ kind: 'all' });
    expect(latest.switching).toBe(true);
    expect(deleteProfile).not.toHaveBeenCalled();

    await act(async () =>
      switchProfile.resolve({
        activeProfile: 'work',
        profiles: catalog('work', ['work']).profiles,
      })
    );
    expect(switched).toBe(true);
    expect(latest.activeProfile).toBe('work');
    expect(latest.scope).toEqual({ kind: 'all' });
    expect(latest.switching).toBe(false);
  });

  it('migrates active identity from the exact rename receipt before a failed refresh', async () => {
    const order: string[] = [];
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog('work', ['work']))
      .mockRejectedValueOnce(new Error('catalog offline'))
      .mockResolvedValueOnce(catalog(null));
    installOriaCoreApi({
      getProfileCatalog,
      renameProfile: vi.fn(async () => namedEntry('writer')),
      setActiveProfile: vi.fn(async ({ profile }) => {
        order.push(`switch:${String(profile)}`);
        return {
          activeProfile: profile,
          profiles: catalog(profile, ['writer']).profiles,
        };
      }),
      deleteProfile: vi.fn(async ({ profile }) => {
        order.push(`delete:${profile}`);
        return { deletedProfile: profile };
      }),
    });

    saveBotAppearance('work', { displayName: 'Researcher', persona: 'desk-cup' });
    writeBotBackendConfig('work', {
      engine: 'codex-cli',
      cwd: '/repo/work',
      permissionMode: 'read-only',
    });
    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      expect(await latest.rename({ profile: 'work', newName: 'writer' })).toMatchObject({
        profile: 'writer',
      });
    });

    expect(latest.activeProfile).toBe('writer');
    expect(latest.scope).toEqual({ kind: 'all' });
    expect(latest.profiles.map((profile) => profile.profile)).toEqual([null, 'writer']);
    expect(latest.error).toBe('catalog offline');
    expect(getBotAppearance('writer')).toMatchObject({
      displayName: 'Researcher',
      persona: 'desk-cup',
    });
    expect(getBotAppearance('work').displayName).toBeUndefined();
    expect(readBotBackendConfig('writer')).toEqual({
      engine: 'codex-cli',
      cwd: '/repo/work',
      permissionMode: 'read-only',
    });
    expect(readBotBackendConfig('work')).toEqual({ engine: 'oriaCore' });

    await act(async () => {
      expect(await latest.delete('writer')).toBe(true);
    });
    expect(order).toEqual(['switch:null', 'delete:writer']);
    expect(latest.scope).toEqual({ kind: 'all' });
    expect(getBotAppearance('writer').displayName).toBeUndefined();
    expect(readBotBackendConfig('writer')).toEqual({ engine: 'oriaCore' });
  });

  it('migrates a concrete active scope on rename and reconciles it to Default on delete', async () => {
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog('work', ['work']))
      .mockResolvedValueOnce(catalog('writer', ['writer']))
      .mockResolvedValueOnce(catalog(null));
    installOriaCoreApi({
      getProfileCatalog,
      setActiveProfile: vi.fn(async ({ profile }) => ({
        activeProfile: profile,
        profiles: catalog(profile, profile === null ? ['writer'] : ['work']).profiles,
      })),
      renameProfile: vi.fn(async () => namedEntry('writer')),
      deleteProfile: vi.fn(async ({ profile }) => ({ deletedProfile: profile })),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      expect(await latest.selectScope({ kind: 'profile', profile: 'work' })).toBe(true);
      expect(await latest.rename({ profile: 'work', newName: 'writer' })).not.toBeNull();
    });

    expect(latest.activeProfile).toBe('writer');
    expect(latest.scope).toEqual({ kind: 'profile', profile: 'writer' });

    await act(async () => {
      expect(await latest.delete('writer')).toBe(true);
    });
    expect(latest.activeProfile).toBeNull();
    expect(latest.scope).toEqual({ kind: 'profile', profile: null });
  });

  it('retains the last valid catalog when refresh fails', async () => {
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog(null, ['work']))
      .mockRejectedValueOnce(new Error('catalog offline'));
    installOriaCoreApi({
      getProfileContext: vi.fn(async () => ({
        activeProfile: null,
        profiles: catalog(null, ['work']).profiles,
      })),
      getProfileCatalog,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      await latest.refresh();
    });

    expect(latest.profiles.map((profile) => profile.profile)).toEqual([null, 'work']);
    expect(latest.error).toBe('catalog offline');
    expect(latest.errorKind).toBe('catalog');
  });

  it('rejects overlapping renderer lifecycle requests before a second side effect', async () => {
    const pendingCreate = deferred<ProfileCatalogEntry>();
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog(null, ['work']))
      .mockResolvedValue(catalog(null, ['work', 'first']));
    const createProfile = vi
      .fn<ElectronAPI['oriaCore']['createProfile']>()
      .mockImplementationOnce(() => pendingCreate.promise);
    const renameProfile = vi.fn(async () => namedEntry('renamed'));
    const deleteProfile = vi.fn(async () => ({ deletedProfile: 'work' }));
    installOriaCoreApi({
      getProfileContext: vi.fn(async () => ({
        activeProfile: null,
        profiles: catalog(null, ['work']).profiles,
      })),
      getProfileCatalog,
      createProfile,
      renameProfile,
      deleteProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });

    let firstResult!: ProfileCatalogEntry | null;
    act(() => {
      void latest
        .create({ name: 'first', cloneSource: { kind: 'none' } })
        .then((value) => (firstResult = value));
    });
    await act(async () => {
      expect(await latest.create({ name: 'second', cloneSource: { kind: 'none' } })).toBeNull();
      expect(await latest.rename({ profile: 'work', newName: 'renamed' })).toBeNull();
      expect(await latest.delete('work')).toBe(false);
    });
    expect(createProfile).toHaveBeenCalledOnce();
    expect(renameProfile).not.toHaveBeenCalled();
    expect(deleteProfile).not.toHaveBeenCalled();

    await act(async () => pendingCreate.resolve(namedEntry('first')));
    expect(firstResult).toMatchObject({ profile: 'first' });
    expect(latest.profiles.some((profile) => profile.profile === 'first')).toBe(true);
  });

  it('fences SOUL loads by exact Agent and reports import/export cancellation without refresh', async () => {
    const staleSoul = deferred<{ content: string; exists: boolean }>();
    const getProfileCatalog = vi.fn(async () => catalog(null, ['work']));
    const getProfileSoul = vi
      .fn<ElectronAPI['oriaCore']['getProfileSoul']>()
      .mockImplementationOnce(() => staleSoul.promise)
      .mockResolvedValueOnce({ content: '# Default', exists: true });
    installOriaCoreApi({
      getProfileContext: vi.fn(async () => ({
        activeProfile: null,
        profiles: catalog(null, ['work']).profiles,
      })),
      getProfileCatalog,
      getProfileSoul,
      importProfile: vi.fn(async () => ({ cancelled: true, profile: null })),
      exportProfile: vi.fn(async () => ({ cancelled: true, filePath: null })),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    let workSoul!: { content: string; exists: boolean } | null;
    act(() => {
      void latest.getSoul('work').then((value) => (workSoul = value));
    });
    let defaultSoul!: { content: string; exists: boolean } | null;
    await act(async () => {
      defaultSoul = await latest.getSoul(null);
    });
    await act(async () => staleSoul.resolve({ content: '# Work', exists: true }));

    expect(workSoul).toBeNull();
    expect(defaultSoul).toEqual({ content: '# Default', exists: true });
    await act(async () => {
      expect(await latest.importProfile()).toEqual({ cancelled: true, profile: null });
      expect(await latest.exportProfile(null)).toEqual({ cancelled: true, filePath: null });
    });
    expect(getProfileCatalog).toHaveBeenCalledTimes(1);
  });

  it('clears loading when a non-catalog mutation fences an in-flight refresh', async () => {
    const pendingRefresh = deferred<ProfileCatalog>();
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog(null, ['work']))
      .mockImplementationOnce(() => pendingRefresh.promise);
    installOriaCoreApi({
      getProfileCatalog,
      exportProfile: vi.fn(async () => ({ cancelled: true, filePath: null })),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    act(() => {
      void latest.refresh();
    });
    expect(latest.loading).toBe(true);

    await act(async () => {
      await latest.exportProfile('work');
    });
    expect(latest.loading).toBe(false);

    await act(async () => pendingRefresh.resolve(catalog(null)));
    expect(latest.profiles.map((profile) => profile.profile)).toEqual([null, 'work']);
  });

  it('loads exact Profile context and exposes default as null', async () => {
    const getProfileCatalog = vi.fn(async () => catalog(null, ['work']));
    installOriaCoreApi({ getProfileCatalog });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });

    expect(latest.activeProfile).toBeNull();
    expect(latest.profiles.map((profile) => profile.name)).toEqual(['Default', 'work']);
    expect(latest.error).toBeNull();
  });

  it('switches Profile only after exact Hermes acknowledgement', async () => {
    const setActiveProfile = vi.fn(async () => ({
      activeProfile: 'work',
      profiles: catalog('work', ['work']).profiles,
    }));
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      await latest.select('work');
    });

    expect(setActiveProfile).toHaveBeenCalledWith({ profile: 'work' });
    expect(latest.activeProfile).toBe('work');
    expect(latest.error).toBeNull();
  });

  it('commits direct concrete Agent scope only after the exact Hermes acknowledgement', async () => {
    type ProfileState = Awaited<ReturnType<ElectronAPI['oriaCore']['getProfileContext']>>;
    let acknowledge!: (state: ProfileState) => void;
    const setActiveProfile = vi.fn(
      () =>
        new Promise<ProfileState>((resolve) => {
          acknowledge = resolve;
        })
    );
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });

    let result!: boolean;
    act(() => {
      void latest.selectScope({ kind: 'profile', profile: 'work' }).then((value) => {
        result = value;
      });
    });
    expect(setActiveProfile).toHaveBeenCalledWith({ profile: 'work' });
    expect(latest.activeProfile).toBeNull();
    expect(latest.scope).toEqual({ kind: 'all' });

    await act(async () => {
      acknowledge({
        activeProfile: 'work',
        profiles: [
          { name: 'Default', profile: null, isDefault: true },
          { name: 'work', profile: 'work', isDefault: false },
        ],
      });
    });

    expect(result).toBe(true);
    expect(latest.activeProfile).toBe('work');
    expect(latest.scope).toEqual({ kind: 'profile', profile: 'work' });
  });

  it('keeps All Agents renderer-only while a pending concrete acknowledgement updates current Agent', async () => {
    type ProfileState = Awaited<ReturnType<ElectronAPI['oriaCore']['setActiveProfile']>>;
    const acknowledgement = deferred<ProfileState>();
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile: vi.fn(() => acknowledgement.promise),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    let selected!: boolean;
    act(() => {
      void latest.select('work').then((result) => (selected = result));
    });
    await act(async () => {
      await latest.selectScope({ kind: 'all' });
    });
    await act(async () =>
      acknowledgement.resolve({
        activeProfile: 'work',
        profiles: catalog('work', ['work']).profiles,
      })
    );

    expect(selected).toBe(true);
    expect(latest.activeProfile).toBe('work');
    expect(latest.scope).toEqual({ kind: 'all' });
  });

  it('keeps All Agents as renderer-only scope and rejects a mismatched Profile acknowledgement', async () => {
    const setActiveProfile = vi.fn(async () => ({
      activeProfile: null,
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'work', profile: 'work', isDefault: false },
      ],
    }));
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      await latest.selectScope({ kind: 'all' });
    });
    expect(setActiveProfile).not.toHaveBeenCalled();
    expect(latest.scope).toEqual({ kind: 'all' });

    await act(async () => {
      await latest.selectScope({ kind: 'profile', profile: 'work' });
    });
    expect(latest.activeProfile).toBeNull();
    expect(latest.scope).toEqual({ kind: 'all' });
    expect(latest.error).toBe('Oria Core returned mismatched Profile acknowledgement');
    expect(latest.errorKind).toBe('switch');
  });

  it('rolls back failed switches and keeps last acknowledged Profile', async () => {
    const setActiveProfile = vi.fn(async () => {
      throw new Error('profile unavailable');
    });
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      await latest.select('work');
    });

    expect(latest.activeProfile).toBeNull();
    expect(latest.error).toBe('profile unavailable');
  });

  it('drops stale Profile refresh responses after a newer switch commits', async () => {
    type ProfileState = Awaited<ReturnType<ElectronAPI['oriaCore']['getProfileCatalog']>>;
    let resolveRefresh!: (value: ProfileState) => void;
    const getProfileCatalog = vi
      .fn<ElectronAPI['oriaCore']['getProfileCatalog']>()
      .mockResolvedValueOnce(catalog(null, ['work']))
      .mockImplementationOnce(
        () =>
          new Promise<ProfileState>((resolve) => {
            resolveRefresh = resolve;
          })
      );
    const setActiveProfile = vi.fn(async () => ({
      activeProfile: 'work',
      profiles: [
        { name: 'Default', profile: null, isDefault: true },
        { name: 'work', profile: 'work', isDefault: false },
      ],
    }));
    installOriaCoreApi({ getProfileCatalog, setActiveProfile });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    act(() => {
      void latest.refresh();
    });
    await act(async () => {
      await latest.select('work');
    });
    await act(async () => {
      resolveRefresh(catalog(null));
    });

    expect(latest.activeProfile).toBe('work');
    expect(latest.profiles.map((profile) => profile.name)).toEqual(['Default', 'work']);
  });

  it('fails closed when Hermes publishes duplicate or mismatched Profile rows', async () => {
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: 'work',
        profiles: [defaultEntry, namedEntry('work'), namedEntry('work')],
      })),
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });

    expect(latest.profiles).toEqual([]);
    expect(latest.error).toContain('malformed Profile catalog');
  });

  it('does not expose profile selection as a session owner mutation', async () => {
    const submitPrompt = vi.fn();
    const createSession = vi.fn();
    installOriaCoreApi({
      getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
      setActiveProfile: vi.fn(async () => ({
        activeProfile: 'work',
        profiles: catalog('work', ['work']).profiles,
      })),
      submitPrompt,
      createSession,
    });

    let latest!: ReturnType<typeof useOriaCoreProfiles>;
    await act(async () => {
      renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
    });
    await act(async () => {
      await latest.select('work');
    });

    expect(submitPrompt).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });
});

describe('Profile local configuration lifecycle integration', () => {
  it.each(['rename', 'delete'] as const)(
    'preserves appearance and backend config on rejected or mismatched %s acknowledgements',
    async (operation) => {
      installOriaCoreApi({
        getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
        renameProfile: vi
          .fn()
          .mockRejectedValueOnce(new Error('rename denied'))
          .mockResolvedValueOnce(namedEntry('other')),
        deleteProfile: vi
          .fn()
          .mockRejectedValueOnce(new Error('delete denied'))
          .mockResolvedValueOnce({ deletedProfile: 'other' }),
      });
      saveBotAppearance('work', { displayName: 'Researcher', persona: 'desk-cup' });
      writeBotBackendConfig('work', {
        engine: 'codex-cli',
        cwd: '/repo/work',
        permissionMode: 'read-only',
      });
      writeBotBackendConfig('writer', { engine: 'claude-code', cwd: '/repo/writer' });
      const backendBefore = localStorage.getItem('new-cc-bot-backend:v1');
      let latest!: ReturnType<typeof useOriaCoreProfiles>;
      await act(async () => {
        renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await act(async () => {
          if (operation === 'rename')
            expect(await latest.rename({ profile: 'work', newName: 'writer' })).toBeNull();
          else expect(await latest.delete('work')).toBe(false);
        });
        expect(getBotAppearance('work')).toMatchObject({
          displayName: 'Researcher',
          persona: 'desk-cup',
        });
        expect(getBotAppearance('writer').displayName).toBeUndefined();
        expect(getBotAppearance('other').displayName).toBeUndefined();
        expect(localStorage.getItem('new-cc-bot-backend:v1')).toBe(backendBefore);
      }
    }
  );

  it.each(['rename', 'delete'] as const)(
    'completes confirmed %s even when local configuration storage is unavailable',
    async (operation) => {
      installOriaCoreApi({
        getProfileCatalog: vi
          .fn()
          .mockResolvedValueOnce(catalog(null, ['work']))
          .mockResolvedValueOnce(catalog(null, operation === 'rename' ? ['writer'] : [])),
        renameProfile: vi.fn(async () => namedEntry('writer')),
        deleteProfile: vi.fn(async () => ({ deletedProfile: 'work' })),
      });
      saveBotAppearance('work', { displayName: 'Researcher' });
      writeBotBackendConfig('work', {
        engine: 'codex-cli',
        cwd: '/repo/work',
        permissionMode: 'read-only',
      });
      let latest!: ReturnType<typeof useOriaCoreProfiles>;
      await act(async () => {
        renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
      });
      vi.spyOn(Object.getPrototypeOf(window.localStorage) as Storage, 'setItem').mockImplementation(
        () => {
          throw new Error('quota exceeded');
        }
      );
      await act(async () => {
        if (operation === 'rename')
          expect(await latest.rename({ profile: 'work', newName: 'writer' })).toMatchObject({
            profile: 'writer',
          });
        else expect(await latest.delete('work')).toBe(true);
      });
      expect(latest.profiles.map((profile) => profile.profile)).toEqual(
        operation === 'rename' ? [null, 'writer'] : [null]
      );
      expect(latest.mutation.error).toBeNull();
      expect(getBotAppearance('work').displayName).toBe('Researcher');
      expect(readBotBackendConfig('work')).toEqual({
        engine: 'codex-cli',
        cwd: '/repo/work',
        permissionMode: 'read-only',
      });
    }
  );

  it.each(['rename', 'delete'] as const)(
    'persists confirmed %s cleanup after the controller unmounts',
    async (operation) => {
      const renameReceipt = deferred<ProfileCatalogEntry>();
      const deleteReceipt = deferred<{ deletedProfile: string }>();
      installOriaCoreApi({
        getProfileCatalog: vi.fn(async () => catalog(null, ['work'])),
        renameProfile: vi.fn(() => renameReceipt.promise),
        deleteProfile: vi.fn(() => deleteReceipt.promise),
      });
      saveBotAppearance('work', { displayName: 'Researcher', persona: 'desk-cup' });
      writeBotBackendConfig('work', {
        engine: 'codex-cli',
        cwd: '/repo/work',
        permissionMode: 'read-only',
      });
      let latest!: ReturnType<typeof useOriaCoreProfiles>;
      await act(async () => {
        renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
      });
      let mutation!: Promise<unknown>;
      act(() => {
        mutation =
          operation === 'rename'
            ? latest.rename({ profile: 'work', newName: 'writer' })
            : latest.delete('work');
      });
      act(() => renderer?.unmount());
      renderer = null;
      expect(readBotBackendConfig('work')).toEqual({
        engine: 'codex-cli',
        cwd: '/repo/work',
        permissionMode: 'read-only',
      });
      expect(readBotBackendConfig('writer')).toEqual({ engine: 'oriaCore' });
      await act(async () => {
        if (operation === 'rename') renameReceipt.resolve(namedEntry('writer'));
        else deleteReceipt.resolve({ deletedProfile: 'work' });
        await mutation;
      });
      expect(getBotAppearance('work').displayName).toBeUndefined();
      expect(readBotBackendConfig('work')).toEqual({ engine: 'oriaCore' });
      if (operation === 'rename') {
        expect(getBotAppearance('writer')).toMatchObject({
          displayName: 'Researcher',
          persona: 'desk-cup',
        });
        expect(readBotBackendConfig('writer')).toEqual({
          engine: 'codex-cli',
          cwd: '/repo/work',
          permissionMode: 'read-only',
        });
      }
    }
  );

  it.each(['rename', 'delete'] as const)(
    'persists confirmed backend config %s despite a failed catalog refresh',
    async (operation) => {
      installOriaCoreApi({
        getProfileCatalog: vi
          .fn()
          .mockResolvedValueOnce(catalog(null, ['work', 'other']))
          .mockRejectedValueOnce(new Error('catalog offline')),
        renameProfile: vi.fn(async () => namedEntry('writer')),
        deleteProfile: vi.fn(async () => ({ deletedProfile: 'work' })),
      });
      writeBotBackendConfig('work', {
        engine: 'codex-cli',
        cwd: '/repo/work',
        permissionMode: 'read-only',
      });
      writeBotBackendConfig(null, { engine: 'claude-code', cwd: '/repo/default' });
      writeBotBackendConfig('other', { engine: 'claude-code', cwd: '/repo/other' });
      let latest!: ReturnType<typeof useOriaCoreProfiles>;
      await act(async () => {
        renderer = create(<TestProbe onValue={(value) => (latest = value)} />);
      });
      await act(async () => {
        if (operation === 'rename')
          expect(await latest.rename({ profile: 'work', newName: 'writer' })).toMatchObject({
            profile: 'writer',
          });
        else expect(await latest.delete('work')).toBe(true);
      });

      expect(latest.error).toBe('catalog offline');
      expect(latest.mutation.error).toBeNull();
      expect(readBotBackendConfig('work')).toEqual({ engine: 'oriaCore' });
      expect(readBotBackendConfig('writer')).toEqual(
        operation === 'rename'
          ? { engine: 'codex-cli', cwd: '/repo/work', permissionMode: 'read-only' }
          : { engine: 'oriaCore' }
      );
      expect(readBotBackendConfig(null)).toEqual({
        engine: 'claude-code',
        cwd: '/repo/default',
        permissionMode: 'workspace-write',
      });
      expect(readBotBackendConfig('other')).toEqual({
        engine: 'claude-code',
        cwd: '/repo/other',
        permissionMode: 'workspace-write',
      });
    }
  );
});
