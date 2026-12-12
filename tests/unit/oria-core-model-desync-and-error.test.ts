import { createElement } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreComposerSubmit } from '../../src/modules/oria-shell/hooks/useOriaCoreComposerSubmit';
import type { OriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';
import { useOriaCoreChat } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import {
  formatOriaCoreChatProjectionErrors,
  formatOriaCoreDesktopError,
} from '../../src/modules/oria-shell/hooks/oriaCoreDesktopErrorFormatting';
import { emptyOriaCoreChatProjection } from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { useAppStore } from '../../src/stores/useAppStore';
import { oriaCoreComposerDisplayedModel } from '../../src/modules/oria-shell/hooks/oriaCoreComposerDisplayedModel';
import { projectOriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';

const displayed = { provider: 'qwen', model: 'qwen3.8-flash' };
const removed = { provider: 'custom', model: 'mimo-v2.6-pro' };
const rawError =
  "Model 'mimo-v2.6-pro' isn't available on custom. Pick a different model with /model (or hermes model in a terminal). Provider said: HTTP 404: Model not exist.";
type SubmitOptions = Parameters<typeof useOriaCoreComposerSubmit>[0];

function catalog(): OriaCoreModelCatalog {
  return {
    profile: 'work',
    current: displayed,
    sessionCurrent: removed,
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
            ...displayed,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('Composer displayed model selection', () => {
  it('falls back from a removed historical model to the configured profile default', () => {
    expect(oriaCoreComposerDisplayedModel(catalog(), null)).toEqual(displayed);
  });

  it('ignores a synthesized unavailable historical model even when its provider is configured', () => {
    const models = catalog();
    models.providers.push({ ...models.providers[0]!, slug: 'custom', models: [] });
    const projected = projectOriaCoreModelCatalog(models);
    expect(
      projected.providers.some((provider) =>
        provider.models.some((model) => model.model === removed.model)
      )
    ).toBe(true);
    expect(oriaCoreComposerDisplayedModel(projected, null)).toEqual(displayed);
  });

  it('preserves a valid historical selection over a different configured default', () => {
    const models = catalog();
    const historical = { provider: 'qwen', model: 'qwen-history' };
    models.providers[0]!.models.push({ ...models.providers[0]!.models[0]!, ...historical });
    models.sessionCurrent = historical;
    expect(oriaCoreComposerDisplayedModel(models, null)).toEqual(historical);
  });

  it('preserves a valid deferred selection over both current identities', () => {
    const models = catalog();
    const pending = { provider: 'qwen', model: 'qwen-next' };
    models.providers[0]!.models.push({ ...models.providers[0]!.models[0]!, ...pending });
    models.sessionCurrent = displayed;
    models.deferred = pending;
    expect(oriaCoreComposerDisplayedModel(models, null)).toEqual(pending);
  });

  it('keeps explicit draft choices visible for validation by the draft submission path', () => {
    expect(oriaCoreComposerDisplayedModel(catalog(), removed)).toEqual(removed);
  });
});

function expectDraftRestored(setDraft: ReturnType<typeof vi.fn>) {
  expect(setDraft).toHaveBeenCalledTimes(2);
  expect(setDraft).toHaveBeenNthCalledWith(1, '');
  const restore = setDraft.mock.calls[1][0];
  expect(restore('')).toBe('preserve my input');
  expect(restore('newer input')).toBe('newer input');
}

function setupOptions() {
  const models = catalog();
  const calls: string[] = [];
  const setModel = vi.fn(async (input: PublicOriaCoreSetModelInput) => {
    calls.push('switch');
    return {
      ...input,
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    } as PublicOriaCoreSetModelResult;
  });
  const submitPrompt = vi.fn(async () => {
    calls.push('submit');
    return true;
  });
  vi.stubGlobal('window', { electronAPI: { oriaCore: { setModel, submitPrompt } } });
  const reportError = vi.fn();
  const setDraft = vi.fn();
  const options = {
    chat: {
      reportError,
      submitPrompt: vi.fn(async (text: string, paths: string[], expected: string) => {
        await window.electronAPI.oriaCore.submitPrompt({
          sessionId: expected ?? 'public-A',
          text,
          ...(paths.length ? { attachmentIds: paths } : {}),
        });
        return true;
      }),
    },
    projection: {
      activeSessionId: 'public-A',
      sessions: [{ sessionId: 'public-A', storedSessionId: 'stored-A', profile: 'work' }],
    },
    activeSession: { storedSessionId: 'stored-A', oriaCoreProfile: 'work' },
    newConversationDraftRef: { current: { draft: null } },
    activeNewConversationDraft: null,
    draft: 'preserve my input',
    setDraft,
    goalArmed: false,
    settings: { language: 'en' },
    composerIdentity: displayed,
    composerModelController: {
      setModel: vi.fn((input: Omit<PublicOriaCoreSetModelInput, 'profile'>) =>
        window.electronAPI.oriaCore.setModel({ ...input, profile: 'work' })
      ),
    },
    composerModelOption: models.providers[0]!.models[0],
    composerCatalogRef: {
      current: {
        authorityKey: JSON.stringify(['work', 'public-A']),
        catalog: models,
        stale: false,
      },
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
  return { options, calls, setModel, submitPrompt, reportError, setDraft };
}

describe('historical session displayed model submission', () => {
  let renderer: RenderedTree | undefined;
  let latest!: ReturnType<typeof useOriaCoreComposerSubmit>;
  async function render(options: SubmitOptions) {
    function Harness({ value }: { value: SubmitOptions }) {
      latest = useOriaCoreComposerSubmit(value);
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness, { value: options }));
    });
    return async (next: SubmitOptions) => {
      await act(async () => {
        renderer!.update(createElement(Harness, { value: next }));
      });
    };
  }
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('switches a stale durable session to the displayed model before submitting IPC', async () => {
    const fixture = setupOptions();
    await render(fixture.options);
    expect(await latest.send()).toBe(true);
    expect(fixture.calls).toEqual(['switch', 'submit']);
    expect(fixture.setModel).toHaveBeenCalledWith({
      ...displayed,
      profile: 'work',
      sessionId: 'public-A',
      scope: 'session',
    });
    expect(fixture.submitPrompt).toHaveBeenCalledWith({
      sessionId: 'public-A',
      text: 'preserve my input',
    });
  });

  it.each(['rejected', 'deferred', 'confirmation', 'mismatched'] as const)(
    'does not submit or consume the draft when the model switch is %s',
    async (failure) => {
      const fixture = setupOptions();
      if (failure === 'rejected') fixture.setModel.mockRejectedValueOnce(new Error(rawError));
      else
        fixture.setModel.mockResolvedValueOnce({
          ...displayed,
          scope: 'session',
          deferred: failure === 'deferred',
          confirmationRequired: failure === 'confirmation',
          confirmationMessage: null,
          ...(failure === 'mismatched' ? { model: 'wrong' } : {}),
        });
      await render(fixture.options);
      expect(await latest.send()).toBe(false);
      expect(fixture.submitPrompt).not.toHaveBeenCalled();
      expectDraftRestored(fixture.setDraft);
      expect(fixture.reportError).toHaveBeenCalled();
      expect(fixture.reportError.mock.lastCall?.[0]).not.toMatch(/\/model|terminal/iu);
    }
  );

  it('does not switch an already valid current session model', async () => {
    const fixture = setupOptions();
    fixture.options.composerCatalogRef.current.catalog!.sessionCurrent = displayed;
    await render(fixture.options);
    expect(await latest.send()).toBe(true);
    expect(fixture.calls).toEqual(['submit']);
  });

  it('preserves an already valid deferred next-turn selection without overwriting its scope', async () => {
    const fixture = setupOptions();
    fixture.options.composerCatalogRef.current.catalog!.deferred = displayed;
    await render(fixture.options);
    expect(await latest.send()).toBe(true);
    expect(fixture.calls).toEqual(['submit']);
  });

  it('reconciles an invalid deferred override even when sessionCurrent matches the display', async () => {
    const fixture = setupOptions();
    const catalog = fixture.options.composerCatalogRef.current.catalog!;
    catalog.sessionCurrent = displayed;
    catalog.deferred = removed;
    await render(fixture.options);
    expect(await latest.send()).toBe(true);
    expect(fixture.calls).toEqual(['switch', 'submit']);
  });

  it.each([
    'stale',
    'wrong-profile',
    'wrong-session',
    'invalid-identity',
    'unconfigured',
    'wrong-row',
  ] as const)('refuses stale or mismatched submission authority: %s', async (reason) => {
    const fixture = setupOptions();
    const committed = fixture.options.composerCatalogRef.current;
    if (reason === 'stale') committed.stale = true;
    if (reason === 'wrong-profile') committed.catalog!.profile = 'other';
    if (reason === 'wrong-session') committed.authorityKey = JSON.stringify(['work', 'public-B']);
    if (reason === 'invalid-identity')
      Object.assign(fixture.options, { composerIdentity: removed });
    if (reason === 'unconfigured') committed.catalog!.providers[0]!.configured = false;
    if (reason === 'wrong-row') fixture.options.activeSession!.storedSessionId = 'other';
    await render(fixture.options);
    expect(await latest.send()).toBe(false);
    expect(fixture.setModel).not.toHaveBeenCalled();
    expect(fixture.submitPrompt).not.toHaveBeenCalled();
    expectDraftRestored(fixture.setDraft);
  });

  it('reconciles a missing sessionCurrent even if the profile default is valid', async () => {
    const fixture = setupOptions();
    fixture.options.composerCatalogRef.current.catalog!.sessionCurrent = null;
    await render(fixture.options);
    expect(await latest.send()).toBe(true);
    expect(fixture.calls).toEqual(['switch', 'submit']);
  });

  it('cancels a send if the model catalog becomes stale during the switch', async () => {
    const fixture = setupOptions();
    const receipt = deferred<PublicOriaCoreSetModelResult>();
    fixture.setModel.mockImplementationOnce(() => receipt.promise);
    await render(fixture.options);
    const sending = latest.send();
    fixture.options.composerCatalogRef.current.stale = true;
    receipt.resolve({
      ...displayed,
      scope: 'session',
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    });
    expect(await sending).toBe(false);
    expect(fixture.submitPrompt).not.toHaveBeenCalled();
  });

  it('does not send a delayed switch result after navigating away and back', async () => {
    const fixture = setupOptions();
    const receipt = deferred<PublicOriaCoreSetModelResult>();
    fixture.setModel.mockImplementationOnce(() => receipt.promise);
    const rerender = await render(fixture.options);
    const sending = latest.send();
    await rerender({
      ...fixture.options,
      projection: { ...fixture.options.projection, activeSessionId: 'public-B' },
    });
    await rerender(fixture.options);
    receipt.resolve({
      ...displayed,
      scope: 'session',
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    });
    expect(await sending).toBe(false);
    expect(fixture.submitPrompt).not.toHaveBeenCalled();
    expect(fixture.reportError).not.toHaveBeenCalled();
  });

  it('does not double-submit while model reconciliation is pending', async () => {
    const fixture = setupOptions();
    const receipt = deferred<PublicOriaCoreSetModelResult>();
    fixture.setModel.mockImplementationOnce(() => receipt.promise);
    await render(fixture.options);
    const sending = latest.send();
    expect(await latest.send()).toBe(false);
    receipt.resolve({
      ...displayed,
      scope: 'session',
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    });
    expect(await sending).toBe(true);
    expect(fixture.setModel).toHaveBeenCalledTimes(1);
    expect(fixture.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('preserves the new-conversation create-and-submit model override path', async () => {
    const fixture = setupOptions();
    const snapshot = {
      profile: 'work',
      project: null,
      modelOverride: displayed,
      capabilitySelection: { fast: false, reasoningEffort: null },
      normalizedText: 'draft hello',
      attachmentPaths: [],
    };
    const startConversation = vi.fn(async () => ({ status: 'committed', sessionId: 'created' }));
    Object.assign(fixture.options.chat, { beginSessionCreationIntent: vi.fn(), startConversation });
    Object.assign(fixture.options.newConversationDraftRef.current, {
      draft: { text: 'draft hello' },
      beginSubmission: () => snapshot,
      isCurrent: () => true,
      commit: () => true,
    });
    Object.assign(fixture.options, {
      activeNewConversationDraft: { text: 'draft hello' },
      markProfileHandoffSelectionIntent: vi.fn(),
    });
    await render(fixture.options);
    expect(await latest.send()).toBe(true);
    expect(startConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'draft hello',
        options: {
          modelOverride: {
            catalog: fixture.options.composerCatalogRef.current.catalog,
            identity: displayed,
          },
        },
      })
    );
    expect(fixture.setModel).not.toHaveBeenCalled();
    expect(fixture.submitPrompt).not.toHaveBeenCalled();
  });
});

describe('desktop unavailable-model errors', () => {
  it.each(['en', 'zh'])(
    'replaces CLI instructions with desktop selector guidance in %s',
    (language) => {
      const formatted = formatOriaCoreDesktopError(rawError, language);
      expect(formatted).toContain('mimo-v2.6-pro');
      expect(formatted).toContain(language === 'zh' ? '模型选择器' : 'model selector');
      expect(formatted).toContain(language === 'zh' ? '服务端返回不存在' : 'server could not find');
      expect(formatted).not.toMatch(/\/model|terminal|hermes model/iu);
    }
  );

  it.each([
    'HTTP 404: Model not exist.',
    'Choose with hermes model in a terminal',
    "Error invoking remote method 'oria-engine:send-message': Error: " + rawError,
  ])('also translates missing-model and wrapped errors: %s', (error) => {
    expect(formatOriaCoreDesktopError(error, 'en')).toContain('model selector');
    expect(formatOriaCoreDesktopError(error, 'en')).not.toMatch(/\/model|terminal/iu);
  });

  it('preserves unrelated authored provider failures', () => {
    const message = 'Model refused the request: content policy';
    expect(formatOriaCoreDesktopError(message, 'zh')).toBe(message);
  });

  it.each([
    'admission_conflict',
    'The session not found warning can appear during startup.',
    'For example, OriaCoreJsonRpcError: admission_conflict is a server refusal.',
    "Error occurred in handler for 'workspace:open-file': File not found.",
  ])('preserves unwrapped chat text: %s', (message) => {
    expect(formatOriaCoreDesktopError(message, 'en')).toBe(message);
  });

  it.each([
    'OriaCoreJsonRpcError: admission_conflict',
    "Error invoking remote method 'oria-engine:activate-session': Error: not_found",
    "Error occurred in handler for 'oria-engine:activate-session': Error: storage_unavailable",
  ])('localizes transport errors at the start of chat text: %s', (message) => {
    expect(formatOriaCoreDesktopError(message, 'zh')).toBe('此对话暂不可用，请重新打开。');
  });

  it('formats transport errors in assistant, system and streaming text while preserving normal content', () => {
    const error = 'OriaCoreJsonRpcError: admission_conflict';
    const prose = 'For example, the session not found error can follow a restart.';
    const friendly = '此对话暂不可用，请重新打开。';
    const segment = { id: 'segment', kind: 'text' as const, text: error };
    const projection = emptyOriaCoreChatProjection({ state: 'ready', version: '', commit: '' });
    projection.messages = [
      { id: '1', role: 'assistant', content: error, turnSegments: [segment] },
      { id: '2', role: 'system', content: error },
      { id: '3', role: 'user', content: error },
      { id: '4', role: 'assistant', content: prose },
    ];
    projection.streamingText = error;
    projection.turnSegments = [segment];

    const formatted = formatOriaCoreChatProjectionErrors(projection, 'zh');
    expect(formatted.messages.map(({ content }) => content)).toEqual([
      friendly,
      friendly,
      error,
      prose,
    ]);
    expect(formatted.messages[0]?.turnSegments).toEqual([{ ...segment, text: friendly }]);
    expect(formatted.turnSegments).toEqual([{ ...segment, text: friendly }]);
    expect(formatted.streamingText).toBe(friendly);
  });
});

describe('chat error presentation integration', () => {
  let renderer: RenderedTree | undefined;
  let chat!: ReturnType<typeof useOriaCoreChat>;
  const initialSettings = useAppStore.getState().settings;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    useAppStore.setState({ settings: initialSettings });
    vi.unstubAllGlobals();
  });
  async function mount(language: 'en' | 'zh') {
    useAppStore.setState({ settings: { ...initialSettings, language } });
    const history = vi.fn(async () => [
      { role: 'user', content: rawError, rowId: 1 },
      { role: 'assistant', content: rawError, rowId: 2, is_error: true },
    ]);
    const onEvent = vi.fn(() => vi.fn());
    const submitPrompt = vi.fn(async () => {
      throw new Error(rawError);
    });
    vi.stubGlobal('window', {
      location: { search: '' },
      electronAPI: {
        oriaCore: {
          listProfiles: vi.fn(async () => []),
          listSessions: vi.fn(async ({ archived }: { archived: string }) =>
            archived === 'only'
              ? []
              : [
                  {
                    sessionId: 'public-A',
                    storedSessionId: 'stored-A',
                    profile: null,
                    title: 'A',
                    workspaceKind: 'projectless',
                    cwd: null,
                    projectId: null,
                    parentSessionId: null,
                    updatedAt: '2026-11-30T00:00:00Z',
                    pinned: false,
                    semanticArchive: null,
                  },
                ]
          ),
          listProfileHandoffWorkflows: vi.fn(async () => ({
            workflows: [],
            handoffs: [],
            tombstones: [],
          })),
          reconcileProfileHandoffs: vi.fn(async () => ({ repaired: [], recoveryRequired: [] })),
          getStatus: vi.fn(async () => ({ state: 'ready', version: 'test', commit: 'test' })),
          onEvent,
          onStatus: vi.fn(() => vi.fn()),
          activateSession: vi.fn(async () => undefined),
          activateWorkspace: vi.fn(async () => ({ ok: true, cwd: null })),
          getHistory: history,
          listApprovals: vi.fn(async () => []),
          submitPrompt,
        },
      },
    });
    function Harness() {
      chat = useOriaCoreChat();
      return null;
    }
    await act(async () => {
      renderer = create(createElement(Harness));
    });
    await act(async () => {
      await chat.activateSession('public-A');
    });
    return { onEvent, submitPrompt };
  }

  it.each(['en', 'zh'] as const)(
    'translates recovered history and failed submit errors in %s',
    async (language) => {
      await mount(language);
      expect(chat.projection.messages[0]?.content).toBe(rawError);
      expect(chat.projection.messages[1]?.content).toContain(
        language === 'zh' ? '模型选择器' : 'model selector'
      );
      expect(chat.projection.messages[1]?.content).not.toMatch(/\/model|terminal/iu);
      await act(async () => {
        expect(await chat.submitPrompt('hello')).toBe(false);
      });
      expect(chat.error).toContain(language === 'zh' ? '模型选择器' : 'model selector');
      expect(chat.error).not.toMatch(/\/model|terminal/iu);
    }
  );

  it('translates live completed error messages and their text segments', async () => {
    const api = await mount('zh');
    const receive = api.onEvent.mock.calls[0]![0] as unknown as (event: unknown) => void;
    act(() =>
      receive({
        type: 'message.complete',
        session_id: 'public-A',
        payload: { status: 'error', text: rawError },
        receivedAt: Date.now(),
      })
    );
    const message = chat.projection.messages.at(-1)!;
    expect(message.content).toContain('模型选择器');
    expect(JSON.stringify(message.turnSegments)).not.toMatch(/\/model|terminal/iu);
    expect(JSON.stringify(chat.projection.turnSegments)).not.toMatch(/\/model|terminal/iu);
  });
});
