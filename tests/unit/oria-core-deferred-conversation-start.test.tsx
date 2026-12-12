import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type OriaCoreConversationStartResult,
  useOriaCoreChat,
} from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import type {
  OriaCoreHistoryMessageView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const existingSession: OriaCoreSessionView = {
  sessionId: 'existing-public',
  storedSessionId: 'existing-stored',
  parentSessionId: null,
  title: 'Existing conversation',
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
  profile: null,
  updatedAt: '2026-08-22T00:00:00.000Z',
  pinned: false,
  semanticArchive: null,
};

const createdSession = {
  sessionId: 'runtime-new',
  storedSessionId: 'stored-new',
  workspaceKind: 'project' as const,
  projectId: 'work-project',
  cwd: '/repo/app',
  profile: 'work',
};

const authoritativeCreatedSession: OriaCoreSessionView = {
  ...createdSession,
  parentSessionId: null,
  title: 'Authoritative first prompt',
  updatedAt: '2026-08-22T01:00:00.000Z',
  pinned: false,
  semanticArchive: null,
};

function installOriaCoreApi() {
  const createPending = deferred<typeof createdSession>();
  const submitPending = deferred<{ accepted: true }>();
  const listProfiles = vi.fn(async () => [] as string[]);
  const listProfileHandoffWorkflows = vi.fn(async () => ({
    workflows: [],
    handoffs: [],
    tombstones: [],
  }));
  const listSessions = vi.fn(
    async (options: { archived?: 'exclude' | 'only'; profile?: string }) =>
      options.archived === 'only' || options.profile ? [] : [existingSession]
  );
  const createSession = vi.fn(() => createPending.promise);
  const submitPrompt = vi.fn(() => submitPending.promise);
  const setPermissionMode = vi.fn(async ({ modeId, executionPolicy }) => ({
    currentModeId: modeId,
    executionPolicy,
    availableModes: [],
  }));
  const closeSession = vi.fn(async () => undefined);
  const getHistory = vi.fn(async () => [] as OriaCoreHistoryMessageView[]);

  vi.stubGlobal('window', {
    location: { search: '' },
    localStorage: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    },
    electronAPI: {
      oriaCore: {
        listProfiles,
        listSessions,
        listProfileHandoffWorkflows,
        reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
        getStatus: vi.fn(async () => ({
          state: 'ready' as const,
          version: '0.20.0' as const,
          commit: 'fafbdd25ad0e81758df8d30ef34aceb1a8add647' as const,
        })),
        onEvent: vi.fn(() => vi.fn()),
        onStatus: vi.fn(() => vi.fn()),
        activateSession: vi.fn(async () => undefined),
        getHistory,
        listApprovals: vi.fn(async () => []),
        activateWorkspace: vi.fn(async () => ({ ok: true as const, cwd: '/repo/app' })),
        createSession,
        submitPrompt,
        setPermissionMode,
        closeSession,
      },
    },
  });

  return {
    createPending,
    submitPending,
    createSession,
    submitPrompt,
    setPermissionMode,
    closeSession,
    getHistory,
    listProfiles,
    listSessions,
    listProfileHandoffWorkflows,
  };
}

describe('Hermes deferred conversation start', () => {
  let renderer: RenderedTree | undefined;
  let latest!: ReturnType<typeof useOriaCoreChat>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  async function renderHook() {
    function Harness() {
      latest = useOriaCoreChat();
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await vi.waitFor(() => expect(latest.projection.sessions.length).toBeGreaterThan(0));
    expect(latest.projection.activeSessionId).toBeNull();
  }

  function startInput(overrides: Partial<Parameters<typeof latest.startConversation>[0]> = {}) {
    const intent = latest.beginSessionCreationIntent();
    return {
      workspace: {
        workspaceKind: 'project' as const,
        projectId: 'work-project',
        cwd: '/repo/app',
        profile: 'work',
      },
      text: 'first prompt',
      intent,
      ...overrides,
    };
  }

  it('opens a draft surface without creating or closing a Hermes runtime', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    const existingSessions = latest.projection.sessions;

    act(() => latest.enterNewConversationDraft());

    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.closeSession).not.toHaveBeenCalled();
    expect(latest.projection.activeSessionId).toBeNull();
    expect(latest.projection.sessions).toEqual(existingSessions);
    expect(latest.projection.messages).toEqual([]);
  });

  it('binds the draft policy to the created session before admitting the first prompt', async () => {
    const api = installOriaCoreApi();
    const policyPending = deferred<{
      currentModeId: string;
      executionPolicy: string;
      availableModes: [];
    }>();
    api.setPermissionMode.mockImplementationOnce(() => policyPending.promise);
    await renderHook();
    let starting!: Promise<OriaCoreConversationStartResult>;
    await act(async () => {
      starting = latest.startConversation(
        startInput({ permissionMode: { modeId: 'dont_ask', executionPolicy: 'full-auto' } })
      );
      api.createPending.resolve(createdSession);
      await Promise.resolve();
    });
    expect(api.setPermissionMode).toHaveBeenCalledWith({
      sessionId: 'runtime-new',
      modeId: 'dont_ask',
      executionPolicy: 'full-auto',
    });
    expect(api.submitPrompt).not.toHaveBeenCalled();
    await act(async () => {
      policyPending.resolve({
        currentModeId: 'dont_ask',
        executionPolicy: 'full-auto',
        availableModes: [],
      });
      await Promise.resolve();
    });
    expect(api.submitPrompt).toHaveBeenCalledWith({
      sessionId: 'runtime-new',
      text: 'first prompt',
      workbenchContext: true,
      submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    await act(async () => {
      api.submitPending.resolve({ accepted: true });
      await expect(starting).resolves.toMatchObject({ status: 'committed' });
    });
  });

  it('closes a new runtime without submitting when its security policy is rejected', async () => {
    const api = installOriaCoreApi();
    api.setPermissionMode.mockResolvedValueOnce({
      currentModeId: 'dont_ask',
      executionPolicy: 'trusted',
      availableModes: [],
    });
    await renderHook();
    let result!: OriaCoreConversationStartResult;
    await act(async () => {
      const starting = latest.startConversation(
        startInput({ permissionMode: { modeId: 'default', executionPolicy: 'strict' } })
      );
      api.createPending.resolve(createdSession);
      result = await starting;
    });
    expect(result).toMatchObject({ status: 'failed' });
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(api.closeSession).toHaveBeenCalledWith('runtime-new');
  });

  it('publishes one session only after the first prompt is accepted', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    const existingSessions = latest.projection.sessions;
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(
        startInput({ options: { reasoningEffort: 'high', fast: true } })
      );
      await Promise.resolve();
    });
    expect(latest.projection.sessions).toEqual(existingSessions);
    expect(api.createSession).toHaveBeenCalledOnce();
    expect(api.createSession).toHaveBeenCalledWith({
      workbenchStyle: true,
      workspaceKind: 'project',
      projectId: 'work-project',
      cwd: '/repo/app',
      profile: 'work',
      reasoningEffort: 'high',
      fast: true,
    });

    await act(async () => {
      api.createPending.resolve(createdSession);
      await Promise.resolve();
    });
    expect(latest.projection.sessions).toEqual(existingSessions);
    expect(api.submitPrompt).toHaveBeenCalledOnce();

    await act(async () => {
      api.submitPending.resolve({ accepted: true });
      await expect(starting).resolves.toEqual({ status: 'committed', sessionId: 'runtime-new' });
    });
    expect(latest.projection.sessions).toHaveLength(existingSessions.length + 1);
    expect(latest.projection.sessions[0]).toMatchObject({
      sessionId: 'runtime-new',
      storedSessionId: 'stored-new',
      title: 'first prompt',
      workspaceKind: 'project',
      projectId: 'work-project',
      cwd: '/repo/app',
      profile: 'work',
    });
    expect(latest.projection.sessions[0]).not.toHaveProperty('isNewConversationDraft');
    expect(latest.projection.activeSessionId).toBe('runtime-new');
    expect(latest.ownedSessionId).toBe('runtime-new');
    expect(window.electronAPI.oriaCore.listApprovals).toHaveBeenCalledWith('runtime-new');
    expect(latest.provisionalSessionId).toBeNull();
    expect(latest.projection.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'first prompt' }),
    ]);
    expect(latest.projection.activeTurnStatus).toBe('running');
    expect(api.createSession).toHaveBeenCalledOnce();
    expect(api.submitPrompt).toHaveBeenCalledOnce();
    expect(api.closeSession).not.toHaveBeenCalled();
  });

  it('preserves a committed first turn when delayed hydration returns empty history', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput());
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await Promise.resolve();
    });
    await act(async () => {
      api.submitPending.resolve({ accepted: true });
      await expect(starting).resolves.toEqual({ status: 'committed', sessionId: 'runtime-new' });
    });
    expect(latest.projection.activeTurnStatus).toBe('running');

    const delayedHistory = deferred<OriaCoreHistoryMessageView[]>();
    api.getHistory.mockImplementationOnce(() => delayedHistory.promise);
    let hydration!: ReturnType<typeof latest.activateSession>;
    await act(async () => {
      hydration = latest.activateSession('runtime-new');
      await vi.waitFor(() => expect(api.getHistory).toHaveBeenCalledOnce());
    });
    await act(async () => {
      delayedHistory.resolve([]);
      await hydration;
    });

    expect(latest.projection.activeSessionId).toBe('runtime-new');
    expect(latest.projection.activeTurnStatus).toBe('running');
    expect(latest.projection.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'first prompt' }),
    ]);
    expect(latest.projection.streamingText).toBe('');
    expect(latest.projection.tools).toEqual([]);
  });

  it('keeps an accepted commit when an older authoritative refresh finishes afterward', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput());
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await Promise.resolve();
    });
    expect(api.submitPrompt).toHaveBeenCalledOnce();

    const olderCatalog = deferred<{
      workflows: [];
      handoffs: [];
      tombstones: [];
    }>();
    const listCallsBeforeOlderRefresh = api.listSessions.mock.calls.length;
    const catalogCallsBeforeOlderRefresh = api.listProfileHandoffWorkflows.mock.calls.length;
    api.listSessions.mockResolvedValueOnce([existingSession]).mockResolvedValueOnce([]);
    api.listProfileHandoffWorkflows.mockImplementationOnce(() => olderCatalog.promise);
    const olderRefresh = latest.refreshProfileHandoffSessions();
    await vi.waitFor(() => {
      expect(api.listSessions).toHaveBeenCalledTimes(listCallsBeforeOlderRefresh + 2);
      expect(api.listProfileHandoffWorkflows).toHaveBeenCalledTimes(
        catalogCallsBeforeOlderRefresh + 1
      );
    });

    await act(async () => {
      api.submitPending.resolve({ accepted: true });
      await expect(starting).resolves.toEqual({ status: 'committed', sessionId: 'runtime-new' });
    });
    expect(latest.projection.activeSessionId).toBe('runtime-new');
    expect(latest.projection.sessions[0]?.sessionId).toBe('runtime-new');
    expect(latest.projection.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'first prompt' }),
    ]);

    let olderResult!: Awaited<typeof olderRefresh>;
    await act(async () => {
      olderCatalog.resolve({ workflows: [], handoffs: [], tombstones: [] });
      olderResult = await olderRefresh;
    });
    expect(olderResult).toEqual({ status: 'stale' });
    expect(latest.projection.activeSessionId).toBe('runtime-new');
    expect(latest.projection.sessions[0]?.sessionId).toBe('runtime-new');
    expect(latest.projection.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'first prompt' }),
    ]);
    expect(latest.queueOwner).toEqual({ sessionId: 'runtime-new', profile: 'work' });
    expect(
      latest.isSessionCloseReceiptCurrent({
        status: 'committed',
        successor: { publicSessionId: 'runtime-new', profile: 'work' },
      })
    ).toBe(true);

    const authoritativeSession: OriaCoreSessionView = {
      ...createdSession,
      parentSessionId: null,
      title: 'Authoritative first prompt',
      updatedAt: '2026-08-22T01:00:00.000Z',
      pinned: false,
      semanticArchive: null,
    };
    api.listSessions.mockResolvedValueOnce([authoritativeSession]).mockResolvedValueOnce([]);
    let newerResult!: Awaited<ReturnType<typeof latest.refreshProfileHandoffSessions>>;
    await act(async () => {
      newerResult = await latest.refreshProfileHandoffSessions();
    });
    expect(newerResult).toMatchObject({ status: 'committed' });
    expect(latest.projection.sessions[0]).toMatchObject({
      sessionId: 'runtime-new',
      title: 'Authoritative first prompt',
    });
    expect(latest.projection.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'first prompt' }),
    ]);
  });

  it('closes an orphan runtime when creation finishes for a stale intent', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    const existingSessions = latest.projection.sessions;
    const onRuntimeCreated = vi.fn(() => true);
    const input = startInput({ onRuntimeCreated });
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(input);
      await Promise.resolve();
    });
    act(() => latest.invalidateSessionCreationIntent());
    await act(async () => {
      api.createPending.resolve(createdSession);
      await expect(starting).resolves.toEqual({ status: 'abandoned' });
    });

    expect(api.closeSession).toHaveBeenCalledWith('runtime-new');
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(onRuntimeCreated).not.toHaveBeenCalled();
    expect(latest.projection.sessions).toEqual(existingSessions);
  });

  it('abandons and closes a runtime rejected by the draft state transition', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput({ onRuntimeCreated: () => false }));
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await expect(starting).resolves.toEqual({ status: 'abandoned' });
    });

    expect(api.closeSession).toHaveBeenCalledWith('runtime-new');
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(latest.projection.sessions).toEqual([existingSession]);
  });

  it('returns creation failures without publishing or closing an unknown runtime', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput());
      await Promise.resolve();
      api.createPending.reject(new Error('create unavailable'));
      await expect(starting).resolves.toEqual({ status: 'failed', error: 'create unavailable' });
    });

    expect(api.closeSession).not.toHaveBeenCalled();
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(latest.projection.sessions).toEqual([existingSession]);
  });

  it.each(['active', 'archived', 'absent', 'unavailable'] as const)(
    'keeps the first submission uncertain with an %s catalog after a lost ACK',
    async (catalog) => {
      const api = installOriaCoreApi();
      await renderHook();
      act(() => latest.enterNewConversationDraft());
      api.listSessions.mockImplementation(async (options) => {
        if (options.profile !== 'work') return options.archived === 'only' ? [] : [existingSession];
        if (catalog === 'unavailable') throw new Error('offline');
        const visible = catalog === (options.archived === 'only' ? 'archived' : 'active');
        return visible ? [{ ...authoritativeCreatedSession, title: null }] : [];
      });
      await act(async () => {
        const starting = latest.startConversation(startInput());
        api.createPending.resolve(createdSession);
        api.submitPending.reject(new Error('Oria Engine WebSocket closed (code 1006)'));
        await expect(starting).resolves.toEqual({
          status: 'uncertain',
          error: 'ORIA_CORE_ADMISSION_UNKNOWN',
        });
      });
      expect(api.submitPrompt).toHaveBeenCalledOnce();
      expect(api.closeSession).not.toHaveBeenCalled();
      expect(latest.projection.activeSessionId).toBeNull();
      expect(latest.projection.activeTurnStatus).not.toBe('running');
      expect(latest.projection.messages).toEqual([]);
      expect(api.listSessions).toHaveBeenCalledWith({ profile: 'work', archived: 'exclude' });
    }
  );

  it('reuses the lost first submission when manually retried in the recovered session', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    api.listSessions.mockImplementation(async (options) =>
      options.profile === 'work' && options.archived === 'exclude'
        ? [{ ...authoritativeCreatedSession, sessionId: 'recovered' }]
        : []
    );
    await act(async () => {
      const starting = latest.startConversation(startInput());
      api.createPending.resolve(createdSession);
      api.submitPending.reject(new Error('Oria Engine WebSocket closed (code 1006)'));
      await expect(starting).resolves.toMatchObject({ status: 'uncertain' });
    });
    api.submitPrompt.mockResolvedValueOnce({ accepted: true });
    await act(async () => {
      await latest.activateSession('recovered');
    });
    await act(async () => {
      expect(await latest.submitPrompt('first prompt')).toBe(true);
    });
    expect(api.submitPrompt).toHaveBeenCalledTimes(2);
    const inputs = api.submitPrompt.mock.calls as unknown as [{ submissionId: string }][];
    expect(inputs[0][0].submissionId).toEqual(expect.any(String));
    expect(inputs[1][0].submissionId).toBe(inputs[0][0].submissionId);
    expect(api.createSession).toHaveBeenCalledOnce();
  });

  it('does not reconcile the same stored identity under the wrong named Profile', async () => {
    const api = installOriaCoreApi();
    const wrongProfileSession = { ...authoritativeCreatedSession, profile: 'other' };
    api.listSessions.mockImplementation(async (options) => {
      if (options.profile === 'work' && options.archived === 'exclude') {
        return [wrongProfileSession];
      }
      return options.archived === 'only' || options.profile ? [] : [existingSession];
    });
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput());
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await Promise.resolve();
      api.submitPending.reject(new Error('named rejection'));
      await expect(starting).resolves.toEqual({ status: 'failed', error: 'named rejection' });
    });

    expect(api.closeSession).toHaveBeenCalledWith('runtime-new');
    expect(latest.projection.sessions).toContainEqual(wrongProfileSession);
  });

  it('closes the unused runtime on an explicit rejection, independently of catalog absence', async () => {
    const api = installOriaCoreApi();
    api.closeSession.mockRejectedValueOnce(new Error('close unavailable'));
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput());
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await Promise.resolve();
      api.submitPending.reject(new Error('submit unavailable'));
      await expect(starting).resolves.toEqual({
        status: 'failed',
        error: 'submit unavailable; close unavailable',
      });
    });

    expect(api.closeSession).toHaveBeenCalledWith('runtime-new');
    expect(api.listSessions).toHaveBeenCalledWith({
      archived: 'exclude',
      profile: 'work',
    });
    expect(api.listSessions).toHaveBeenCalledWith({
      archived: 'only',
      profile: 'work',
    });
    expect(latest.projection.sessions).toEqual([existingSession]);
  });

  it('projects an accepted stale row exactly once without closing or overriding a newer selection', async () => {
    const api = installOriaCoreApi();
    api.listProfiles.mockResolvedValue(['work']);
    api.listSessions.mockImplementation(async (options) => {
      if (options.profile === 'work' && options.archived === 'exclude') {
        return [authoritativeCreatedSession];
      }
      return options.archived === 'only' || options.profile ? [] : [existingSession];
    });
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    const listCallsBeforeStart = api.listSessions.mock.calls.length;
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(startInput());
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await Promise.resolve();
    });
    await act(async () => {
      await expect(latest.activateSession('existing-public')).resolves.toEqual({
        status: 'success',
      });
    });
    await act(async () => {
      api.submitPending.resolve({ accepted: true });
      await expect(starting).resolves.toEqual({ status: 'accepted-stale' });
    });

    expect(api.closeSession).not.toHaveBeenCalled();
    expect(api.listSessions.mock.calls.length).toBeGreaterThan(listCallsBeforeStart);
    expect(latest.error).toBeNull();
    expect(
      latest.projection.sessions.filter(
        (session) => session.profile === 'work' && session.storedSessionId === 'stored-new'
      )
    ).toEqual([authoritativeCreatedSession]);
    expect(latest.projection.activeSessionId).toBe('existing-public');
  });

  it('serializes attachments for Hermes while keeping optimistic display text attachment-free', async () => {
    const api = installOriaCoreApi();
    await renderHook();
    act(() => latest.enterNewConversationDraft());
    let starting!: Promise<OriaCoreConversationStartResult>;

    await act(async () => {
      starting = latest.startConversation(
        startInput({
          text: '  inspect these files  ',
          attachmentPaths: [`sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`],
        })
      );
      await Promise.resolve();
      api.createPending.resolve(createdSession);
      await Promise.resolve();
    });
    expect(api.submitPrompt).toHaveBeenCalledWith({
      sessionId: 'runtime-new',
      text: 'inspect these files',
      workbenchContext: true,
      submissionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      attachmentIds: [`sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`],
    });
    await act(async () => {
      api.submitPending.resolve({ accepted: true });
      await expect(starting).resolves.toEqual({ status: 'committed', sessionId: 'runtime-new' });
    });

    expect(latest.projection.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'inspect these files' }),
    ]);
  });
});
