import { createElement } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreComposerSubmit } from '../../src/modules/oria-shell/hooks/useOriaCoreComposerSubmit';
import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { useOriaCoreModelCatalog } from '../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog';
import { projectOriaCoreProductSessions } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';
import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';

type SubmitOptions = Parameters<typeof useOriaCoreComposerSubmit>[0];
const identity = { provider: 'qwen', model: 'qwen3.8-flash' };
const removed = { provider: 'custom', model: 'removed-model' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function catalog(profile: string | null = 'work'): OriaCoreModelCatalog {
  return {
    profile,
    current: identity,
    sessionCurrent: identity,
    deferred: null,
    refreshedAt: '2026-11-30T00:00:00Z',
    providers: [
      {
        slug: 'qwen',
        name: 'Qwen',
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
            ...identity,
            name: 'Qwen',
            featured: false,
            supportsFast: false,
            supportsReasoning: false,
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
function session(sessionId: string, profile: string | null = 'work'): OriaCoreSessionView {
  return {
    sessionId,
    storedSessionId: `stored-${sessionId}`,
    parentSessionId: null,
    title: sessionId,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
    profile,
    updatedAt: '2026-11-29T00:00:00Z',
    pinned: false,
    semanticArchive: null,
  };
}
function submitFixture() {
  const models = catalog();
  const submitPrompt = vi.fn(async () => true);
  const reportError = vi.fn();
  const setModel = vi.fn(async () => ({
    ...identity,
    scope: 'session' as const,
    deferred: false,
    confirmationRequired: false,
    confirmationMessage: null,
  }));
  const listModelOptions = vi.fn(async (_input: unknown) => models);
  Object.assign(window, { electronAPI: { oriaCore: { listModelOptions, setModel } } });
  const options = {
    chat: { submitPrompt, reportError },
    projection: { activeSessionId: 'history', sessions: [session('history')] },
    activeSession: { id: 'history', storedSessionId: 'stored-history', oriaCoreProfile: 'work' },
    newConversationDraftRef: { current: { draft: null } },
    activeNewConversationDraft: null,
    draft: 'RPE Harness.',
    setDraft: vi.fn(),
    goalArmed: false,
    settings: { language: 'zh' },
    composerIdentity: identity,
    composerModelOption: models.providers[0]!.models[0],
    composerModelController: { setModel },
    composerCatalogRef: {
      current: { authorityKey: JSON.stringify(['work', 'history']), catalog: models, stale: false },
    },
    composerCapabilityAuthorityRef: {
      current: {
        profile: 'work',
        catalogProfile: 'work',
        stale: false,
        model: models.providers[0]!.models[0],
        selection: { fast: false, reasoningEffort: null },
      },
    },
  } as unknown as SubmitOptions;
  return { options, models, submitPrompt, reportError, setModel, listModelOptions };
}
let renderer: RenderedTree | undefined;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe('Wave 6A historical model submission', () => {
  let submit!: ReturnType<typeof useOriaCoreComposerSubmit>;
  async function mount(options: SubmitOptions) {
    function Harness({ value }: { value: SubmitOptions }) {
      submit = useOriaCoreComposerSubmit(value);
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness, { value: options }));
    });
    return async (value: SubmitOptions) => {
      await act(async () => {
        renderer!.update(createElement(Harness, { value }));
      });
    };
  }
  it('submits a configured current model while optional capability state is still catching up', async () => {
    const test = submitFixture();
    Object.assign(test.options.composerCapabilityAuthorityRef.current, {
      stale: true,
      catalogProfile: undefined,
      model: null,
    });
    await mount(test.options);
    expect(await submit.send()).toBe(true);
    expect(test.submitPrompt).toHaveBeenCalledWith('RPE Harness.', [], 'history');
    expect(test.reportError).not.toHaveBeenCalled();
    expect(test.setModel).not.toHaveBeenCalled();
  });
  it('revalidates the default-profile historical session instead of trusting a named-profile catalog', async () => {
    const test = submitFixture();
    test.options.projection.sessions[0]!.profile = null;
    test.options.activeSession!.oriaCoreProfile = null;
    test.listModelOptions.mockResolvedValueOnce(catalog(null));
    await mount(test.options);
    expect(await submit.send()).toBe(true);
    expect(test.listModelOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: null,
        sessionId: 'history',
        explicitOnly: true,
      })
    );
    expect(test.setModel).not.toHaveBeenCalled();
    expect(test.reportError).not.toHaveBeenCalled();
  });
  it('refreshes stale catalog authority and submits the already-effective configured model', async () => {
    const test = submitFixture();
    test.options.composerCatalogRef.current.stale = true;
    await mount(test.options);
    expect(await submit.send()).toBe(true);
    expect(test.submitPrompt).toHaveBeenCalledTimes(1);
    expect(test.listModelOptions).toHaveBeenCalledTimes(1);
    expect(test.setModel).not.toHaveBeenCalled();
  });
  it('reconciles the displayed fallback against the exact historical profile', async () => {
    const test = submitFixture();
    test.options.projection.sessions[0]!.profile = null;
    test.options.activeSession!.oriaCoreProfile = null;
    const exact = catalog(null);
    exact.sessionCurrent = removed;
    test.listModelOptions.mockResolvedValueOnce(exact);
    await mount(test.options);
    expect(await submit.send()).toBe(true);
    expect(test.setModel).toHaveBeenCalledWith({
      ...identity,
      profile: null,
      sessionId: 'history',
      scope: 'session',
    });
    expect(test.submitPrompt).toHaveBeenCalledTimes(1);
  });
  it.each(['unconfigured', 'missing'] as const)(
    'does not submit when revalidation finds the model %s',
    async (reason) => {
      const test = submitFixture();
      test.options.composerCatalogRef.current.stale = true;
      const exact = catalog();
      if (reason === 'unconfigured') exact.providers[0]!.configured = false;
      else exact.providers[0]!.models = [];
      test.listModelOptions.mockResolvedValueOnce(exact);
      await mount(test.options);
      expect(await submit.send()).toBe(false);
      expect(test.submitPrompt).not.toHaveBeenCalled();
      const setDraft = vi.mocked(test.options.setDraft);
      expect(setDraft).toHaveBeenCalledTimes(2);
      expect(setDraft).toHaveBeenNthCalledWith(1, '');
      const restore = setDraft.mock.calls[1]![0];
      if (typeof restore !== 'function') throw new Error('Expected a conditional draft restore');
      expect(restore('')).toBe(test.options.draft);
      expect(restore('new typing')).toBe('new typing');
    }
  );
  it('does not confuse a failed post-write catalog refresh with a rejected model write', async () => {
    const test = submitFixture();
    test.models.sessionCurrent = removed;
    test.setModel.mockImplementationOnce(async () => {
      test.options.composerCatalogRef.current.stale = true;
      return {
        ...identity,
        scope: 'session',
        deferred: false,
        confirmationRequired: false,
        confirmationMessage: null,
      };
    });
    await mount(test.options);
    expect(await submit.send()).toBe(true);
    expect(test.submitPrompt).toHaveBeenCalledTimes(1);
    expect(test.reportError).not.toHaveBeenCalled();
  });
  it('cancels a delayed catalog recovery after the selected conversation changes', async () => {
    const test = submitFixture();
    test.options.composerCatalogRef.current.stale = true;
    const pending = deferred<OriaCoreModelCatalog>();
    test.listModelOptions.mockImplementationOnce(() => pending.promise);
    const update = await mount(test.options);
    const sending = submit.send();
    await update({
      ...test.options,
      projection: { ...test.options.projection, activeSessionId: 'other' },
    });
    pending.resolve(test.models);
    expect(await sending).toBe(false);
    expect(test.submitPrompt).not.toHaveBeenCalled();
    expect(test.reportError).not.toHaveBeenCalled();
  });
  it('does not admit duplicate sends while an exact catalog read is pending', async () => {
    const test = submitFixture();
    test.options.composerCatalogRef.current.stale = true;
    const pending = deferred<OriaCoreModelCatalog>();
    test.listModelOptions.mockImplementationOnce(() => pending.promise);
    await mount(test.options);
    const sending = submit.send();
    expect(await submit.send()).toBe(false);
    pending.resolve(test.models);
    expect(await sending).toBe(true);
    expect(test.submitPrompt).toHaveBeenCalledTimes(1);
  });
  it('keeps recovery writes scoped to the session even if the selector authority changes during the read', async () => {
    const test = submitFixture();
    test.options.composerCatalogRef.current.authorityKey = JSON.stringify(['other', 'history']);
    const pending = deferred<OriaCoreModelCatalog>();
    test.listModelOptions.mockImplementationOnce(() => pending.promise);
    const oldController = vi.fn(async () => {
      throw new Error('Controller belongs to other Profile');
    });
    test.options.composerModelController = { setModel: oldController };
    await mount(test.options);
    const sending = submit.send();
    test.options.composerCatalogRef.current.authorityKey = JSON.stringify(['work', 'history']);
    pending.resolve({ ...test.models, sessionCurrent: removed });
    expect(await sending).toBe(true);
    expect(oldController).not.toHaveBeenCalled();
    expect(test.setModel).toHaveBeenCalledWith({
      ...identity,
      profile: 'work',
      sessionId: 'history',
      scope: 'session',
    });
  });
  it('runs the real model controller through a successful write and failed selector refresh', async () => {
    const test = submitFixture();
    test.models.sessionCurrent = removed;
    test.listModelOptions
      .mockResolvedValueOnce(test.models)
      .mockRejectedValueOnce(new Error('Temporary catalog refresh failure'))
      .mockResolvedValue({ ...test.models, sessionCurrent: identity });
    function Harness() {
      const controller = useOriaCoreModelCatalog({ profile: 'work', sessionId: 'history' });
      test.options.composerCatalogRef.current = {
        authorityKey: JSON.stringify(['work', 'history']),
        catalog: controller.catalog,
        stale: controller.stale,
      };
      submit = useOriaCoreComposerSubmit({ ...test.options, composerModelController: controller });
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness));
    });
    await act(async () => {
      expect(await submit.send()).toBe(true);
    });
    expect(test.setModel).toHaveBeenCalledWith({
      ...identity,
      profile: 'work',
      sessionId: 'history',
      scope: 'session',
    });
    expect(test.submitPrompt).toHaveBeenCalledTimes(1);
    expect(test.reportError).not.toHaveBeenCalled();
  });
});

function installChatApi() {
  const created = { ...session('new-real-id'), title: null };
  const listSessions = vi.fn(async (input: { archived?: string; profile?: string }) =>
    input.archived === 'only' || input.profile !== 'work' ? [] : [session('old')]
  );
  const createSession = vi.fn(async () => created);
  const submitPrompt = vi.fn(async (_input: { sessionId: string; text: string }) => ({
    accepted: true,
  }));
  const onEvent = vi.fn((_receive: (event: PublicOriaCoreHostEvent) => void) => vi.fn());
  Object.assign(window, {
    electronAPI: {
      oriaCore: {
        listProfiles: vi.fn(async () => ['work']),
        listSessions,
        listProfileHandoffWorkflows: vi.fn(async () => ({
          workflows: [],
          handoffs: [],
          tombstones: [],
        })),
        reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
        getStatus: vi.fn(async () => ({ state: 'ready' })),
        onEvent,
        onStatus: vi.fn(() => vi.fn()),
        createSession,
        submitPrompt,
        activateSession: vi.fn(async () => undefined),
        activateWorkspace: vi.fn(async () => ({ ok: true, cwd: null })),
        getHistory: vi.fn(async () => []),
        listApprovals: vi.fn(async () => []),
        closeSession: vi.fn(async () => undefined),
        deleteSession: vi.fn(async () => undefined),
        setSessionArchived: vi.fn(async () => undefined),
      },
    },
  });
  return { created, listSessions, createSession, submitPrompt, onEvent };
}

describe('Wave 6A new conversation sidebar', () => {
  let chat!: ReturnType<typeof useOriaCoreChat>;
  async function mount() {
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness));
    });
  }
  it('keeps the accepted first prompt at the top while a lagging session list catches up', async () => {
    const test = installChatApi();
    await mount();
    await act(async () => {
      await chat.startConversation({
        text: 'RPE Harness.',
        workspace: { workspaceKind: 'projectless', profile: 'work' },
        intent: chat.beginSessionCreationIntent(),
      });
    });
    expect(chat.projection.activeSessionId).toBe(test.created.sessionId);
    expect(chat.projection.sessions[0]).toMatchObject({
      sessionId: test.created.sessionId,
      storedSessionId: test.created.storedSessionId,
      profile: 'work',
      title: 'RPE Harness.',
    });
    expect(chat.projection.sessions[0]!.updatedAt).toBeTruthy();
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(chat.projection.sessions[0]!.sessionId).toBe(test.created.sessionId);
    expect(chat.projection.activeSessionId).toBe(test.created.sessionId);
    expect(projectOriaCoreProductSessions(chat.projection, [], [], 'en')[0]).toMatchObject({
      id: test.created.sessionId,
      title: 'RPE Harness.',
      oriaCoreProfile: 'work',
      messages: [expect.objectContaining({ content: 'RPE Harness.' })],
    });
    test.listSessions.mockImplementation(async (input) =>
      input.archived === 'only' || input.profile !== 'work'
        ? []
        : [{ ...test.created, title: 'Authoritative title' }, session('old')]
    );
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(
      chat.projection.sessions.filter((row) => row.sessionId === test.created.sessionId)
    ).toHaveLength(1);
    expect(chat.projection.sessions[0]!.title).toBe('Authoritative title');
    test.listSessions.mockResolvedValue([]);
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
      false
    );
  });
  it('shows a session.created event immediately while list IPC is still behind', async () => {
    const test = installChatApi();
    await mount();
    act(() =>
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: test.created.sessionId,
        type: 'session.created',
        payload: { ...test.created, title: 'RPE Harness.', first_prompt: 'RPE Harness.' },
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent)
    );
    expect(chat.projection.sessions[0]).toMatchObject({
      sessionId: test.created.sessionId,
      storedSessionId: test.created.storedSessionId,
      profile: 'work',
      title: 'RPE Harness.',
    });
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(chat.projection.sessions[0]!.sessionId).toBe(test.created.sessionId);
  });
  it('does not treat another profile with the same stored ID as acknowledgment', async () => {
    const test = installChatApi();
    await mount();
    await act(async () => {
      await chat.startConversation({
        text: 'RPE Harness.',
        workspace: { workspaceKind: 'projectless', profile: 'work' },
        intent: chat.beginSessionCreationIntent(),
      });
    });
    test.listSessions.mockImplementation(async (input) =>
      input.archived === 'only' || input.profile
        ? []
        : [{ ...test.created, profile: null, sessionId: 'other-profile' }]
    );
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(chat.projection.sessions[0]).toMatchObject({
      sessionId: test.created.sessionId,
      profile: 'work',
    });
    expect(chat.projection.activeSessionId).toBe(test.created.sessionId);
  });
  it('adopts a newly listed public ID for the same durable session without duplicating it', async () => {
    const test = installChatApi();
    await mount();
    await act(async () => {
      await chat.startConversation({
        text: 'RPE Harness.',
        workspace: { workspaceKind: 'projectless', profile: 'work' },
        intent: chat.beginSessionCreationIntent(),
      });
    });
    test.listSessions.mockImplementation(async (input) =>
      input.archived === 'only' || input.profile !== 'work'
        ? []
        : [{ ...test.created, sessionId: 'new-public-id', title: 'Listed title' }]
    );
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(chat.projection.sessions).toHaveLength(1);
    expect(chat.projection.activeSessionId).toBe('new-public-id');
    expect(chat.projection.sessions[0]!.title).toBe('Listed title');
  });
  it.each(['closeSession', 'archiveSession', 'deleteSession'] as const)(
    'does not resurrect an unlisted created row after successful %s',
    async (action) => {
      const test = installChatApi();
      await mount();
      await act(async () => {
        await chat.startConversation({
          text: 'RPE Harness.',
          workspace: { workspaceKind: 'projectless', profile: 'work' },
          intent: chat.beginSessionCreationIntent(),
        });
      });
      await act(async () => {
        await chat[action](test.created.sessionId);
      });
      expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
        false
      );
      act(() =>
        test.onEvent.mock.calls[0]![0]({
          ownerId: 1,
          session_id: test.created.sessionId,
          type: 'session.created',
          payload: { ...test.created, first_prompt: 'RPE Harness.' },
          receivedAt: Date.now(),
        } as PublicOriaCoreHostEvent)
      );
      await act(async () => {
        await chat.reloadSessions();
      });
      expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
        false
      );
    }
  );
  it('lets an authoritative archived row retire the unlisted recent entry', async () => {
    const test = installChatApi();
    await mount();
    await act(async () => {
      await chat.startConversation({
        text: 'RPE Harness.',
        workspace: { workspaceKind: 'projectless', profile: 'work' },
        intent: chat.beginSessionCreationIntent(),
      });
    });
    test.listSessions.mockImplementation(async (input) =>
      input.archived === 'only' && input.profile === 'work'
        ? [{ ...test.created, title: 'Archived title' }]
        : []
    );
    await act(async () => {
      await chat.reloadSessions();
    });
    expect(chat.projection.sessions).toEqual([]);
    expect(chat.projection.archivedSessions?.[0]!.storedSessionId).toBe(
      test.created.storedSessionId
    );
  });
  it('does not invent sidebar identity from an incomplete creation event', async () => {
    const test = installChatApi();
    await mount();
    act(() =>
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: 'unknown-runtime',
        type: 'session.created',
        payload: {},
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent)
    );
    expect(chat.projection.sessions.some((row) => row.sessionId === 'unknown-runtime')).toBe(false);
  });
  it('does not turn an early runtime creation event into acceptance of a rejected first prompt', async () => {
    const test = installChatApi();
    const pending = deferred<{ accepted: boolean }>();
    test.submitPrompt.mockImplementationOnce(() => pending.promise);
    await mount();
    let starting!: ReturnType<typeof chat.startConversation>;
    await act(async () => {
      starting = chat.startConversation({
        text: 'RPE Harness.',
        workspace: { workspaceKind: 'projectless', profile: 'work' },
        intent: chat.beginSessionCreationIntent(),
      });
    });
    act(() =>
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: test.created.sessionId,
        type: 'session.created',
        payload: { ...test.created, first_prompt: 'RPE Harness.' },
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent)
    );
    await act(async () => {
      pending.resolve({ accepted: false });
      await expect(starting).resolves.toMatchObject({ status: 'failed' });
    });
    expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
      false
    );
    expect(window.electronAPI.oriaCore.closeSession).toHaveBeenCalledWith(test.created.sessionId);
    act(() =>
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: test.created.sessionId,
        type: 'session.created',
        payload: { ...test.created, first_prompt: 'RPE Harness.' },
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent)
    );
    expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
      false
    );
  });
  it('does not retain a creation event when the new conversation security policy is rejected', async () => {
    const test = installChatApi();
    await mount();
    test.createSession.mockImplementationOnce(async () => {
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: test.created.sessionId,
        type: 'session.created',
        payload: test.created,
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent);
      return test.created;
    });
    Object.assign(window.electronAPI.oriaCore, {
      setPermissionMode: vi.fn(async () => ({
        currentModeId: 'dont_ask',
        executionPolicy: 'trusted',
        availableModes: [],
      })),
    });
    await act(async () => {
      await expect(
        chat.startConversation({
          text: 'RPE Harness.',
          workspace: { workspaceKind: 'projectless', profile: 'work' },
          intent: chat.beginSessionCreationIntent(),
          permissionMode: { modeId: 'default', executionPolicy: 'strict' },
        })
      ).resolves.toMatchObject({ status: 'failed' });
    });
    expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
      false
    );
    expect(test.submitPrompt).not.toHaveBeenCalled();
  });
  it('reconciles a first creation event arriving only after its first prompt was rejected', async () => {
    const test = installChatApi();
    await mount();
    test.submitPrompt.mockResolvedValueOnce({ accepted: false });
    await act(async () => {
      await expect(
        chat.startConversation({
          text: 'RPE Harness.',
          workspace: { workspaceKind: 'projectless', profile: 'work' },
          intent: chat.beginSessionCreationIntent(),
        })
      ).resolves.toMatchObject({ status: 'failed' });
    });
    act(() =>
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: test.created.sessionId,
        type: 'session.created',
        payload: test.created,
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent)
    );
    expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
      false
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(chat.projection.sessions.some((row) => row.sessionId === test.created.sessionId)).toBe(
      false
    );
    const later = {
      ...test.created,
      sessionId: 'later-accepted',
      storedSessionId: 'stored-later',
      title: 'Later accepted conversation',
    };
    test.listSessions.mockImplementation(async (input) =>
      input.archived === 'only' || input.profile !== 'work' ? [] : [later]
    );
    await act(async () => {
      test.onEvent.mock.calls[0]![0]({
        ownerId: 1,
        session_id: later.sessionId,
        type: 'session.created',
        payload: later,
        receivedAt: Date.now(),
      } as PublicOriaCoreHostEvent);
    });
    expect(chat.projection.sessions[0]).toMatchObject({
      sessionId: later.sessionId,
      title: later.title,
    });
  });
});
