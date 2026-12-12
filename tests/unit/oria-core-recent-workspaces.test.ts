import { describe, expect, it, vi } from 'vitest';

import {
  projectOriaCoreLogicalProjects,
  type OriaCoreLogicalProject,
} from '../../src/modules/oria-shell/model/oriaCoreLogicalProjects';
import {
  ORIA_CORE_RECENT_WORKSPACES_KEY,
  ORIA_CORE_RECENT_WORKSPACES_LIMIT,
  orderOriaCoreLogicalProjectsByRecent,
  readOriaCoreRecentWorkspaces,
  recordOriaCoreRecentWorkspace,
} from '../../src/modules/oria-shell/model/oriaCoreRecentWorkspaces';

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

function logicalProject(id: string, logicalRootKey: string): OriaCoreLogicalProject {
  const updatedAt = new Date('2026-08-20T00:00:00.000Z');
  return {
    id,
    oriaCoreProjectId: id,
    logicalRootKey,
    rootPath: logicalRootKey.split('\0')[1] ?? logicalRootKey,
    name: id,
    profile: null,
    isAuto: false,
    description: '',
    createdAt: updatedAt,
    updatedAt,
    bindings: [],
  };
}

describe('Hermes recent workspace MRU', () => {
  it('persists an explicitly selected workspace with its canonical logical key', () => {
    const storage = memoryStorage();
    const selectedAt = new Date('2026-08-22T01:02:03.000Z');

    const result = recordOriaCoreRecentWorkspace(
      {
        rootPath: '/repo/app/./',
        profile: 'work',
        logicalProjectId: 'logical-a',
        selectedAt,
      },
      storage
    );

    expect(result).toEqual([
      {
        logicalRootKey: 'local\0/repo/app',
        rootPath: '/repo/app',
        profile: 'work',
        logicalProjectId: 'logical-a',
        lastSelectedAt: selectedAt.toISOString(),
      },
    ]);
    expect(JSON.parse(storage.getItem(ORIA_CORE_RECENT_WORKSPACES_KEY)!)).toEqual({
      version: 1,
      entries: result,
    });
  });

  it('records one newest entry for canonical-equivalent explicit selections', () => {
    const storage = memoryStorage();
    const first = new Date('2026-08-22T01:00:00.000Z');
    const second = new Date('2026-08-22T02:00:00.000Z');

    recordOriaCoreRecentWorkspace(
      { rootPath: '/repo/app/./', profile: null, logicalProjectId: 'logical-a', selectedAt: first },
      storage
    );
    const result = recordOriaCoreRecentWorkspace(
      { rootPath: '/repo/app', profile: 'work', logicalProjectId: 'logical-a', selectedAt: second },
      storage
    );

    expect(result).toEqual([
      expect.objectContaining({
        rootPath: '/repo/app',
        profile: 'work',
        logicalProjectId: 'logical-a',
        lastSelectedAt: second.toISOString(),
      }),
    ]);
  });

  it('uses one logical-project and MRU key for raw and canonical UNC roots', () => {
    const storage = memoryStorage();
    const [project] = projectOriaCoreLogicalProjects([
      {
        id: 'unc-project',
        path: '\\\\server\\share\\repo',
        profile: null,
        isAuto: false,
        name: 'UNC project',
        sessionCount: 0,
        lastActive: null,
      },
    ]);

    const [recent] = recordOriaCoreRecentWorkspace(
      {
        rootPath: '//server/share/repo',
        profile: null,
        logicalProjectId: project!.id,
        selectedAt: new Date('2026-08-22T02:00:00.000Z'),
      },
      storage
    );

    expect(recent).toMatchObject({
      logicalRootKey: project!.logicalRootKey,
      rootPath: project!.rootPath,
    });
  });

  it('drops malformed storage and keeps only the newest twenty entries', () => {
    const storage = memoryStorage();
    storage.setItem(ORIA_CORE_RECENT_WORKSPACES_KEY, '{bad json');

    expect(readOriaCoreRecentWorkspaces(storage)).toEqual([]);

    for (let index = 0; index < 22; index += 1) {
      recordOriaCoreRecentWorkspace(
        {
          rootPath: `/repo/${index}`,
          profile: null,
          logicalProjectId: null,
          selectedAt: new Date(index * 1000),
        },
        storage
      );
    }

    const result = readOriaCoreRecentWorkspaces(storage);
    expect(result).toHaveLength(ORIA_CORE_RECENT_WORKSPACES_LIMIT);
    expect(result[0]?.rootPath).toBe('/repo/21');
    expect(result.at(-1)?.rootPath).toBe('/repo/2');
  });

  it.each([
    ['wrong version', JSON.stringify({ version: 2, entries: [] })],
    ['non-array entries', JSON.stringify({ version: 1, entries: {} })],
    [
      'relative root',
      JSON.stringify({
        version: 1,
        entries: [
          {
            logicalRootKey: 'local\0repo/app',
            rootPath: 'repo/app',
            profile: null,
            logicalProjectId: null,
            lastSelectedAt: '2026-08-22T01:02:03.000Z',
          },
        ],
      }),
    ],
    [
      'non-exact timestamp',
      JSON.stringify({
        version: 1,
        entries: [
          {
            logicalRootKey: 'local\0/repo/app',
            rootPath: '/repo/app',
            profile: null,
            logicalProjectId: null,
            lastSelectedAt: '2026-08-22T01:02:03Z',
          },
        ],
      }),
    ],
    [
      'non-null profile',
      JSON.stringify({
        version: 1,
        entries: [
          {
            logicalRootKey: 'local\0/repo/app',
            rootPath: '/repo/app',
            profile: 42,
            logicalProjectId: null,
            lastSelectedAt: '2026-08-22T01:02:03.000Z',
          },
        ],
      }),
    ],
  ])('removes %s instead of exposing a partial snapshot', (_label, raw) => {
    const storage = memoryStorage();
    const removeItem = vi.spyOn(storage, 'removeItem');
    storage.setItem(ORIA_CORE_RECENT_WORKSPACES_KEY, raw);

    expect(readOriaCoreRecentWorkspaces(storage)).toEqual([]);
    expect(removeItem).toHaveBeenCalledWith(ORIA_CORE_RECENT_WORKSPACES_KEY);
    expect(storage.getItem(ORIA_CORE_RECENT_WORKSPACES_KEY)).toBeNull();
  });

  it('orders MRU-matched logical projects newest-first and preserves unmatched order', () => {
    const projectA = logicalProject('project-a', 'local\0/repo/a');
    const projectB = logicalProject('project-b', 'local\0/repo/b');
    const projectC = logicalProject('project-c', 'local\0/repo/c');

    const result = orderOriaCoreLogicalProjectsByRecent(
      [projectB, projectA, projectC],
      [
        {
          logicalRootKey: 'local\0/repo/a',
          rootPath: '/repo/a',
          profile: null,
          logicalProjectId: null,
          lastSelectedAt: '2026-08-22T01:00:00.000Z',
        },
        {
          logicalRootKey: 'local\0/repo/c',
          rootPath: '/repo/c',
          profile: null,
          logicalProjectId: null,
          lastSelectedAt: '2026-08-22T02:00:00.000Z',
        },
      ]
    );

    expect(result).toEqual([projectC, projectA, projectB]);
  });

  it('does not read or write the Hermes sidebar bootstrap key', () => {
    const storage = memoryStorage();
    const sidebarKey = 'new-cc:hermes-sidebar-bootstrap:v3';
    storage.setItem(sidebarKey, 'sentinel');

    recordOriaCoreRecentWorkspace(
      { rootPath: '/repo/app', profile: null, logicalProjectId: null },
      storage
    );

    expect(storage.getItem(sidebarKey)).toBe('sentinel');
    expect(storage.getItem(ORIA_CORE_RECENT_WORKSPACES_KEY)).not.toBeNull();
  });
});
