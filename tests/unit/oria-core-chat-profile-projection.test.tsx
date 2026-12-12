import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';

import {
  OriaCoreSessionCreationAuthority,
  useOriaCoreChat,
} from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { selectOriaCoreTurnQueueTargets } from '../../src/modules/oria-shell/hooks/useOriaCoreTurnQueue';
import { projectOriaCoreProductSessions } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';
import type {
  OriaCoreRuntimeStatusView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

function handoffReceipt(
  suffix: string,
  sourceStoredSessionId: string,
  targetStoredSessionId: string
) {
  const committedAt = '2026-08-13T03:00:00.000Z';
  return {
    handoffId: `handoff-${suffix}`,
    workflowId: `workflow-${suffix}`,
    handoffOrdinal: 7,
    source: { profile: null, storedSessionId: sourceStoredSessionId },
    targetProfile: 'work',
    target: { profile: 'work', storedSessionId: targetStoredSessionId },
    context: {
      schemaVersion: 1 as const,
      objective: 'Review',
      originalRequest: 'Review the work',
      facts: [],
      decisions: [],
      completed: [],
      remaining: [],
      risks: [],
      workspace: null,
      attachments: [],
    },
    packageHash: 'a'.repeat(64),
    sourceRevision: 'b'.repeat(64),
    title: `Workflow ${suffix}`,
    status: 'committed' as const,
    error: null,
    preparedAt: committedAt,
    committingAt: committedAt,
    committedAt,
    cancelledAt: null,
    recoveryRequiredAt: null,
    archived: false,
    sourceTombstoneTitle: null,
  };
}

function handoffCatalog(
  suffix: string,
  sourceStoredSessionId: string,
  targetStoredSessionId: string
) {
  const receipt = handoffReceipt(suffix, sourceStoredSessionId, targetStoredSessionId);
  return { workflows: [receipt], handoffs: [receipt], tombstones: [] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sessionView(
  sessionId: string,
  storedSessionId: string,
  title: string,
  profile: string | null = null
): OriaCoreSessionView {
  return {
    sessionId,
    storedSessionId,
    parentSessionId: null,
    title,
    cwd: null,
    workspaceKind: 'projectless',
    profile,
    updatedAt: '2026-08-13T01:00:00.000Z',
    pinned: false,
    semanticArchive: null,
  };
}

function selectionStorage(profile: string | null, storedSessionId: string) {
  let value = JSON.stringify({ profile, storedSessionId });
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
  };
}

function closeReplacementModelCatalog(): OriaCoreModelCatalog {
  return {
    profile: null,
    current: { provider: 'anthropic', model: 'replacement-model' },
    sessionCurrent: null,
    deferred: null,
    refreshedAt: '2026-08-16T04:05:06.000Z',
    providers: [
      {
        slug: 'anthropic',
        name: 'Anthropic',
        source: 'builtin',
        configured: true,
        authenticated: true,
        available: true,
        current: true,
        userDefined: false,
        authKind: 'api_key',
        warning: null,
        models: [
          {
            provider: 'anthropic',
            model: 'replacement-model',
            name: 'Replacement model',
            featured: false,
            supportsFast: true,
            supportsReasoning: true,
            contextWindow: null,
            inputPrice: null,
            outputPrice: null,
            warning: null,
          },
        ],
      },
    ],
  };
}

describe('Hermes chat profile projection', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    useAppStore.getState().updateSettings({ skillCreationMode: 'auto' });
    vi.unstubAllGlobals();
  });

  function installOriaCoreApi(options: { deepLinkSessionId?: string } = {}) {
    let statusListener: ((status: OriaCoreRuntimeStatusView) => void) | undefined;
    const listProfiles = vi.fn(async () => ['work']);
    const listSessions = vi.fn(
      async (options: { archived?: 'exclude' | 'only'; profile?: string }) => {
        const profile = options.profile ?? null;
        if (options.archived === 'only') {
          return profile === 'work'
            ? [
                {
                  sessionId: 'shared-public',
                  storedSessionId: 'stored-work-archive',
                  parentSessionId: null,
                  title: 'Named archived',
                  cwd: '/repo/work-archive',
                  profile: 'work',
                  updatedAt: '2026-08-13T02:00:00.000Z',
                  pinned: false,
                  semanticArchive: null,
                },
              ]
            : [];
        }
        return [
          {
            sessionId: 'shared-public',
            storedSessionId: profile === 'work' ? 'stored-work' : 'stored-launch',
            parentSessionId: null,
            title: profile === 'work' ? 'Named active' : 'Launch active',
            cwd: profile === 'work' ? '/repo/work' : '/repo/launch',
            profile,
            updatedAt: profile === 'work' ? '2026-08-13T01:00:00.000Z' : '2026-08-13T00:00:00.000Z',
            pinned: false,
            semanticArchive: null,
            ...(profile === 'work'
              ? {
                  workflowId: 'workflow-initial',
                  handoffId: 'handoff-initial',
                  handoffFrom: { profile: null, storedSessionId: 'stored-launch' },
                  handoffOrdinal: 1,
                  handoffContext: handoffReceipt('initial', 'stored-launch', 'stored-work').context,
                }
              : {}),
          },
        ];
      }
    );
    const reconcileProfileHandoffs = vi.fn(async () => ({ repaired: [], recoveryRequired: [] }));
    const listProfileHandoffWorkflows = vi.fn(async () =>
      handoffCatalog('initial', 'stored-launch', 'stored-work')
    );
    const activateSession = vi.fn(async () => undefined);
    const getHistory = vi.fn(async () => []);
    const activateWorkspace = vi.fn(async (sessionId: string) => ({
      ok: true as const,
      cwd: sessionId.includes('work') ? '/repo/work' : '/repo/launch',
    }));
    const createSession = vi.fn(async () => ({
      sessionId: 'created-public',
      storedSessionId: 'created-stored',
    }));
    const closeSession = vi.fn(async () => undefined);
    vi.stubGlobal('window', {
      location: {
        search: options.deepLinkSessionId
          ? `?sessionId=${encodeURIComponent(options.deepLinkSessionId)}`
          : '',
      },
      localStorage: selectionStorage(null, 'stored-launch'),
      electronAPI: {
        oriaCore: {
          listProfiles,
          listSessions,
          reconcileProfileHandoffs,
          listProfileHandoffWorkflows,
          getStatus: vi.fn(async () => ({
            state: 'ready',
            version: 'fixture-version',
            commit: 'fixture-commit',
          })),
          onEvent: vi.fn(() => vi.fn()),
          onStatus: vi.fn((listener: (status: OriaCoreRuntimeStatusView) => void) => {
            statusListener = listener;
            return vi.fn();
          }),
          activateSession,
          getHistory,
          listApprovals: vi.fn(async () => []),
          activateWorkspace,
          createSession,
          closeSession,
        },
      },
    });
    return {
      listProfiles,
      listSessions,
      reconcileProfileHandoffs,
      listProfileHandoffWorkflows,
      emitStatus(status: OriaCoreRuntimeStatusView) {
        if (!statusListener) throw new Error('Hermes status listener was not installed.');
        statusListener(status);
      },
      activateSession,
      activateWorkspace,
      closeSession,
      createSession,
      getHistory,
    };
  }

  function installOverlappingRefreshApi(options: {
    suffixes: readonly string[];
    deferredCatalogIndexes: readonly number[];
    omitLaunchSuffixes?: readonly string[];
    archiveLaunchSuffixes?: readonly string[];
    extraSessions?: (suffix: string, profile: string | null) => OriaCoreSessionView[];
    failedActivationIds?: readonly string[];
    stableDurableProfiles?: readonly (string | null)[];
    activeSessions?: (suffix: string, profile: string | null) => OriaCoreSessionView[] | undefined;
    initialPreference?: { profile: string | null; storedSessionId: string };
    deepLinkSessionId?: string;
  }) {
    let statusListener: ((status: OriaCoreRuntimeStatusView) => void) | undefined;
    let sessionListCalls = 0;
    const listSessions = vi.fn(
      async (listOptions: { archived?: 'exclude' | 'only'; profile?: string }) => {
        const refreshIndex = Math.floor(sessionListCalls / 4);
        sessionListCalls += 1;
        const suffix = options.suffixes[refreshIndex]!;
        const profile = listOptions.profile ?? null;
        if (listOptions.archived === 'only') {
          return profile === null && options.archiveLaunchSuffixes?.includes(suffix)
            ? [
                {
                  sessionId: 'launch-public',
                  storedSessionId: `stored-launch-${suffix}`,
                  parentSessionId: null,
                  title: `launch ${suffix}`,
                  cwd: null,
                  workspaceKind: 'projectless' as const,
                  profile: null,
                  updatedAt: '2026-08-13T01:00:00.000Z',
                  pinned: false,
                  semanticArchive: null,
                },
              ]
            : [];
        }
        const suppliedSessions = options.activeSessions?.(suffix, profile);
        if (suppliedSessions) return suppliedSessions;
        if (profile === null && options.omitLaunchSuffixes?.includes(suffix)) {
          return options.extraSessions?.(suffix, profile) ?? [];
        }
        const durableSuffix = options.stableDurableProfiles?.includes(profile) ? 'stable' : suffix;
        return [
          {
            sessionId: profile === 'work' ? 'work-public' : 'launch-public',
            storedSessionId: `stored-${profile ?? 'launch'}-${durableSuffix}`,
            parentSessionId: null,
            title: `${profile ?? 'launch'} ${suffix}`,
            cwd: null,
            workspaceKind: 'projectless' as const,
            profile,
            updatedAt: '2026-08-13T01:00:00.000Z',
            pinned: false,
            semanticArchive: null,
            ...(profile === 'work'
              ? {
                  workflowId: `workflow-${suffix}`,
                  handoffId: `handoff-${suffix}`,
                  handoffFrom: {
                    profile: null,
                    storedSessionId: `stored-launch-${suffix}`,
                  },
                  handoffOrdinal: 7,
                  handoffContext: handoffReceipt(
                    suffix,
                    `stored-launch-${suffix}`,
                    `stored-work-${suffix}`
                  ).context,
                }
              : {}),
          },
          ...(options.extraSessions?.(suffix, profile) ?? []),
        ];
      }
    );
    const deferredCatalogs = new Map<
      number,
      ReturnType<typeof deferred<ReturnType<typeof handoffCatalog>>>
    >();
    let catalogCalls = 0;
    const listProfileHandoffWorkflows = vi.fn(() => {
      const catalogIndex = catalogCalls;
      catalogCalls += 1;
      const suffix = options.suffixes[catalogIndex]!;
      if (!options.deferredCatalogIndexes.includes(catalogIndex)) {
        return Promise.resolve(
          handoffCatalog(suffix, `stored-launch-${suffix}`, `stored-work-${suffix}`)
        );
      }
      const pending = deferred<ReturnType<typeof handoffCatalog>>();
      deferredCatalogs.set(catalogIndex, pending);
      return pending.promise;
    });
    const activateSession = vi.fn(async (sessionId: string) => {
      if (options.failedActivationIds?.includes(sessionId)) {
        throw new Error(`activation failed: ${sessionId}`);
      }
    });
    const submitPrompt = vi.fn(async () => undefined);
    const createSession = vi.fn(async () => ({
      sessionId: 'created-live',
      storedSessionId: 'created-stored',
      workspaceKind: 'projectless' as const,
      cwd: null,
    }));
    vi.stubGlobal('window', {
      location: {
        search: options.deepLinkSessionId
          ? `?sessionId=${encodeURIComponent(options.deepLinkSessionId)}`
          : '',
      },
      localStorage: selectionStorage(
        options.initialPreference?.profile ?? null,
        options.initialPreference?.storedSessionId ??
          `stored-launch-${options.stableDurableProfiles?.includes(null) ? 'stable' : options.suffixes[0]}`
      ),
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn(async () => ['work']),
          listSessions,
          listProfileHandoffWorkflows,
          reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
          getStatus: vi.fn(async () => ({
            state: 'ready',
            version: 'fixture-version',
            commit: 'fixture-commit',
          })),
          onEvent: vi.fn(() => vi.fn()),
          onStatus: vi.fn((listener: (status: OriaCoreRuntimeStatusView) => void) => {
            statusListener = listener;
            return vi.fn();
          }),
          activateSession,
          getHistory: vi.fn(async () => []),
          listApprovals: vi.fn(async () => []),
          activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: '/unused' })),
          createSession,
          closeSession: vi.fn(async () => undefined),
          setSessionArchived: vi.fn(async () => undefined),
          submitPrompt,
          continueFromSemanticArchive: vi.fn(async () => ({
            sessionId: 'continued-public',
            storedSessionId: 'continued-stored',
            archiveId: 'archive-1',
            continuedFromLogicalSessionId: 'shared-public',
            title: 'Continued',
            cwd: null,
            lossy: true as const,
            restored: false as const,
          })),
        },
      },
    });
    return {
      activateSession,
      createSession,
      submitPrompt,
      deferredCatalogs,
      emitReady() {
        if (!statusListener) throw new Error('Hermes status listener was not installed.');
        statusListener({
          state: 'ready',
          version: 'fixture-version',
          commit: 'fixture-commit',
        });
      },
      resolveCatalog(index: number) {
        const pending = deferredCatalogs.get(index);
        if (!pending) throw new Error(`Hermes catalog ${index} is not pending.`);
        const suffix = options.suffixes[index]!;
        pending.resolve(handoffCatalog(suffix, `stored-launch-${suffix}`, `stored-work-${suffix}`));
      },
    };
  }

  it('retries a failed first reconciliation on the next ready epoch before publishing one snapshot', async () => {
    const api = installOriaCoreApi();
    api.reconcileProfileHandoffs
      .mockRejectedValueOnce(new Error('reconciliation unavailable'))
      .mockResolvedValueOnce({ repaired: [], recoveryRequired: [] });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.error).toBe('reconciliation unavailable'));

    expect(latest.projection.sessions).toEqual([]);
    expect(latest.profileHandoffWorkflows).toEqual([]);
    expect(api.listSessions).not.toHaveBeenCalled();
    expect(api.listProfileHandoffWorkflows).not.toHaveBeenCalled();

    await act(async () => {
      api.emitStatus({
        state: 'ready',
        version: 'fixture-version',
        commit: 'fixture-commit',
      });
    });
    await vi.waitFor(() => expect(latest.projection.sessions).toHaveLength(2));

    expect(api.reconcileProfileHandoffs).toHaveBeenCalledTimes(2);
    expect(api.listProfileHandoffWorkflows).toHaveBeenCalledOnce();
    expect(latest.profileHandoffWorkflows[0]?.segments.map((segment) => segment.title)).toEqual([
      'Launch active',
      'Named active',
    ]);
  });

  it('refreshes launch and every named profile for active and archived sessions without collapsing equal public ids', async () => {
    const {
      listProfiles,
      listSessions,
      reconcileProfileHandoffs,
      listProfileHandoffWorkflows,
      emitStatus,
    } = installOriaCoreApi({ deepLinkSessionId: 'shared-public' });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.sessions).toHaveLength(2));

    expect(listProfiles).toHaveBeenCalledOnce();
    expect(listSessions).toHaveBeenCalledTimes(4);
    expect(listSessions.mock.calls.map(([options]) => options)).toEqual(
      expect.arrayContaining([
        { archived: 'exclude', profile: null },
        { archived: 'only', profile: null },
        { archived: 'exclude', profile: 'work' },
        { archived: 'only', profile: 'work' },
      ])
    );
    expect(latest.projection.sessions.map((session) => session.title)).toEqual([
      'Launch active',
      'Named active',
    ]);
    expect(new Set(latest.projection.sessions.map((session) => session.sessionId)).size).toBe(2);
    expect(latest.archivedSessions.map((session) => session.title)).toEqual(['Named archived']);
    expect(
      new Set(
        [...latest.projection.sessions, ...latest.archivedSessions].map(
          (session) => session.sessionId
        )
      ).size
    ).toBe(3);
    expect(latest.profileHandoffWorkflows).toHaveLength(1);
    expect(latest.profileHandoffWorkflows[0]?.segments.map((segment) => segment.title)).toEqual([
      'Launch active',
      'Named active',
    ]);
    expect(reconcileProfileHandoffs).toHaveBeenCalledOnce();
    expect(reconcileProfileHandoffs.mock.invocationCallOrder[0]).toBeLessThan(
      listProfileHandoffWorkflows.mock.invocationCallOrder[0]!
    );
    expect(Math.max(...listSessions.mock.invocationCallOrder)).toBeLessThan(
      listProfileHandoffWorkflows.mock.invocationCallOrder[0]!
    );
    expect(latest.queueOwner).toEqual({ sessionId: 'shared-public', profile: null });

    const firstIds = latest.projection.sessions.map((session) => session.sessionId);
    await act(async () => {
      await latest.reloadSessions();
    });
    expect(latest.projection.sessions.map((session) => session.sessionId)).toEqual(firstIds);
    expect(reconcileProfileHandoffs).toHaveBeenCalledOnce();
    expect(listProfileHandoffWorkflows).toHaveBeenCalledTimes(2);

    await act(async () => {
      emitStatus({
        state: 'ready',
        version: 'fixture-version',
        commit: 'fixture-commit',
      });
    });
    await vi.waitFor(() => expect(listProfileHandoffWorkflows).toHaveBeenCalledTimes(3));
    expect(reconcileProfileHandoffs).toHaveBeenCalledOnce();
  });

  it.each(['auto', 'curated'] as const)(
    'canonicalizes the runtime default Profile to the renderer launch Profile in %s mode',
    async (mode) => {
      const api = installOriaCoreApi({ deepLinkSessionId: 'shared-public' });
      api.createSession.mockResolvedValueOnce({
        sessionId: 'created-public',
        storedSessionId: 'created-stored',
        workspaceKind: 'projectless',
        cwd: null,
        profile: 'default',
      });
      let latest!: ReturnType<typeof useOriaCoreChat>;
      function Harness() {
        latest = useOriaCoreChat();
        return null;
      }

      await act(async () => {
        renderer = create(<Harness />);
      });
      await vi.waitFor(() =>
        expect(latest.queueOwner).toEqual({ sessionId: 'shared-public', profile: null })
      );

      await act(async () => {
        useAppStore.getState().updateSettings({ skillCreationMode: mode });
        await latest.createSession({ workspaceKind: 'projectless' });
      });

      expect(api.createSession).toHaveBeenCalledWith({
        workspaceKind: 'projectless',
        workbenchStyle: true,
        ...(mode === 'curated' ? { skillCreationMode: 'curated' } : {}),
      });
      expect(latest.projection.activeSessionId).toBe('created-public');
      expect(
        latest.projection.sessions.find((session) => session.sessionId === 'created-public')
      ).toMatchObject({
        storedSessionId: 'created-stored',
        profile: null,
      });
      expect(latest.queueOwner).toEqual({ sessionId: 'created-public', profile: null });
    }
  );

  it.each(['auto', 'curated'] as const)(
    'requests current %s Workbench guidance before submitting a new conversation first prompt',
    async (mode) => {
      useAppStore.getState().updateSettings({ skillCreationMode: mode });
      const api = installOriaCoreApi();
      api.createSession.mockResolvedValueOnce({
        sessionId: 'created-public',
        storedSessionId: 'created-stored',
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
        profile: null,
      });
      const submitPrompt = vi.fn(async () => ({ accepted: true as const }));
      Object.assign(window.electronAPI.oriaCore, { submitPrompt });
      let latest!: ReturnType<typeof useOriaCoreChat>;
      function Harness() {
        latest = useOriaCoreChat();
        return null;
      }
      await act(async () => {
        renderer = create(<Harness />);
      });
      await act(async () => {
        expect(
          await latest.startConversation({
            workspace: { workspaceKind: 'projectless' },
            text: 'Review this project',
            intent: latest.beginSessionCreationIntent(),
          })
        ).toEqual({ status: 'committed', sessionId: 'created-public' });
      });

      expect(api.createSession).toHaveBeenCalledWith({
        workspaceKind: 'projectless',
        workbenchStyle: true,
        ...(mode === 'curated' ? { skillCreationMode: 'curated' } : {}),
      });
      expect(api.createSession.mock.invocationCallOrder[0]).toBeLessThan(
        submitPrompt.mock.invocationCallOrder[0]!
      );
      expect(latest.projection.messages[0]?.content).toBe('Review this project');
    }
  );

  it('commits only the newest complete sessions and handoff catalog generation', async () => {
    const deferredCatalogs: Array<{
      promise: Promise<ReturnType<typeof handoffCatalog>>;
      resolve: (value: ReturnType<typeof handoffCatalog>) => void;
    }> = [];
    const listProfiles = vi.fn(async () => ['work']);
    let sessionListCalls = 0;
    const listSessions = vi.fn(
      async (options: { archived?: 'exclude' | 'only'; profile?: string }) => {
        sessionListCalls += 1;
        if (options.archived === 'only') return [];
        const refreshIndex = Math.floor((sessionListCalls - 1) / 4);
        const suffix = refreshIndex === 0 ? 'initial' : refreshIndex === 1 ? 'stale' : 'fresh';
        const profile = options.profile ?? null;
        return [
          {
            sessionId: 'shared-public',
            storedSessionId: `stored-${profile ?? 'launch'}-${suffix}`,
            parentSessionId: null,
            title: `${profile ?? 'launch'} ${suffix}`,
            cwd: null,
            workspaceKind: 'projectless' as const,
            profile,
            updatedAt: '2026-08-13T01:00:00.000Z',
            pinned: false,
            semanticArchive: null,
            ...(profile === 'work'
              ? {
                  workflowId: `workflow-${suffix}`,
                  handoffId: `handoff-${suffix}`,
                  handoffFrom: {
                    profile: null,
                    storedSessionId: `stored-launch-${suffix}`,
                  },
                  handoffOrdinal: 7,
                  handoffContext: handoffReceipt(
                    suffix,
                    `stored-launch-${suffix}`,
                    `stored-work-${suffix}`
                  ).context,
                }
              : {}),
          },
        ];
      }
    );
    let catalogCalls = 0;
    const listProfileHandoffWorkflows = vi.fn(() => {
      catalogCalls += 1;
      if (catalogCalls === 1)
        return Promise.resolve({ workflows: [], handoffs: [], tombstones: [] });
      let resolve!: (value: ReturnType<typeof handoffCatalog>) => void;
      const promise = new Promise<ReturnType<typeof handoffCatalog>>((done) => {
        resolve = done;
      });
      deferredCatalogs.push({ promise, resolve });
      return promise;
    });
    vi.stubGlobal('window', {
      location: { search: '' },
      localStorage: selectionStorage(null, 'stored-launch-initial'),
      electronAPI: {
        oriaCore: {
          listProfiles,
          listSessions,
          listProfileHandoffWorkflows,
          reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
          getStatus: vi.fn(async () => ({
            state: 'ready',
            version: 'fixture-version',
            commit: 'fixture-commit',
          })),
          onEvent: vi.fn(() => vi.fn()),
          onStatus: vi.fn(() => vi.fn()),
          activateSession: vi.fn(async () => undefined),
          getHistory: vi.fn(async () => []),
          listApprovals: vi.fn(async () => []),
          activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: '/unused' })),
        },
      },
    });

    let latest!: ReturnType<typeof useOriaCoreChat>;
    const renderedWorkflows: Array<Array<[string | null, string]>> = [];
    function Harness() {
      latest = useOriaCoreChat();
      renderedWorkflows.push(
        latest.profileHandoffWorkflows.flatMap((workflow) =>
          workflow.segments.map((segment) => [segment.sessionId, segment.title])
        )
      );
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.sessions).toHaveLength(2));

    let staleRefresh!: Promise<void>;
    act(() => {
      staleRefresh = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(deferredCatalogs).toHaveLength(1));
    let freshRefresh!: Promise<void>;
    act(() => {
      freshRefresh = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(deferredCatalogs).toHaveLength(2));

    await act(async () => {
      deferredCatalogs[1]!.resolve(
        handoffCatalog('fresh', 'stored-launch-fresh', 'stored-work-fresh')
      );
      await freshRefresh;
    });
    await act(async () => {
      deferredCatalogs[0]!.resolve(
        handoffCatalog('stale', 'stored-launch-stale', 'stored-work-stale')
      );
      await staleRefresh;
    });

    expect(latest.profileHandoffWorkflows[0]?.title).toBe('Workflow fresh');
    expect(latest.profileHandoffWorkflows[0]?.segments.map((segment) => segment.title)).toEqual([
      'launch fresh',
      'work fresh',
    ]);
    expect(latest.profileHandoffWorkflows[0]?.segments.map((segment) => segment.ordinal)).toEqual([
      0, 7,
    ]);
    for (const snapshot of renderedWorkflows) {
      if (!snapshot.length) continue;
      expect(snapshot).toEqual([
        ['shared-public', 'launch fresh'],
        ['oria-core-profile:work:shared-public', 'work fresh'],
      ]);
    }
  });

  it('clears selection when a committed snapshot reuses its public id for another durable session', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'rebound'],
      deferredCatalogIndexes: [1],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));

    let reload!: Promise<void>;
    act(() => {
      reload = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    await act(async () => {
      api.resolveCatalog(1);
      await reload;
    });

    expect(latest.projection.sessions[0]).toMatchObject({
      sessionId: 'launch-public',
      storedSessionId: 'stored-launch-rebound',
    });
    expect(latest.projection.activeSessionId).toBeNull();
    await act(async () => {
      await latest.submitPrompt('must not cross durable identity');
    });
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not hydrate a stale cold-start snapshot after a newer ready refresh commits', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['stale', 'fresh'],
      deferredCatalogIndexes: [0, 1],
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(0)).toBe(true));
    act(() => api.emitReady());
    await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));

    await act(async () => api.resolveCatalog(1));
    await vi.waitFor(() => expect(latest.projection.sessions[0]?.title).toBe('launch fresh'));
    expect(api.activateSession).not.toHaveBeenCalled();

    await act(async () => api.resolveCatalog(0));
    expect(api.activateSession).not.toHaveBeenCalled();
    expect(latest.projection.activeSessionId).toBeNull();
    expect(latest.projection.sessions[0]?.title).toBe('launch fresh');
  });

  it('does not select a close successor from a stale refresh result', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'stale', 'fresh'],
      deferredCatalogIndexes: [1, 2],
      stableDurableProfiles: [null],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));
    api.activateSession.mockClear();

    let close!: ReturnType<typeof latest.closeSession>;
    await act(async () => {
      close = latest.closeSession('launch-public');
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    let reload!: Promise<void>;
    act(() => {
      reload = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(2)).toBe(true));

    await act(async () => {
      api.resolveCatalog(2);
      await reload;
    });
    await act(async () => {
      api.resolveCatalog(1);
      await close;
    });

    expect(api.activateSession).not.toHaveBeenCalled();
    expect(latest.projection.activeSessionId).toBeNull();
    expect(latest.projection.sessions[0]?.title).toBe('launch fresh');
    await act(async () => {
      await latest.submitPrompt('must not target closed session');
    });
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('excludes a closed durable session remapped to a new public id from successor selection', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'fresh'],
      deferredCatalogIndexes: [1],
      activeSessions: (suffix, profile) => {
        if (suffix === 'initial') {
          return profile === null ? [sessionView('seed-public', 'seed-stored', 'Seed')] : [];
        }
        return profile === null
          ? [sessionView('created-listed-public', 'created-stored', 'Closed durable row')]
          : [sessionView('successor-public', 'successor-stored', 'True successor', 'work')];
      },
      initialPreference: { profile: null, storedSessionId: 'seed-stored' },
      deepLinkSessionId: 'seed-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('seed-public'));
    await act(async () => {
      await latest.createSession({ workspaceKind: 'projectless' });
    });
    expect(latest.projection.activeSessionId).toBe('created-live');
    api.activateSession.mockClear();

    let close!: ReturnType<typeof latest.closeSession>;
    await act(async () => {
      close = latest.closeSession('created-live');
      await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    });
    let receipt: unknown;
    await act(async () => {
      api.resolveCatalog(1);
      receipt = await close;
    });

    expect(receipt).toEqual({
      status: 'committed',
      successor: { publicSessionId: 'successor-public', profile: 'work' },
    });
    expect(latest.projection.activeSessionId).toBe('successor-public');
    expect(api.activateSession).toHaveBeenCalledTimes(1);
    expect(api.activateSession).toHaveBeenCalledWith('successor-public');
  });

  it.each([
    {
      name: 'capability-only',
      options: { fast: true, reasoningEffort: 'none' as const },
      expected: { fast: true, reasoningEffort: 'none' },
    },
    {
      name: 'draft-model override',
      options: {
        modelOverride: {
          catalog: closeReplacementModelCatalog(),
          identity: { provider: 'anthropic', model: 'replacement-model' },
        },
      },
      expected: { provider: 'anthropic', model: 'replacement-model' },
    },
  ])('keeps a reserved $name create current across a real close successor', async (testCase) => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'fresh'],
      deferredCatalogIndexes: [1],
      activeSessions: (suffix, profile) => {
        if (suffix === 'initial') {
          return profile === null ? [sessionView('source-public', 'source-stored', 'Source')] : [];
        }
        return profile === 'work'
          ? [sessionView('successor-public', 'successor-stored', 'Successor', 'work')]
          : [];
      },
      initialPreference: { profile: null, storedSessionId: 'source-stored' },
      deepLinkSessionId: 'source-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('source-public'));
    const intent = latest.beginSessionCreationIntent();
    let close!: ReturnType<typeof latest.closeSession>;
    await act(async () => {
      close = latest.closeSession('source-public');
      await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    });
    let receipt!: Awaited<typeof close>;
    await act(async () => {
      api.resolveCatalog(1);
      receipt = await close;
    });

    expect(receipt).toEqual({
      status: 'committed',
      successor: { publicSessionId: 'successor-public', profile: 'work' },
    });
    expect(latest.isSessionCloseReceiptCurrent(receipt)).toBe(true);
    let created: string | null = null;
    await act(async () => {
      created = await latest.createSession(
        { workspaceKind: 'projectless' },
        testCase.options,
        intent
      );
    });

    expect(created).toBe('created-live');
    expect(api.createSession).toHaveBeenCalledWith({
      workspaceKind: 'projectless',
      workbenchStyle: true,
      ...testCase.expected,
    });
  });

  it('keeps selection clear when the only close candidate is the same remapped durable session', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'fresh'],
      deferredCatalogIndexes: [1],
      activeSessions: (suffix, profile) => {
        if (profile !== null) return [];
        return suffix === 'initial'
          ? [sessionView('seed-public', 'seed-stored', 'Seed')]
          : [sessionView('created-listed-public', 'created-stored', 'Closed durable row')];
      },
      initialPreference: { profile: null, storedSessionId: 'seed-stored' },
      deepLinkSessionId: 'seed-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('seed-public'));
    await act(async () => {
      await latest.createSession({ workspaceKind: 'projectless' });
    });
    expect(latest.projection.activeSessionId).toBe('created-live');
    api.activateSession.mockClear();

    let close!: ReturnType<typeof latest.closeSession>;
    await act(async () => {
      close = latest.closeSession('created-live');
      await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    });
    await act(async () => {
      api.resolveCatalog(1);
      await close;
    });

    expect(latest.projection.activeSessionId).toBeNull();
    expect(api.activateSession).not.toHaveBeenCalled();
  });

  it('does not select an archive successor from a stale refresh result', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'stale', 'fresh'],
      deferredCatalogIndexes: [1, 2],
      omitLaunchSuffixes: ['stale', 'fresh'],
      archiveLaunchSuffixes: ['stale', 'fresh'],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));
    api.activateSession.mockClear();

    let archive!: Promise<{ failedIds: string[] }>;
    await act(async () => {
      archive = latest.archiveSessions(['launch-public']);
      await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    });
    let reload!: Promise<void>;
    act(() => {
      reload = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(2)).toBe(true));

    await act(async () => {
      api.resolveCatalog(2);
      await reload;
    });
    await act(async () => {
      api.resolveCatalog(1);
      await archive;
    });

    expect(api.activateSession).not.toHaveBeenCalled();
    expect(latest.projection.activeSessionId).toBeNull();
    expect(latest.projection.sessions[0]?.title).toBe('work fresh');
    expect(latest.archivedSessions[0]?.title).toBe('launch fresh');
    await act(async () => {
      await latest.submitPrompt('must not target archived session');
    });
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('remaps a failed created transient selection by exact durable identity from the newer snapshot', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'stale', 'fresh'],
      deferredCatalogIndexes: [1, 2],
      failedActivationIds: ['created-live'],
      deepLinkSessionId: 'launch-public',
      extraSessions: (suffix, profile) =>
        profile === null && suffix !== 'initial'
          ? [
              {
                sessionId: `created-${suffix}-public`,
                storedSessionId: 'created-stored',
                parentSessionId: null,
                title: `created ${suffix}`,
                cwd: null,
                workspaceKind: 'projectless',
                profile: null,
                updatedAt: '2026-08-13T02:00:00.000Z',
                pinned: false,
                semanticArchive: null,
              },
            ]
          : [],
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));

    let creation!: ReturnType<typeof latest.createSession>;
    await act(async () => {
      creation = latest.createSession({ workspaceKind: 'projectless' });
      await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    });
    expect(latest.projection.activeSessionId).toBe('created-live');
    let reload!: Promise<void>;
    act(() => {
      reload = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(2)).toBe(true));

    await act(async () => {
      api.resolveCatalog(2);
      await reload;
    });
    await act(async () => {
      api.resolveCatalog(1);
      await creation;
    });

    expect(latest.projection.activeSessionId).toBe('created-fresh-public');
    expect(latest.projection.sessions.some((session) => session.sessionId === 'created-live')).toBe(
      false
    );
    await act(async () => {
      await latest.submitPrompt('continue canonical session');
    });
    expect(api.submitPrompt).toHaveBeenCalledWith({
      sessionId: 'created-fresh-public',
      text: 'continue canonical session',
      workbenchContext: true,
      submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('exposes the authoritative committed-or-stale refresh result for Profile handoff composition', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'stale', 'fresh'],
      deferredCatalogIndexes: [1, 2],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));

    let stale!: ReturnType<typeof latest.refreshProfileHandoffSessions>;
    let fresh!: ReturnType<typeof latest.refreshProfileHandoffSessions>;
    act(() => {
      stale = latest.refreshProfileHandoffSessions();
      fresh = latest.refreshProfileHandoffSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(2)).toBe(true));
    await act(async () => {
      api.resolveCatalog(2);
      expect(await fresh).toMatchObject({ status: 'committed' });
    });
    await act(async () => {
      api.resolveCatalog(1);
      expect(await stale).toEqual({ status: 'stale' });
    });
  });

  it('preserves a newer user selection that is absent from an older committed snapshot', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'stale', 'fresh'],
      deferredCatalogIndexes: [1, 2],
      omitLaunchSuffixes: ['stale', 'fresh'],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));

    let close!: ReturnType<typeof latest.closeSession>;
    await act(async () => {
      close = latest.closeSession('launch-public');
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    let reload!: Promise<void>;
    act(() => {
      reload = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(2)).toBe(true));
    await act(async () => {
      await latest.activateSession('future-public');
    });

    await act(async () => {
      api.resolveCatalog(2);
      await reload;
    });
    let receipt: unknown;
    await act(async () => {
      api.resolveCatalog(1);
      receipt = await close;
    });

    expect(receipt).toEqual({ status: 'stale' });
    expect(latest.projection.activeSessionId).toBe('future-public');
    await act(async () => {
      await latest.submitPrompt('keep newer choice');
    });
    expect(api.submitPrompt).toHaveBeenCalledWith({
      sessionId: 'future-public',
      text: 'keep newer choice',
      workbenchContext: true,
      submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('does not replace a newer user selection with a committed close successor', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'fresh'],
      deferredCatalogIndexes: [1],
      omitLaunchSuffixes: ['fresh'],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));

    let close!: ReturnType<typeof latest.closeSession>;
    await act(async () => {
      close = latest.closeSession('launch-public');
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    await act(async () => {
      await latest.activateSession('future-public');
    });
    await act(async () => {
      api.resolveCatalog(1);
      await close;
    });

    expect(latest.projection.activeSessionId).toBe('future-public');
    await act(async () => {
      await latest.submitPrompt('keep committed-close choice');
    });
    expect(api.submitPrompt).toHaveBeenCalledWith({
      sessionId: 'future-public',
      text: 'keep committed-close choice',
      workbenchContext: true,
      submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('finishes a semantic continuation whose refresh becomes stale without activating it', async () => {
    const api = installOverlappingRefreshApi({
      suffixes: ['initial', 'stale', 'fresh'],
      deferredCatalogIndexes: [1, 2],
      deepLinkSessionId: 'launch-public',
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.activeSessionId).toBe('launch-public'));
    api.activateSession.mockClear();

    let continuation!: ReturnType<typeof latest.continueFromSemanticArchive>;
    act(() => {
      continuation = latest.continueFromSemanticArchive('launch-public');
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(1)).toBe(true));
    expect(latest.semanticArchiveOperation.phase).toBe('continuing');
    let reload!: Promise<void>;
    act(() => {
      reload = latest.reloadSessions();
    });
    await vi.waitFor(() => expect(api.deferredCatalogs.has(2)).toBe(true));

    await act(async () => {
      api.resolveCatalog(2);
      await reload;
    });
    await act(async () => {
      api.resolveCatalog(1);
      await continuation;
    });

    expect(api.activateSession).not.toHaveBeenCalled();
    expect(latest.semanticArchiveOperation.phase).toBe('idle');
    expect(latest.projection.activeSessionId).toBeNull();
    expect(latest.projection.sessions[0]?.title).toBe('launch fresh');
  });

  it('maps a refreshed named-profile durable owner onto its managed binding and delete identity', async () => {
    installOriaCoreApi();
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() =>
      expect(latest.projection.sessions.some((session) => session.profile === 'work')).toBe(true)
    );

    const projected = projectOriaCoreProductSessions(latest.projection, [
      {
        bindingId: 'binding-work',
        owner: { profile: 'work', storedSessionId: 'stored-work' },
      },
    ]);
    expect(projected.find((session) => session.oriaCoreProfile === 'work')).toMatchObject({
      title: 'Named active',
      worktreeBindingId: 'binding-work',
    });
  });

  it('restores a stale created session to background queue eligibility after the user switches away', async () => {
    const createdHistory = deferred<[]>();
    const createdHistoryStarted = deferred<void>();
    const { activateWorkspace, closeSession, getHistory } = installOriaCoreApi({
      deepLinkSessionId: 'shared-public',
    });
    getHistory.mockImplementation((sessionId: string) => {
      if (sessionId !== 'created-public') return Promise.resolve([]);
      createdHistoryStarted.resolve();
      return createdHistory.promise;
    });
    let latest!: ReturnType<typeof useOriaCoreChat>;
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() =>
      expect(latest.queueOwner).toEqual({ sessionId: 'shared-public', profile: null })
    );

    let creation!: Promise<string | null>;
    await act(async () => {
      creation = latest.createSession('/repo/created');
      await createdHistoryStarted.promise;
    });
    await vi.waitFor(() => {
      expect(latest.provisionalSessionId).toBe('created-public');
      expect(latest.projection.activeSessionId).toBe('created-public');
    });

    const namedSession = latest.projection.sessions.find((session) => session.profile === 'work');
    expect(namedSession).toBeDefined();
    await act(async () => {
      await latest.activateSession(namedSession!.sessionId);
    });
    expect(latest.queueOwner).toEqual({ sessionId: namedSession!.sessionId, profile: 'work' });
    expect(
      selectOriaCoreTurnQueueTargets(
        latest.projection.activeSessionId,
        latest.queueOwner,
        latest.provisionalSessionId,
        latest.projection.sessions
      ).navigationTargets
    ).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: 'created-public', profile: null }),
      ])
    );

    await act(async () => {
      createdHistory.resolve([]);
      await creation;
    });

    expect(latest.projection.activeSessionId).toBe(namedSession!.sessionId);
    expect(latest.queueOwner).toEqual({ sessionId: namedSession!.sessionId, profile: 'work' });
    expect(latest.provisionalSessionId).toBeNull();
    expect(
      selectOriaCoreTurnQueueTargets(
        latest.projection.activeSessionId,
        latest.queueOwner,
        latest.provisionalSessionId,
        latest.projection.sessions
      ).navigationTargets
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: 'created-public', profile: null }),
      ])
    );
    expect(activateWorkspace).not.toHaveBeenCalledWith('created-public');
    expect(closeSession).not.toHaveBeenCalled();
  });
});

describe('Hermes empty conversation Profile selection', () => {
  it('creates a projectless first session in the selected Profile without a handoff operation', async () => {
    const createSession = vi.fn(async () => ({
      sessionId: 'public-compliance',
      storedSessionId: 'stored-compliance',
      workspaceKind: 'projectless' as const,
      projectId: null,
      cwd: null,
    }));

    const created = await new OriaCoreSessionCreationAuthority({ createSession }).create({
      workspaceKind: 'projectless',
      profile: 'compliance',
    });

    expect(createSession).toHaveBeenCalledWith({
      workspaceKind: 'projectless',
      profile: 'compliance',
    });
    expect(created).toEqual({
      sessionId: 'public-compliance',
      storedSessionId: 'stored-compliance',
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: 'compliance',
    });
  });
});
