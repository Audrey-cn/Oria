import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { useOriaCoreProjects } from '../../src/modules/oria-shell/hooks/useOriaCoreProjects';
import { projectOriaCoreProductSessions } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import { projectProvisionalProfileHandoffWorkflows } from '../../src/modules/oria-shell/model/profileHandoffWorkflows';
import {
  projectAuthoritativeOriaCoreTurnQueueNavigationTargets,
  useOriaCoreTurnQueue,
} from '../../src/modules/oria-shell/hooks/useOriaCoreTurnQueue';
import {
  ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
  readOriaCoreSidebarBootstrap,
  writeOriaCoreSidebarProjects,
  writeOriaCoreSidebarSessions,
} from '../../src/modules/oria-shell/model/oriaCoreSidebarBootstrapCache';
import type {
  OriaCoreRuntimeStatusView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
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

function cachedSession(
  id: string,
  overrides: Partial<OriaCoreSessionView> = {}
): OriaCoreSessionView {
  const value = {
    sessionId: id,
    storedSessionId: `stored-${id}`,
    parentSessionId: null,
    title: `Cached ${id}`,
    workspaceKind: 'projectless',
    cwd: null,
    profile: null,
    updatedAt: '2026-08-20T01:02:03.000Z',
    pinned: false,
    semanticArchive: null,
    ...overrides,
  };
  return {
    ...value,
    projectId:
      'projectId' in overrides
        ? (overrides.projectId ?? null)
        : value.workspaceKind === 'project'
          ? `p-${id}`
          : null,
  };
}

function cachedProject(id: string, overrides: Partial<ProjectItem> = {}): ProjectItem {
  return {
    id: `ui-${id}`,
    oriaCoreProjectId: id,
    name: `Cached ${id}`,
    rootPath: `/repo/${id}`,
    profile: null,
    isAuto: false,
    description: '',
    createdAt: new Date('2026-08-19T00:00:00.000Z'),
    updatedAt: new Date('2026-08-20T01:02:03.000Z'),
    ...overrides,
  };
}

function productSession(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    storedSessionId: `stored-${id}`,
    title: id,
    description: '',
    updatedAt: new Date('2026-08-20T01:02:03.000Z'),
    messages: [],
    mode: 'auto',
    pinned: false,
    oriaCoreProfile: null,
    kind: 'root',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

function readyStatus(): OriaCoreRuntimeStatusView {
  return {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  };
}

function installWindow(storage: Storage, oriaCore: Record<string, unknown>) {
  vi.stubGlobal('window', {
    location: { search: '' },
    localStorage: storage,
    electronAPI: { oriaCore },
  });
}

function baseChatApi(overrides: Record<string, unknown> = {}) {
  return {
    getStatus: vi.fn(async () => readyStatus()),
    onEvent: vi.fn(() => vi.fn()),
    onStatus: vi.fn((_listener: (status: OriaCoreRuntimeStatusView) => void) => vi.fn()),
    reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
    listProfiles: vi.fn(async () => []),
    listSessions: vi.fn(async () => []),
    listProfileHandoffWorkflows: vi.fn(async () => ({
      workflows: [],
      handoffs: [],
      tombstones: [],
    })),
    listProjects: vi.fn(async () => []),
    activateSession: vi.fn(async () => undefined),
    activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: null })),
    getHistory: vi.fn(async () => []),
    listApprovals: vi.fn(async () => []),
    ...overrides,
  };
}

describe('Hermes sidebar bootstrap hooks', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('restores cached project rows by durable identity when the project path moved', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions(
      [
        cachedSession('durable-cached-project', {
          workspaceKind: 'project',
          projectId: 'p_repo',
          cwd: '/repo/old-location',
          profile: 'work',
        }),
      ],
      storage
    );
    const persistedProject: ProjectItem = {
      ...cachedProject('repo'),
      id: 'oria-core-project:work:p_repo',
      oriaCoreProjectId: 'p_repo',
      rootPath: '/repo/moved-location',
      profile: 'work',
    };
    writeOriaCoreSidebarProjects([persistedProject], storage);

    const cached = readOriaCoreSidebarBootstrap(storage)!;
    const sidebar = buildSidebarProjection({
      sessions: projectOriaCoreProductSessions({
        status: readyStatus(),
        sessions: cached.sessions,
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
      }),
      projects: cached.projects,
    });

    expect(
      sidebar.projectGroups.find((group) => group.projectId === persistedProject.id)?.sessions
    ).toMatchObject([{ id: 'durable-cached-project' }]);
  });

  it('exposes cached sessions and projects on the first synchronous render without claiming runtime readiness', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('session')], storage);
    writeOriaCoreSidebarProjects(
      [
        cachedProject('project', { rootPath: '/repo/project/./' }),
        cachedProject('project-work', { rootPath: '/repo/project', profile: 'work' }),
        cachedProject('second'),
      ],
      storage
    );
    const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
    const pendingProfiles = deferred<string[]>();
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(() => pendingStatus.promise),
        listProfiles: vi.fn(() => pendingProfiles.promise),
      })
    );
    let first:
      | {
          sessions: string[];
          projects: ReturnType<typeof useOriaCoreProjects>['projects'];
          status: OriaCoreRuntimeStatusView['state'];
          projectLoadState: ReturnType<typeof useOriaCoreProjects>['loadState'];
        }
      | undefined;

    function Harness() {
      const chat = useOriaCoreChat();
      const projects = useOriaCoreProjects({ reportError: vi.fn() });
      first ??= {
        sessions: chat.projection.sessions.map((session) => session.sessionId),
        projects: projects.projects,
        status: chat.projection.status.state,
        projectLoadState: projects.loadState,
      };
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });

    expect(first).toMatchObject({
      sessions: ['session'],
      status: 'starting',
      projectLoadState: 'loading',
    });
    expect(first?.projects.map((project) => project.id)).toEqual([
      'oria-core-logical-project:local%00%2Frepo%2Fproject',
      'oria-core-logical-project:local%00%2Frepo%2Fsecond',
    ]);
    expect(first?.projects).toMatchObject([
      {
        id: 'oria-core-logical-project:local%00%2Frepo%2Fproject',
        logicalRootKey: 'local\0/repo/project',
        rootPath: '/repo/project',
        profile: null,
        bindings: [
          {
            projectId: 'project',
            profile: null,
            rootPath: '/repo/project/./',
            name: 'Cached project',
            isAuto: false,
            lastActive: '2026-08-20T01:02:03.000Z',
          },
          {
            projectId: 'project-work',
            profile: 'work',
            rootPath: '/repo/project',
            name: 'Cached project-work',
            isAuto: false,
            lastActive: '2026-08-20T01:02:03.000Z',
          },
        ],
      },
      {
        id: 'oria-core-logical-project:local%00%2Frepo%2Fsecond',
        logicalRootKey: 'local\0/repo/second',
        rootPath: '/repo/second',
        profile: null,
        bindings: [{ projectId: 'second', profile: null }],
      },
    ]);
  });

  it('waits for a committed session refresh before hydrating turn queues from cached sidebar rows', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('cached-session')], storage);
    const listed = deferred<OriaCoreSessionView[]>();
    const listTurnQueue = vi.fn(async () => ({
      ok: true as const,
      value: {
        profile: null,
        storedSessionId: 'stored-authoritative-session',
        state: 'active' as const,
        revision: 0,
        pauseReason: null,
        items: [],
      },
    }));
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn((input: { archived: 'exclude' | 'only' }) =>
          input.archived === 'only' ? Promise.resolve([]) : listed.promise
        ),
        listTurnQueue,
      })
    );

    function Harness() {
      const chat = useOriaCoreChat();
      const navigationTargets = projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
        chat.sessionsAreAuthoritative,
        chat.projection.sessions
      );
      useOriaCoreTurnQueue(null, null, chat.reportError, navigationTargets);
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });

    expect(listTurnQueue).not.toHaveBeenCalled();

    await act(async () => {
      listed.resolve([cachedSession('authoritative-session')]);
      await listed.promise;
    });

    expect(listTurnQueue).toHaveBeenCalledTimes(1);
    expect(listTurnQueue).toHaveBeenCalledWith('authoritative-session');
  });

  it('permits an empty committed refresh without hydrating a cached turn queue', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('cached-session')], storage);
    const listed = deferred<OriaCoreSessionView[]>();
    const listTurnQueue = vi.fn();
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn((input: { archived: 'exclude' | 'only' }) =>
          input.archived === 'only' ? Promise.resolve([]) : listed.promise
        ),
        listTurnQueue,
      })
    );

    function Harness() {
      const chat = useOriaCoreChat();
      const navigationTargets = projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
        chat.sessionsAreAuthoritative,
        chat.projection.sessions
      );
      useOriaCoreTurnQueue(null, null, chat.reportError, navigationTargets);
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });

    expect(listTurnQueue).not.toHaveBeenCalled();

    await act(async () => {
      listed.resolve([]);
      await listed.promise;
    });

    expect(listTurnQueue).not.toHaveBeenCalled();
  });

  it('marks an empty committed refresh authoritative so a later authoritative session hydrates its queue', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('cached-session')], storage);
    const firstList = deferred<OriaCoreSessionView[]>();
    const listTurnQueue = vi.fn(async () => ({
      ok: true as const,
      value: {
        profile: null,
        storedSessionId: 'stored-later-session',
        state: 'active' as const,
        revision: 0,
        pauseReason: null,
        items: [],
      },
    }));
    let listedCount = 0;
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn((input: { archived: 'exclude' | 'only' }) => {
          if (input.archived === 'only') return Promise.resolve([]);
          listedCount += 1;
          return listedCount === 1
            ? firstList.promise
            : Promise.resolve([cachedSession('later-authoritative-session')]);
        }),
        listTurnQueue,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      const navigationTargets = projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
        chat.sessionsAreAuthoritative,
        chat.projection.sessions
      );
      useOriaCoreTurnQueue(null, null, chat.reportError, navigationTargets);
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(chat.sessionsAreAuthoritative).toBe(false);

    await act(async () => {
      firstList.resolve([]);
      await firstList.promise;
    });
    expect(chat.sessionsAreAuthoritative).toBe(true);
    expect(listTurnQueue).not.toHaveBeenCalled();

    await act(async () => {
      await chat.reloadSessions();
    });
    expect(listTurnQueue).toHaveBeenCalledWith('later-authoritative-session');
  });

  it('does not authorize cached session rows when the first refresh fails', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('cached-session')], storage);
    const firstList = deferred<OriaCoreSessionView[]>();
    const listTurnQueue = vi.fn();
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn((input: { archived: 'exclude' | 'only' }) =>
          input.archived === 'only' ? Promise.resolve([]) : firstList.promise
        ),
        listTurnQueue,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      const navigationTargets = projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
        chat.sessionsAreAuthoritative,
        chat.projection.sessions
      );
      useOriaCoreTurnQueue(null, null, chat.reportError, navigationTargets);
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      firstList.reject(new Error('session.list unavailable'));
      await firstList.promise.catch(() => undefined);
    });

    expect(chat.sessionsAreAuthoritative).toBe(false);
    expect(listTurnQueue).not.toHaveBeenCalled();
  });

  it('does not authorize cached session rows when the first refresh becomes stale', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('cached-session')], storage);
    const firstList = deferred<OriaCoreSessionView[]>();
    const replacementList = deferred<OriaCoreSessionView[]>();
    const listTurnQueue = vi.fn();
    let listedCount = 0;
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn((input: { archived: 'exclude' | 'only' }) => {
          if (input.archived === 'only') return Promise.resolve([]);
          listedCount += 1;
          return listedCount === 1 ? firstList.promise : replacementList.promise;
        }),
        listTurnQueue,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      const navigationTargets = projectAuthoritativeOriaCoreTurnQueueNavigationTargets(
        chat.sessionsAreAuthoritative,
        chat.projection.sessions
      );
      useOriaCoreTurnQueue(null, null, chat.reportError, navigationTargets);
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      void chat.reloadSessions();
      await Promise.resolve();
    });
    expect(listedCount).toBe(2);

    await act(async () => {
      firstList.resolve([cachedSession('stale-session')]);
      await firstList.promise;
    });

    expect(chat.sessionsAreAuthoritative).toBe(false);
    expect(listTurnQueue).not.toHaveBeenCalled();
  });

  it('projects a complete cached handoff chain as one pinned provisional workflow', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions(
      [
        cachedSession('workflow-root', {
          storedSessionId: 'stored-root',
          title: 'Pinned root',
          pinned: true,
          workflowId: 'workflow-1',
          handoffOrdinal: 0,
        }),
        cachedSession('workflow-continuation', {
          storedSessionId: 'stored-continuation',
          title: 'Continuation',
          profile: 'work',
          workflowId: 'workflow-1',
          handoffId: 'handoff-1',
          handoffFrom: { profile: null, storedSessionId: 'stored-root' },
          handoffOrdinal: 1,
        }),
      ],
      storage
    );
    const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
    installWindow(storage, baseChatApi({ getStatus: vi.fn(() => pendingStatus.promise) }));
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });

    const productSessions = projectOriaCoreProductSessions(chat.projection);
    const sidebar = buildSidebarProjection({
      sessions: productSessions,
      projects: [],
      profileHandoffWorkflows: chat.profileHandoffWorkflows,
    });
    expect(chat.profileHandoffWorkflows).toMatchObject([
      {
        workflowId: 'workflow-1',
        root: { profile: null, storedSessionId: 'stored-root' },
        segments: [
          { sessionId: 'workflow-root', ordinal: 0 },
          { sessionId: 'workflow-continuation', ordinal: 1 },
        ],
      },
    ]);
    expect(sidebar.pinnedItems.map((item) => item.kind)).toEqual(['workflow']);
    expect(sidebar.pinnedWorkflowGroups).toHaveLength(1);
    expect(sidebar.pinnedSessions).toEqual([]);
    expect(sidebar.recentItems).toEqual([]);
    expect(sidebar.projectGroups.flatMap((group) => group.items)).toEqual([]);
  });

  it('rejects duplicate durable identities before sidebar partitioning', () => {
    const sessions = [
      productSession('a-unpinned-duplicate', {
        storedSessionId: 'stored-root',
        workflowId: 'duplicate-workflow',
        handoffOrdinal: 0,
      }),
      productSession('z-pinned-root', {
        storedSessionId: 'stored-root',
        pinned: true,
        workflowId: 'duplicate-workflow',
        handoffOrdinal: 0,
      }),
      productSession('continuation', {
        storedSessionId: 'stored-continuation',
        workflowId: 'duplicate-workflow',
        handoffId: 'handoff-1',
        handoffFrom: { profile: null, storedSessionId: 'stored-root' },
        handoffOrdinal: 1,
      }),
    ];
    const workflows = projectProvisionalProfileHandoffWorkflows(sessions);
    const sidebar = buildSidebarProjection({
      sessions,
      projects: [],
      profileHandoffWorkflows: workflows,
    });

    expect(workflows).toEqual([]);
    expect(sidebar.workflowGroups).toEqual([]);
    expect(sidebar.pinnedItems).toMatchObject([
      { kind: 'session', session: { id: 'z-pinned-root' } },
    ]);
    expect(sidebar.recentItems.map((item) => item.kind)).toEqual(['session', 'session']);
    expect(
      [...sidebar.pinnedSessions, ...sidebar.recentSessions].map((session) => session.id).sort()
    ).toEqual(['a-unpinned-duplicate', 'continuation', 'z-pinned-root']);
  });

  it.each([
    [
      'whitespace workflow identity',
      [
        productSession('root', { workflowId: '   ', handoffOrdinal: 0 }),
        productSession('continuation', {
          workflowId: '   ',
          handoffId: 'handoff-1',
          handoffFrom: { profile: null, storedSessionId: 'stored-root' },
          handoffOrdinal: 1,
        }),
      ],
    ],
    [
      'ambiguous roots',
      [
        productSession('root-a', { workflowId: 'workflow', handoffOrdinal: 0 }),
        productSession('root-b', { workflowId: 'workflow', handoffOrdinal: 0 }),
      ],
    ],
    [
      'noncontiguous ordinals',
      [
        productSession('root', { workflowId: 'workflow', handoffOrdinal: 0 }),
        productSession('continuation', {
          workflowId: 'workflow',
          handoffId: 'handoff-2',
          handoffFrom: { profile: null, storedSessionId: 'stored-root' },
          handoffOrdinal: 2,
        }),
      ],
    ],
    [
      'duplicate handoff identities',
      [
        productSession('root', { workflowId: 'workflow', handoffOrdinal: 0 }),
        productSession('continuation-1', {
          workflowId: 'workflow',
          handoffId: 'same-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-root' },
          handoffOrdinal: 1,
        }),
        productSession('continuation-2', {
          workflowId: 'workflow',
          handoffId: 'same-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-continuation-1' },
          handoffOrdinal: 2,
        }),
      ],
    ],
    [
      'self source',
      [
        productSession('root', { workflowId: 'workflow', handoffOrdinal: 0 }),
        productSession('continuation', {
          workflowId: 'workflow',
          handoffId: 'handoff-1',
          handoffFrom: { profile: null, storedSessionId: 'stored-continuation' },
          handoffOrdinal: 1,
        }),
      ],
    ],
    [
      'source ordinal that is not earlier than its child',
      [
        productSession('root', { workflowId: 'workflow', handoffOrdinal: 0 }),
        productSession('later-source', {
          workflowId: 'workflow',
          handoffId: 'handoff-2',
          handoffFrom: { profile: null, storedSessionId: 'stored-root' },
          handoffOrdinal: 2,
        }),
        productSession('earlier-child', {
          workflowId: 'workflow',
          handoffId: 'handoff-1',
          handoffFrom: { profile: null, storedSessionId: 'stored-later-source' },
          handoffOrdinal: 1,
        }),
      ],
    ],
    [
      'disconnected cycle',
      [
        productSession('root', { workflowId: 'workflow', handoffOrdinal: 0 }),
        productSession('cycle-a', {
          workflowId: 'workflow',
          handoffId: 'handoff-a',
          handoffFrom: { profile: null, storedSessionId: 'stored-cycle-b' },
          handoffOrdinal: 1,
        }),
        productSession('cycle-b', {
          workflowId: 'workflow',
          handoffId: 'handoff-b',
          handoffFrom: { profile: null, storedSessionId: 'stored-cycle-a' },
          handoffOrdinal: 2,
        }),
      ],
    ],
  ])('rejects provisional workflow metadata with %s', (_label, sessions) => {
    expect(projectProvisionalProfileHandoffWorkflows(sessions)).toEqual([]);
  });

  it('strips a cap-truncated workflow so every retained root remains an ordinary row', () => {
    const storage = memoryStorage();
    const baseTime = Date.parse('2026-08-20T12:00:00.000Z');
    const chain = Array.from({ length: 501 }, (_, ordinal) =>
      cachedSession(`chain-${String(ordinal).padStart(3, '0')}`, {
        storedSessionId: `stored-chain-${ordinal}`,
        updatedAt: new Date(baseTime - ordinal).toISOString(),
        workflowId: 'truncated-workflow',
        ...(ordinal === 0
          ? { handoffOrdinal: 0 }
          : {
              handoffId: `handoff-${ordinal}`,
              handoffFrom: { profile: null, storedSessionId: `stored-chain-${ordinal - 1}` },
              handoffOrdinal: ordinal,
            }),
      })
    );
    writeOriaCoreSidebarSessions(chain, storage);
    const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
    installWindow(storage, baseChatApi({ getStatus: vi.fn(() => pendingStatus.promise) }));
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    const cached = readOriaCoreSidebarBootstrap(storage)!;
    const sidebar = buildSidebarProjection({
      sessions: projectOriaCoreProductSessions(chat.projection),
      projects: [],
      profileHandoffWorkflows: chat.profileHandoffWorkflows,
    });

    expect(cached.sessions).toHaveLength(500);
    expect(cached.sessions.every((session) => session.workflowId === undefined)).toBe(true);
    expect(chat.profileHandoffWorkflows).toEqual([]);
    expect(sidebar.workflowGroups).toEqual([]);
    expect(sidebar.recentSessions).toHaveLength(500);
  });

  it.each([-1, 1.5])(
    'retains every safe row when the public writer receives handoff ordinal %s',
    (handoffOrdinal) => {
      const storage = memoryStorage();
      writeOriaCoreSidebarSessions(
        [
          cachedSession('invalid-ordinal-root', {
            storedSessionId: 'stored-invalid-ordinal-root',
            pinned: true,
            workflowId: 'invalid-ordinal-workflow',
            handoffOrdinal: 0,
          }),
          cachedSession('invalid-ordinal-continuation', {
            storedSessionId: 'stored-invalid-ordinal-continuation',
            workflowId: 'invalid-ordinal-workflow',
            handoffId: 'invalid-ordinal-handoff',
            handoffFrom: {
              profile: null,
              storedSessionId: 'stored-invalid-ordinal-root',
            },
            handoffOrdinal,
          }),
        ],
        storage
      );
      const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
      installWindow(storage, baseChatApi({ getStatus: vi.fn(() => pendingStatus.promise) }));
      let chat!: ReturnType<typeof useOriaCoreChat>;

      function Harness() {
        chat = useOriaCoreChat();
        return null;
      }

      act(() => {
        renderer = create(<Harness />);
      });
      const raw = JSON.parse(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!) as {
        version: number;
        sessions: Array<Record<string, unknown>>;
      };
      const sidebar = buildSidebarProjection({
        sessions: projectOriaCoreProductSessions(chat.projection),
        projects: [],
        profileHandoffWorkflows: chat.profileHandoffWorkflows,
      });

      expect(raw.version).toBe(3);
      expect(raw.sessions.map((session) => session.sessionId).sort()).toEqual([
        'invalid-ordinal-continuation',
        'invalid-ordinal-root',
      ]);
      expect(
        raw.sessions.every(
          (session) =>
            !('workflowId' in session) &&
            !('handoffId' in session) &&
            !('handoffFrom' in session) &&
            !('handoffOrdinal' in session)
        )
      ).toBe(true);
      expect(chat.profileHandoffWorkflows).toEqual([]);
      expect(sidebar.workflowGroups).toEqual([]);
      expect(sidebar.pinnedSessions.map((session) => session.id)).toEqual(['invalid-ordinal-root']);
      expect(sidebar.recentSessions.map((session) => session.id)).toEqual([
        'invalid-ordinal-continuation',
      ]);
    }
  );

  it.each([
    [
      'an unknowable workflow association',
      () => [
        cachedSession('poison-root', {
          storedSessionId: 'stored-poison-root',
          pinned: true,
          updatedAt: '2026-08-20T03:00:00.000Z',
          workflowId: 'poison-workflow',
          handoffOrdinal: 0,
        }),
        {
          ...cachedSession('unknown-workflow-member', {
            storedSessionId: 'stored-unknown-workflow-member',
            updatedAt: '2026-08-20T02:00:00.000Z',
            handoffId: 'unknown-workflow-handoff',
            handoffFrom: { profile: null, storedSessionId: 'stored-poison-root' },
            handoffOrdinal: 1,
          }),
          workflowId: { malformed: true },
        } as unknown as OriaCoreSessionView,
        cachedSession('residual-continuation', {
          storedSessionId: 'stored-residual-continuation',
          updatedAt: '2026-08-20T01:00:00.000Z',
          workflowId: 'poison-workflow',
          handoffId: 'residual-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-poison-root' },
          handoffOrdinal: 1,
        }),
      ],
      'poison-root',
      ['poison-root', 'residual-continuation', 'unknown-workflow-member'],
    ],
    [
      'an invalid handoff ID on ordinal zero',
      () => [
        {
          ...cachedSession('invalid-id-root', {
            storedSessionId: 'stored-invalid-id-root',
            pinned: true,
            updatedAt: '2026-08-20T02:00:00.000Z',
            workflowId: 'invalid-id-workflow',
            handoffOrdinal: 0,
          }),
          handoffId: 7,
        } as unknown as OriaCoreSessionView,
        cachedSession('invalid-id-continuation', {
          storedSessionId: 'stored-invalid-id-continuation',
          updatedAt: '2026-08-20T01:00:00.000Z',
          workflowId: 'invalid-id-workflow',
          handoffId: 'valid-id-continuation-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-invalid-id-root' },
          handoffOrdinal: 1,
        }),
      ],
      'invalid-id-root',
      ['invalid-id-continuation', 'invalid-id-root'],
    ],
    [
      'an invalid handoff source on ordinal zero',
      () => [
        {
          ...cachedSession('invalid-source-root', {
            storedSessionId: 'stored-invalid-source-root',
            pinned: true,
            updatedAt: '2026-08-20T02:00:00.000Z',
            workflowId: 'invalid-source-workflow',
            handoffOrdinal: 0,
          }),
          handoffFrom: 'not-an-identity',
        } as unknown as OriaCoreSessionView,
        cachedSession('invalid-source-continuation', {
          storedSessionId: 'stored-invalid-source-continuation',
          updatedAt: '2026-08-20T01:00:00.000Z',
          workflowId: 'invalid-source-workflow',
          handoffId: 'valid-source-continuation-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-invalid-source-root' },
          handoffOrdinal: 1,
        }),
      ],
      'invalid-source-root',
      ['invalid-source-continuation', 'invalid-source-root'],
    ],
    [
      'a numeric-zero workflow association',
      () => [
        cachedSession('falsy-root', {
          storedSessionId: 'stored-falsy-root',
          pinned: true,
          updatedAt: '2026-08-20T03:00:00.000Z',
          workflowId: 'falsy-residual-workflow',
          handoffOrdinal: 0,
        }),
        cachedSession('falsy-continuation', {
          storedSessionId: 'stored-falsy-continuation',
          updatedAt: '2026-08-20T02:00:00.000Z',
          workflowId: 'falsy-residual-workflow',
          handoffId: 'falsy-residual-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-falsy-root' },
          handoffOrdinal: 1,
        }),
        {
          ...cachedSession('zero-workflow-evidence', {
            updatedAt: '2026-08-20T01:00:00.000Z',
          }),
          workflowId: 0,
        } as unknown as OriaCoreSessionView,
      ],
      'falsy-root',
      ['falsy-continuation', 'falsy-root', 'zero-workflow-evidence'],
    ],
    [
      'a numeric-zero handoff ID on ordinal zero',
      () => [
        {
          ...cachedSession('zero-id-root', {
            storedSessionId: 'stored-zero-id-root',
            pinned: true,
            updatedAt: '2026-08-20T02:00:00.000Z',
            workflowId: 'zero-id-workflow',
            handoffOrdinal: 0,
          }),
          handoffId: 0,
        } as unknown as OriaCoreSessionView,
        cachedSession('zero-id-continuation', {
          storedSessionId: 'stored-zero-id-continuation',
          updatedAt: '2026-08-20T01:00:00.000Z',
          workflowId: 'zero-id-workflow',
          handoffId: 'zero-id-valid-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-zero-id-root' },
          handoffOrdinal: 1,
        }),
      ],
      'zero-id-root',
      ['zero-id-continuation', 'zero-id-root'],
    ],
    [
      'a null handoff source on ordinal zero',
      () => [
        {
          ...cachedSession('null-source-root', {
            storedSessionId: 'stored-null-source-root',
            pinned: true,
            updatedAt: '2026-08-20T02:00:00.000Z',
            workflowId: 'null-source-workflow',
            handoffOrdinal: 0,
          }),
          handoffFrom: null,
        } as unknown as OriaCoreSessionView,
        cachedSession('null-source-continuation', {
          storedSessionId: 'stored-null-source-continuation',
          updatedAt: '2026-08-20T01:00:00.000Z',
          workflowId: 'null-source-workflow',
          handoffId: 'null-source-valid-handoff',
          handoffFrom: { profile: null, storedSessionId: 'stored-null-source-root' },
          handoffOrdinal: 1,
        }),
      ],
      'null-source-root',
      ['null-source-continuation', 'null-source-root'],
    ],
  ])(
    'keeps truthful ordinary partitions when cached metadata contains %s',
    (_label, createSessions, pinnedId, expectedIds) => {
      const storage = memoryStorage();
      writeOriaCoreSidebarSessions(createSessions(), storage);
      const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
      installWindow(storage, baseChatApi({ getStatus: vi.fn(() => pendingStatus.promise) }));
      let chat!: ReturnType<typeof useOriaCoreChat>;

      function Harness() {
        chat = useOriaCoreChat();
        return null;
      }

      act(() => {
        renderer = create(<Harness />);
      });
      const raw = JSON.parse(storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!) as {
        sessions: Array<Record<string, unknown>>;
      };
      const sidebar = buildSidebarProjection({
        sessions: projectOriaCoreProductSessions(chat.projection),
        projects: [],
        profileHandoffWorkflows: chat.profileHandoffWorkflows,
      });

      expect(raw.sessions.map((entry) => entry.sessionId).sort()).toEqual(expectedIds);
      expect(
        raw.sessions.every(
          (entry) =>
            !('workflowId' in entry) &&
            !('handoffId' in entry) &&
            !('handoffFrom' in entry) &&
            !('handoffOrdinal' in entry)
        )
      ).toBe(true);
      expect(chat.profileHandoffWorkflows).toEqual([]);
      expect(sidebar.workflowGroups).toEqual([]);
      expect(sidebar.pinnedSessions.map((session) => session.id)).toEqual([pinnedId]);
      expect(
        [...sidebar.pinnedSessions, ...sidebar.recentSessions].map((session) => session.id).sort()
      ).toEqual(expectedIds);
    }
  );

  it('uses cached stored identity to reject a mismatched first-frame handoff source', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions(
      [
        cachedSession('identity-root', {
          storedSessionId: 'changed-root-stored-id',
          workflowId: 'identity-workflow',
          handoffOrdinal: 0,
        }),
        cachedSession('identity-continuation', {
          storedSessionId: 'continuation-stored-id',
          workflowId: 'identity-workflow',
          handoffId: 'identity-handoff',
          handoffFrom: { profile: null, storedSessionId: 'expected-root-stored-id' },
          handoffOrdinal: 1,
        }),
      ],
      storage
    );
    const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
    installWindow(storage, baseChatApi({ getStatus: vi.fn(() => pendingStatus.promise) }));
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    const sidebar = buildSidebarProjection({
      sessions: projectOriaCoreProductSessions(chat.projection),
      projects: [],
      profileHandoffWorkflows: chat.profileHandoffWorkflows,
    });

    expect(chat.profileHandoffWorkflows).toEqual([]);
    expect(sidebar.workflowGroups).toEqual([]);
    expect(sidebar.recentSessions.map((session) => session.id).sort()).toEqual([
      'identity-continuation',
      'identity-root',
    ]);
  });

  it('lets an authoritative empty catalog supersede the first-frame provisional workflow', async () => {
    const storage = memoryStorage();
    const sessions = [
      cachedSession('catalog-root', {
        storedSessionId: 'catalog-root-stored',
        workflowId: 'catalog-workflow',
        handoffOrdinal: 0,
      }),
      cachedSession('catalog-continuation', {
        storedSessionId: 'catalog-continuation-stored',
        workflowId: 'catalog-workflow',
        handoffId: 'catalog-handoff',
        handoffFrom: { profile: null, storedSessionId: 'catalog-root-stored' },
        handoffOrdinal: 1,
      }),
    ];
    writeOriaCoreSidebarSessions(sessions, storage);
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn().mockResolvedValueOnce(sessions).mockResolvedValueOnce([]),
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;
    let firstWorkflowIds: string[] | undefined;

    function Harness() {
      chat = useOriaCoreChat();
      firstWorkflowIds ??= chat.profileHandoffWorkflows.map((workflow) => workflow.workflowId);
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(firstWorkflowIds).toEqual(['catalog-workflow']);
    await vi.waitFor(() => expect(chat.profileHandoffWorkflows).toEqual([]));
  });

  it('retains deterministic provisional grouping when the catalog is main-window unavailable', async () => {
    const storage = memoryStorage();
    const sessions = [
      cachedSession('unavailable-root', {
        storedSessionId: 'unavailable-root-stored',
        workflowId: 'unavailable-workflow',
        handoffOrdinal: 0,
      }),
      cachedSession('unavailable-continuation', {
        storedSessionId: 'unavailable-continuation-stored',
        workflowId: 'unavailable-workflow',
        handoffId: 'unavailable-handoff',
        handoffFrom: { profile: null, storedSessionId: 'unavailable-root-stored' },
        handoffOrdinal: 1,
      }),
    ];
    installWindow(
      storage,
      baseChatApi({
        listSessions: vi.fn().mockResolvedValueOnce(sessions).mockResolvedValueOnce([]),
        listProfileHandoffWorkflows: vi.fn(async () => {
          throw new Error('Main window access required.');
        }),
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => {
      expect(chat.profileHandoffWorkflows.map((workflow) => workflow.workflowId)).toEqual([
        'unavailable-workflow',
      ]);
    });
    expect(chat.error).toBeNull();
  });

  it('leaves an incomplete cached workflow as ordinary rows', () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions(
      [
        cachedSession('orphan-continuation', {
          storedSessionId: 'orphan-stored',
          workflowId: 'incomplete-workflow',
          handoffId: 'orphan-handoff',
          handoffFrom: { profile: null, storedSessionId: 'missing-root' },
          handoffOrdinal: 1,
        }),
      ],
      storage
    );
    const pendingStatus = deferred<OriaCoreRuntimeStatusView>();
    installWindow(storage, baseChatApi({ getStatus: vi.fn(() => pendingStatus.promise) }));
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    const sidebar = buildSidebarProjection({
      sessions: projectOriaCoreProductSessions(chat.projection),
      projects: [],
      profileHandoffWorkflows: chat.profileHandoffWorkflows,
    });
    expect(chat.profileHandoffWorkflows).toEqual([]);
    expect(sidebar.recentItems.map((item) => item.kind)).toEqual(['session']);
  });

  it('keeps cached rows provisional when runtime status is invalid or crashed', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('cached-runtime-row')], storage);
    let statusListener!: (status: OriaCoreRuntimeStatusView) => void;
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })),
        onStatus: vi.fn((listener: (status: OriaCoreRuntimeStatusView) => void) => {
          statusListener = listener;
          return vi.fn();
        }),
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual([
      'cached-runtime-row',
    ]);

    act(() => {
      statusListener({
        ...readyStatus(),
        state: 'invalid',
        failure: { code: 'invalid-runtime', message: 'Repair required' },
      });
    });
    expect(chat.projection.status.state).toBe('invalid');
    expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual([
      'cached-runtime-row',
    ]);

    act(() => {
      statusListener({
        ...readyStatus(),
        state: 'crashed',
        failure: { code: 'runtime-crash', message: 'Runtime crashed' },
      });
    });
    expect(chat.projection.status.state).toBe('crashed');
    expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual([
      'cached-runtime-row',
    ]);
  });

  it('seeds cached hydration authority and archive ordering from the first render', async () => {
    const storage = memoryStorage();
    const first = cachedSession('first', {
      storedSessionId: 'stored-first',
      workspaceKind: 'project',
      cwd: '/repo/first',
      updatedAt: '2026-08-20T03:00:00.000Z',
    });
    const selected = cachedSession('selected', {
      storedSessionId: 'stored-selected',
      workspaceKind: 'project',
      cwd: '/repo/selected',
      updatedAt: '2026-08-20T02:00:00.000Z',
    });
    const successor = cachedSession('successor', {
      storedSessionId: 'stored-successor',
      workspaceKind: 'project',
      cwd: '/repo/successor',
      updatedAt: '2026-08-20T01:00:00.000Z',
    });
    writeOriaCoreSidebarSessions([successor, selected, first], storage);
    const activateSession = vi.fn(async () => undefined);
    const activateWorkspace = vi.fn(async (sessionId: string) => ({
      ok: true as const,
      cwd: sessionId === 'selected' ? '/repo/selected' : '/repo/successor',
    }));
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })),
        activateSession,
        activateWorkspace,
        getHistory: vi.fn(async () => [{ role: 'assistant' as const, content: 'cached history' }]),
        setSessionArchived: vi.fn(async () => undefined),
        listSessions: vi.fn().mockResolvedValueOnce([first, successor]).mockResolvedValueOnce([]),
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      await chat.activateSession('selected');
    });

    expect(activateWorkspace).toHaveBeenCalledWith('selected');
    expect(chat.projection.messages[0]?.timestamp).toBe('2026-08-20T02:00:00.000Z');
    expect(
      chat.isSessionCloseReceiptCurrent({
        status: 'committed',
        successor: { publicSessionId: 'selected', profile: null },
      })
    ).toBe(true);

    await act(async () => {
      await chat.archiveSessions(['selected']);
    });

    expect(activateSession.mock.calls.map(([sessionId]) => sessionId)).toEqual([
      'selected',
      'successor',
    ]);
    expect(activateWorkspace).toHaveBeenLastCalledWith('successor');
  });

  it('successful authoritative refreshes replace cached views and persist empty arrays', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('stale-session')], storage);
    writeOriaCoreSidebarProjects([cachedProject('stale-project')], storage);
    installWindow(storage, baseChatApi());
    let chat!: ReturnType<typeof useOriaCoreChat>;
    let projects!: ReturnType<typeof useOriaCoreProjects>;

    function Harness() {
      chat = useOriaCoreChat();
      projects = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => {
      expect(chat.projection.status.state).toBe('ready');
      expect(chat.projection.sessions).toEqual([]);
      expect(projects.projects).toEqual([]);
      expect(projects.loadState).toBe('ready');
      expect(projects.error).toBeNull();
      expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({ sessions: [], projects: [] });
    });
  });

  it('retains cached views and exposes existing errors when authoritative refresh fails', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('retained-session')], storage);
    writeOriaCoreSidebarProjects(
      [
        cachedProject('retained-project', { rootPath: '/repo/retained-project/./' }),
        cachedProject('retained-work', {
          rootPath: '/repo/retained-project',
          profile: 'work',
        }),
      ],
      storage
    );
    const listProfiles = vi.fn(async () => {
      throw new Error('Hermes metadata unavailable');
    });
    installWindow(storage, baseChatApi({ listProfiles }));
    let chat!: ReturnType<typeof useOriaCoreChat>;
    let projects!: ReturnType<typeof useOriaCoreProjects>;

    function Harness() {
      chat = useOriaCoreChat();
      projects = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => {
      expect(chat.error).toBe('Hermes metadata unavailable');
      expect(projects.error).toBe('Hermes metadata unavailable');
      expect(projects.loadState).toBe('error');
    });

    expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual([
      'retained-session',
    ]);
    expect(projects.projects).toHaveLength(1);
    expect(projects.projects).toMatchObject([
      {
        id: 'oria-core-logical-project:local%00%2Frepo%2Fretained-project',
        logicalRootKey: 'local\0/repo/retained-project',
        rootPath: '/repo/retained-project',
        profile: null,
        bindings: [
          {
            projectId: 'retained-project',
            profile: null,
            rootPath: '/repo/retained-project/./',
          },
          {
            projectId: 'retained-work',
            profile: 'work',
            rootPath: '/repo/retained-project',
          },
        ],
      },
    ]);
    const retainedBootstrap = readOriaCoreSidebarBootstrap(storage);
    expect(retainedBootstrap).toMatchObject({
      sessions: [{ sessionId: 'retained-session' }],
      projects: [
        { id: 'ui-retained-project', oriaCoreProjectId: 'retained-project', profile: null },
        { id: 'ui-retained-work', oriaCoreProjectId: 'retained-work', profile: 'work' },
      ],
    });
  });

  it('prevents an older project refresh from overwriting newer view state or cache', async () => {
    const storage = memoryStorage();
    const older = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const newer = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const listProjects = vi
      .fn()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })),
        listProjects,
      })
    );
    let projects!: ReturnType<typeof useOriaCoreProjects>;

    function Harness() {
      projects = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    let newerRefresh!: Promise<ProjectItem[] | null>;
    await act(async () => {
      newerRefresh = projects.refresh();
      await Promise.resolve();
    });
    newer.resolve([
      {
        id: 'newer',
        path: '/repo/newer',
        profile: null,
        isAuto: false,
        name: 'Newer',
        sessionCount: 0,
        lastActive: '2026-08-21T00:00:00.000Z',
      },
    ]);
    await act(async () => {
      await newerRefresh;
    });
    older.resolve([
      {
        id: 'older',
        path: '/repo/older',
        profile: null,
        isAuto: false,
        name: 'Older',
        sessionCount: 0,
        lastActive: '2026-08-20T00:00:00.000Z',
      },
    ]);
    await act(async () => {
      await Promise.resolve();
    });

    expect(projects.projects.map((project) => project.oriaCoreProjectId)).toEqual(['newer']);
    expect(projects.loadState).toBe('ready');
    expect(projects.error).toBeNull();
    expect(
      readOriaCoreSidebarBootstrap(storage)?.projects.map((project) => project.oriaCoreProjectId)
    ).toEqual(['newer']);
  });

  it('prevents an older failed project refresh from overwriting newer ready state', async () => {
    const storage = memoryStorage();
    const older = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const newer = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const reportError = vi.fn();
    const listProjects = vi
      .fn()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    installWindow(storage, baseChatApi({ listProjects }));
    let projects!: ReturnType<typeof useOriaCoreProjects>;

    function Harness() {
      projects = useOriaCoreProjects({ reportError });
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    let newerRefresh!: Promise<ProjectItem[] | null>;
    await act(async () => {
      newerRefresh = projects.refresh();
      await Promise.resolve();
    });
    newer.resolve([
      {
        id: 'newer',
        path: '/repo/newer',
        profile: null,
        isAuto: false,
        name: 'Newer',
        sessionCount: 0,
        lastActive: '2026-08-21T00:00:00.000Z',
      },
    ]);
    await act(async () => {
      await newerRefresh;
    });
    older.reject(new Error('obsolete project failure'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(projects.projects.map((project) => project.oriaCoreProjectId)).toEqual(['newer']);
    expect(projects.loadState).toBe('ready');
    expect(projects.error).toBeNull();
    expect(reportError).not.toHaveBeenCalledWith('obsolete project failure');
  });

  it('moves a failed project retry through loading to ready without exposing the stale error', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarProjects([cachedProject('retained')], storage);
    const retry = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const listProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error('initial project failure'))
      .mockReturnValueOnce(retry.promise);
    installWindow(storage, baseChatApi({ listProjects }));
    let projects!: ReturnType<typeof useOriaCoreProjects>;

    function Harness() {
      projects = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(projects.loadState).toBe('error'));
    const retainedProject = [
      {
        id: 'oria-core-logical-project:local%00%2Frepo%2Fretained',
        logicalRootKey: 'local\0/repo/retained',
        rootPath: '/repo/retained',
        profile: null,
        bindings: [
          {
            projectId: 'retained',
            profile: null,
            rootPath: '/repo/retained',
            name: 'Cached retained',
            isAuto: false,
            lastActive: '2026-08-20T01:02:03.000Z',
          },
        ],
      },
    ];
    expect(projects.projects).toHaveLength(1);
    expect(projects.projects).toMatchObject(retainedProject);

    let pending!: Promise<ProjectItem[] | null>;
    await act(async () => {
      pending = projects.refresh();
      await Promise.resolve();
    });
    expect(projects.loadState).toBe('loading');
    expect(projects.projects).toHaveLength(1);
    expect(projects.projects).toMatchObject(retainedProject);

    retry.resolve([]);
    await act(async () => {
      await pending;
    });
    expect(projects.loadState).toBe('ready');
    expect(projects.projects).toEqual([]);
    expect(projects.error).toBeNull();
  });

  it('prevents an older session refresh from overwriting newer view state or cache', async () => {
    const storage = memoryStorage();
    const olderActive = deferred<OriaCoreSessionView[]>();
    const olderArchived = deferred<OriaCoreSessionView[]>();
    const newerActive = deferred<OriaCoreSessionView[]>();
    const newerArchived = deferred<OriaCoreSessionView[]>();
    const listSessions = vi
      .fn()
      .mockReturnValueOnce(olderActive.promise)
      .mockReturnValueOnce(olderArchived.promise)
      .mockReturnValueOnce(newerActive.promise)
      .mockReturnValueOnce(newerArchived.promise);
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })),
        listSessions,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    let olderRefresh!: Promise<void>;
    let newerRefresh!: Promise<void>;
    await act(async () => {
      olderRefresh = chat.reloadSessions();
      newerRefresh = chat.reloadSessions();
      await Promise.resolve();
      await Promise.resolve();
    });
    newerActive.resolve([cachedSession('newer')]);
    newerArchived.resolve([]);
    await act(async () => {
      await newerRefresh;
    });
    olderActive.resolve([cachedSession('older')]);
    olderArchived.resolve([]);
    await act(async () => {
      await olderRefresh;
    });

    expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual(['newer']);
    expect(
      readOriaCoreSidebarBootstrap(storage)?.sessions.map((session) => session.sessionId)
    ).toEqual(['newer']);
  });

  it('ignores a late rejection from an older status refresh after a newer refresh commits', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('original')], storage);
    const olderActive = deferred<OriaCoreSessionView[]>();
    const olderArchived = deferred<OriaCoreSessionView[]>();
    const newerActive = deferred<OriaCoreSessionView[]>();
    const newerArchived = deferred<OriaCoreSessionView[]>();
    const listSessions = vi
      .fn()
      .mockReturnValueOnce(olderActive.promise)
      .mockReturnValueOnce(olderArchived.promise)
      .mockReturnValueOnce(newerActive.promise)
      .mockReturnValueOnce(newerArchived.promise);
    let statusListener!: (status: OriaCoreRuntimeStatusView) => void;
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn().mockRejectedValueOnce(new Error('older visible error')),
        onStatus: vi.fn((listener: (status: OriaCoreRuntimeStatusView) => void) => {
          statusListener = listener;
          return vi.fn();
        }),
        listSessions,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(chat.error).toBe('older visible error');

    // Exercise a real overlap, independent of how many microtasks the
    // reconciliation step takes. A user action error has separate ownership.
    await act(async () => statusListener(readyStatus()));
    expect(listSessions).toHaveBeenCalledTimes(2);
    await act(async () => statusListener(readyStatus()));
    expect(listSessions).toHaveBeenCalledTimes(4);
    await act(async () => {
      newerActive.resolve([cachedSession('newer-status')]);
      newerArchived.resolve([]);
    });
    await vi.waitFor(() => {
      expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual([
        'newer-status',
      ]);
      expect(chat.error).toBeNull();
    });

    await act(async () => {
      olderActive.reject(new Error('obsolete refresh failure'));
      olderArchived.resolve([]);
    });

    expect(chat.error).toBeNull();
    expect(chat.projection.sessions.map((session) => session.sessionId)).toEqual(['newer-status']);
    expect(
      readOriaCoreSidebarBootstrap(storage)?.sessions.map((session) => session.sessionId)
    ).toEqual(['newer-status']);
  });

  it('does not publish an unmounted project response to the cache', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarProjects([cachedProject('original')], storage);
    const response = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const listProjects = vi.fn(() => response.promise);
    installWindow(storage, baseChatApi({ listProjects }));

    function Harness() {
      useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(listProjects).toHaveBeenCalledOnce();
    act(() => renderer!.unmount());
    renderer = undefined;
    response.resolve([
      {
        id: 'late',
        path: '/repo/late',
        profile: null,
        isAuto: false,
        name: 'Late',
        sessionCount: 0,
        lastActive: '2026-08-21T00:00:00.000Z',
      },
    ]);
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      readOriaCoreSidebarBootstrap(storage)?.projects.map((project) => project.oriaCoreProjectId)
    ).toEqual(['original']);
  });

  it('does not publish an unmounted project failure to error ownership or cache', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarProjects([cachedProject('original')], storage);
    const response = deferred<
      Array<{
        id: string;
        path: string;
        profile: null;
        isAuto: false;
        name: string;
        sessionCount: number;
        lastActive: string;
      }>
    >();
    const reportError = vi.fn();
    const listProjects = vi.fn(() => response.promise);
    installWindow(storage, baseChatApi({ listProjects }));

    function Harness() {
      useOriaCoreProjects({ reportError });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(listProjects).toHaveBeenCalledOnce();
    act(() => renderer!.unmount());
    renderer = undefined;
    response.reject(new Error('late unmounted project failure'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(reportError).not.toHaveBeenCalled();
    expect(
      readOriaCoreSidebarBootstrap(storage)?.projects.map((project) => project.oriaCoreProjectId)
    ).toEqual(['original']);
  });

  it('does not publish an unmounted session response to the cache', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('original')], storage);
    const active = deferred<OriaCoreSessionView[]>();
    const archived = deferred<OriaCoreSessionView[]>();
    const listSessions = vi
      .fn()
      .mockReturnValueOnce(active.promise)
      .mockReturnValueOnce(archived.promise);
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })),
        listSessions,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = chat.reloadSessions();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => renderer!.unmount());
    renderer = undefined;
    active.resolve([cachedSession('late')]);
    archived.resolve([]);
    await act(async () => {
      await refresh;
    });

    expect(
      readOriaCoreSidebarBootstrap(storage)?.sessions.map((session) => session.sessionId)
    ).toEqual(['original']);
  });

  it('resolves an unmounted rejected session refresh as stale without publishing an error', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('original')], storage);
    const active = deferred<OriaCoreSessionView[]>();
    const archived = deferred<OriaCoreSessionView[]>();
    const listSessions = vi
      .fn()
      .mockReturnValueOnce(active.promise)
      .mockReturnValueOnce(archived.promise);
    installWindow(
      storage,
      baseChatApi({
        getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })),
        listSessions,
      })
    );
    let chat!: ReturnType<typeof useOriaCoreChat>;

    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }

    act(() => {
      renderer = create(<Harness />);
    });
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = chat.reloadSessions();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => renderer!.unmount());
    renderer = undefined;
    active.reject(new Error('late unmounted failure'));
    archived.resolve([]);

    await expect(refresh).resolves.toBeUndefined();
    expect(
      readOriaCoreSidebarBootstrap(storage)?.sessions.map((session) => session.sessionId)
    ).toEqual(['original']);
  });

  it('does not erase the other valid side when one hook writes its authoritative response', async () => {
    const storage = memoryStorage();
    writeOriaCoreSidebarSessions([cachedSession('session')], storage);
    writeOriaCoreSidebarProjects([cachedProject('project')], storage);
    installWindow(
      storage,
      baseChatApi({ getStatus: vi.fn(async () => ({ ...readyStatus(), state: 'starting' })) })
    );
    let projects!: ReturnType<typeof useOriaCoreProjects>;

    function Harness() {
      projects = useOriaCoreProjects({ reportError: vi.fn() });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(projects.projects).toEqual([]));

    const raw = storage.getItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY)!;
    expect(JSON.parse(raw).sessions).toHaveLength(1);
    expect(readOriaCoreSidebarBootstrap(storage)).toMatchObject({
      sessions: [{ sessionId: 'session' }],
      projects: [],
    });
  });
});
