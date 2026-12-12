import { StrictMode } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useOriaCoreModelCatalog,
  type OriaCoreModelCatalogController,
  type OriaCoreModelCatalogOptions,
} from '../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';

function model(provider: string, id: string): PublicOriaCoreModelOption {
  return {
    provider,
    model: id,
    name: id,
    featured: false,
    supportsFast: false,
    supportsReasoning: false,
    contextWindow: null,
    inputPrice: null,
    outputPrice: null,
    warning: null,
  };
}

function catalog(
  profile: string | null,
  provider = profile ?? 'launch',
  modelId = `${provider}-model`,
  providers?: PublicOriaCoreModelProvider[]
): PublicOriaCoreModelCatalog {
  return {
    profile,
    current: { provider, model: modelId },
    sessionCurrent: null,
    deferred: null,
    providers: providers ?? [providerRow(provider, true, [model(provider, modelId)])],
    refreshedAt: '2026-08-16T04:05:06.000Z',
  };
}

function providerRow(
  slug: string,
  configured: boolean,
  models: PublicOriaCoreModelOption[] = [model(slug, `${slug}-model`)]
): PublicOriaCoreModelProvider {
  return {
    slug,
    name: slug,
    source: 'builtin',
    configured,
    authenticated: configured,
    available: configured,
    current: configured,
    userDefined: false,
    authKind: 'api_key',
    warning: null,
    models,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function setResult(
  modelId: string,
  overrides: Partial<PublicOriaCoreSetModelResult> = {}
): PublicOriaCoreSetModelResult {
  return {
    provider: 'anthropic',
    model: modelId,
    scope: 'session',
    deferred: false,
    confirmationRequired: false,
    confirmationMessage: null,
    ...overrides,
  };
}

function oriaCoreApi(overrides: Record<string, unknown> = {}) {
  return {
    listModelOptions: vi.fn(async ({ profile }: { profile: string | null }) => catalog(profile)),
    listAdvancedModelSettings: vi.fn(async ({ profile }: { profile: string | null }) => ({
      profile,
      auxiliary: {
        main: { provider: 'anthropic', model: 'default-model' },
        tasks: [],
      },
      moa: {
        defaultPreset: 'default',
        activePreset: '',
        presetCount: 1,
        enabledPresetCount: 0,
        defaultPresetComplete: true,
        enabled: false,
        aggregator: { provider: 'anthropic', model: 'default-model' },
        referenceModelCount: 0,
      },
    })),
    setAuxiliaryModel: vi.fn(async () => undefined),
    setModel: vi.fn(async (input: PublicOriaCoreSetModelInput) => setResult(input.model)),
    setSessionModelCapability: vi.fn(async (input) => input),
    saveModelProviderKey: vi.fn(async () => undefined),
    disconnectModelProvider: vi.fn(async () => undefined),
    startModelProviderAuth: vi.fn(async () => ({
      attemptId: 'attempt-1',
      kind: 'browser' as const,
      authorizationUrl: 'https://auth.example/authorize',
      userCode: null,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })),
    getModelProviderAuthStatus: vi.fn(async ({ attemptId }: { attemptId: string }) => ({
      attemptId,
      status: 'pending' as const,
    })),
    completeModelProviderAuth: vi.fn(async ({ attemptId }: { attemptId: string }) => ({
      attemptId,
      status: 'connected' as const,
    })),
    cancelModelProviderAuth: vi.fn(async () => undefined),
    testModelProvider: vi.fn(async ({ provider }: { provider: string }) => ({
      provider,
      ok: true,
      reachable: true,
      authenticated: true,
      message: null,
      checkedAt: '2026-08-22T04:05:06.000Z',
    })),
    testCustomModelProvider: vi.fn(async () => ({ ok: true, reachable: true, models: ['custom'] })),
    upsertCustomModelProvider: vi.fn(async () => providerRow('custom', true)),
    preflightDeleteCustomModelProvider: vi.fn(async ({ provider }: { provider: string }) => ({
      provider,
      profileDefault: false,
      sessionCount: 0,
      automationCount: 0,
      fallbackCount: 0,
      auxiliaryCount: 0,
      requiresConfirmation: false,
      revision: 'revision-1',
    })),
    deleteCustomModelProvider: vi.fn(async () => undefined),
    preflightCopyProfileModels: vi.fn(async () => ({ providers: [], continuousSync: false })),
    copyProfileModels: vi.fn(async () => ({ providers: [], continuousSync: false })),
    repairSessionModelIdentity: vi.fn(
      async ({ profile, provider, sessionId }: PublicOriaCoreSessionModelRepairRequest) => ({
        status: 'repaired' as const,
        profile,
        sessionId,
        provider,
        model: 'repaired-model',
      })
    ),
    ...overrides,
  };
}

describe('useOriaCoreModelCatalog', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    oriaCoreInvalidationBus.resetForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function renderCatalog(initial: OriaCoreModelCatalogOptions) {
    let latest!: OriaCoreModelCatalogController;
    function Harness(props: OriaCoreModelCatalogOptions) {
      latest = useOriaCoreModelCatalog(props);
      return null;
    }
    await act(async () => {
      renderer = create(<Harness {...initial} />);
    });
    return {
      current: () => latest,
      rerender: async (next: OriaCoreModelCatalogOptions) => {
        await act(async () => {
          renderer?.update(<Harness {...next} />);
        });
      },
      unmount: () => act(() => renderer?.unmount()),
    };
  }

  it('waits for session ownership after a cold start and drops superseded session reads', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const first = { profile: 'qa', sessionId: 'restored-1', sessionOwnershipPending: true };
    const second = { ...first, sessionId: 'restored-2' };
    const view = await renderCatalog(first);
    await view.rerender(second);
    expect(view.current().loading).toBe(true);
    expect(view.current().error).toBeNull();
    expect(api.listModelOptions).not.toHaveBeenCalled();
    await view.rerender({ ...second, sessionOwnershipPending: false });
    expect(api.listModelOptions).toHaveBeenCalledExactlyOnceWith({
      profile: 'qa',
      sessionId: 'restored-2',
      explicitOnly: true,
    });
    expect(view.current().loading).toBe(false);
    expect(view.current().stale).toBe(false);
    expect(view.current().catalog?.profile).toBe('qa');
  });

  it('keeps draft and Profile reads independent of a pending session activation', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const view = await renderCatalog({ profile: 'qa', sessionOwnershipPending: true });
    expect(api.listModelOptions).toHaveBeenCalledExactlyOnceWith({
      profile: 'qa',
      explicitOnly: true,
    });
    expect(view.current().catalog?.profile).toBe('qa');
    expect(view.current().stale).toBe(false);
  });

  it('refreshes the current session catalog once after config or profile invalidation', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    await renderCatalog({ profile: 'qa', sessionId: 'session-1' });
    expect(api.listModelOptions).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    await act(async () => {
      oriaCoreInvalidationBus.emit(['config']);
      oriaCoreInvalidationBus.emit(['profiles']);
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(api.listModelOptions).toHaveBeenCalledTimes(2);
    expect(api.listModelOptions).toHaveBeenLastCalledWith({
      profile: 'qa',
      sessionId: 'session-1',
      explicitOnly: true,
    });
  });

  it('shares only matching mount reads while manual refreshes remain independent', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    let composer!: OriaCoreModelCatalogController;
    let center!: OriaCoreModelCatalogController;
    function Harness() {
      composer = useOriaCoreModelCatalog({ profile: 'qa', sessionId: 's1' });
      center = useOriaCoreModelCatalog({ profile: 'qa', sessionId: 's1' });
      useOriaCoreModelCatalog({ profile: 'qa', sessionId: 's2' });
      useOriaCoreModelCatalog({ profile: 'work', sessionId: 's1' });
      return null;
    }
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(api.listModelOptions).toHaveBeenCalledTimes(3);
    expect(composer.catalog?.profile).toBe('qa');
    expect(center.catalog).toBe(composer.catalog);
    await act(async () => {
      await Promise.all([center.refresh(), composer.refresh()]);
    });
    expect(api.listModelOptions).toHaveBeenCalledTimes(5);
  });

  it('commits the catalog after the development StrictMode lifecycle replay', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    let latest!: OriaCoreModelCatalogController;
    function Harness() {
      latest = useOriaCoreModelCatalog({ profile: 'qa' });
      return null;
    }

    await act(async () => {
      renderer = create(
        <StrictMode>
          <Harness />
        </StrictMode>
      );
    });

    expect(latest.catalog?.profile).toBe('qa');
    expect(api.listModelOptions).toHaveBeenCalledOnce();
  });

  it('force refreshes a retained stale catalog once when ready events repeat', async () => {
    let onStatus!: (status: { state: string }) => void;
    const recovered = deferred<PublicOriaCoreModelCatalog>();
    const listModelOptions = vi
      .fn()
      .mockResolvedValueOnce(catalog('qa', 'old'))
      .mockRejectedValueOnce(new Error('catalog offline'))
      .mockReturnValueOnce(recovered.promise);
    const api = oriaCoreApi({
      listModelOptions,
      onStatus: (listener: typeof onStatus) => {
        onStatus = listener;
        return vi.fn();
      },
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'session-qa' });
    await act(async () => void (await hook.current().refresh()));
    expect(hook.current().stale).toBe(true);

    await act(async () => {
      onStatus({ state: 'ready' });
      onStatus({ state: 'ready' });
    });
    expect(listModelOptions).toHaveBeenCalledTimes(3);
    expect(listModelOptions).toHaveBeenLastCalledWith({
      profile: 'qa',
      sessionId: 'session-qa',
      explicitOnly: true,
      refresh: true,
    });
    await act(async () => recovered.resolve(catalog('qa', 'recovered')));
    expect(hook.current().catalog?.current?.provider).toBe('recovered');
    expect(hook.current().stale).toBe(false);
    expect(hook.current().error).toBeNull();
    expect(hook.current().loading).toBe(false);
  });

  it('recovers a startup readiness error with an existing fresh catalog', async () => {
    let onStatus!: (status: { state: string }) => void;
    const listModelOptions = vi
      .fn()
      .mockResolvedValueOnce(catalog('qa', 'old'))
      .mockRejectedValueOnce(new Error('Oria Engine is not ready (restarting)'))
      .mockResolvedValueOnce(catalog('qa', 'recovered'));
    const api = oriaCoreApi({
      listModelOptions,
      onStatus: (listener: typeof onStatus) => {
        onStatus = listener;
        return vi.fn();
      },
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(async () => hook.current().loadAvailableProviders());
    expect(hook.current().stale).toBe(false);
    expect(hook.current().error).toContain('not ready');

    await act(async () => onStatus({ state: 'ready' }));
    expect(hook.current().catalog?.current?.provider).toBe('recovered');
    expect(hook.current().error).toBeNull();
    expect(listModelOptions).toHaveBeenLastCalledWith({
      profile: 'qa',
      explicitOnly: true,
      refresh: true,
    });
  });

  it('coalesces ready recovery without a catalog and permits retry after a rejection', async () => {
    let onStatus!: (status: { state: string }) => void;
    const failed = deferred<PublicOriaCoreModelCatalog>();
    const listModelOptions = vi
      .fn()
      .mockRejectedValueOnce(new Error('Oria Engine is not ready (starting)'))
      .mockReturnValueOnce(failed.promise)
      .mockResolvedValueOnce(catalog('qa', 'recovered'));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: oriaCoreApi({
          listModelOptions,
          onStatus: (listener: typeof onStatus) => {
            onStatus = listener;
            return vi.fn();
          },
        }),
      },
    });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(async () => {
      onStatus({ state: 'ready' });
      onStatus({ state: 'ready' });
    });
    expect(listModelOptions).toHaveBeenCalledTimes(2);
    await act(async () => failed.reject(new Error('recovery unavailable')));
    expect(hook.current().error).toBe('recovery unavailable');
    expect(hook.current().loading).toBe(false);

    await act(async () => onStatus({ state: 'ready' }));
    expect(listModelOptions).toHaveBeenCalledTimes(3);
    expect(hook.current().catalog?.current?.provider).toBe('recovered');
    expect(hook.current().error).toBeNull();
  });

  it('does not let an older ready recovery overwrite a new Profile or start after unmount', async () => {
    let onStatus!: (status: { state: string }) => void;
    const qaRecovery = deferred<PublicOriaCoreModelCatalog>();
    const listModelOptions = vi
      .fn()
      .mockRejectedValueOnce(new Error('Oria Engine is not ready (starting)'))
      .mockReturnValueOnce(qaRecovery.promise)
      .mockResolvedValueOnce(catalog('writer'));
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: oriaCoreApi({
          listModelOptions,
          onStatus: (listener: typeof onStatus) => {
            onStatus = listener;
            return vi.fn();
          },
        }),
      },
    });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(async () => onStatus({ state: 'ready' }));
    const abandonedListener = onStatus;
    await hook.rerender({ profile: 'writer' });
    await act(async () => qaRecovery.resolve(catalog('qa', 'late')));
    expect(hook.current().catalog?.profile).toBe('writer');
    expect(hook.current().error).toBeNull();
    expect(hook.current().loading).toBe(false);
    await act(async () => abandonedListener({ state: 'ready' }));
    expect(listModelOptions).toHaveBeenCalledTimes(3);

    // A readiness error would otherwise make this retained listener eligible to recover.
    listModelOptions.mockRejectedValueOnce(new Error('Oria Engine is not ready (starting)'));
    await act(async () => hook.current().loadAvailableProviders());
    hook.unmount();
    const callCount = listModelOptions.mock.calls.length;
    onStatus({ state: 'ready' });
    expect(listModelOptions).toHaveBeenCalledTimes(callCount);
  });

  it('discards a late Profile A refresh after Profile B has committed', async () => {
    const a = deferred<PublicOriaCoreModelCatalog>();
    const b = deferred<PublicOriaCoreModelCatalog>();
    const api = oriaCoreApi({
      listModelOptions: vi.fn(({ profile }: { profile: string | null }) =>
        profile === 'a' ? a.promise : b.promise
      ),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'a', sessionId: 'session-a' });

    await hook.rerender({ profile: 'b', sessionId: 'session-b' });
    await act(async () => b.resolve(catalog('b')));
    expect(hook.current().catalog?.profile).toBe('b');

    await act(async () => a.resolve(catalog('a')));
    expect(hook.current().catalog?.profile).toBe('b');
    expect(hook.current().error).toBeNull();
  });

  it('derives loading only from requests owned by the exact current authority key', async () => {
    const a = deferred<PublicOriaCoreModelCatalog>();
    const b = deferred<PublicOriaCoreModelCatalog>();
    const api = oriaCoreApi({
      listModelOptions: vi.fn(({ profile }: { profile: string | null }) =>
        profile === 'a' ? a.promise : b.promise
      ),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'a', sessionId: 'session-a' });
    expect(hook.current().loading).toBe(true);

    await hook.rerender({ profile: 'b', sessionId: 'session-b' });
    expect(hook.current().loading).toBe(true);
    await act(async () => b.resolve(catalog('b')));

    expect(hook.current().catalog?.profile).toBe('b');
    expect(hook.current().loading).toBe(false);

    await act(async () => a.resolve(catalog('a')));
    expect(hook.current().loading).toBe(false);
  });

  it('lets later session switch intent B win when switch A resolves last', async () => {
    const a = deferred<PublicOriaCoreSetModelResult>();
    const b = deferred<PublicOriaCoreSetModelResult>();
    const api = oriaCoreApi({
      listModelOptions: vi.fn(async () =>
        catalog('qa', 'anthropic', 'initial', [
          providerRow('anthropic', true, [
            model('anthropic', 'initial'),
            model('anthropic', 'a'),
            model('anthropic', 'b'),
          ]),
        ])
      ),
      setAuxiliaryModel: vi.fn(async () => undefined),
      setModel: vi.fn(({ model: modelId }: PublicOriaCoreSetModelInput) =>
        modelId === 'a' ? a.promise : b.promise
      ),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });
    let resultA!: PublicOriaCoreSetModelResult;
    let resultB!: PublicOriaCoreSetModelResult;

    await act(async () => {
      const promiseA = hook
        .current()
        .setModel({ provider: 'anthropic', model: 'a', scope: 'session' })
        .then((result) => {
          resultA = result;
        });
      const promiseB = hook
        .current()
        .setModel({ provider: 'anthropic', model: 'b', scope: 'session' })
        .then((result) => {
          resultB = result;
        });
      b.resolve(setResult('b'));
      await promiseB;
      a.resolve(setResult('a'));
      await promiseA;
    });

    expect(resultA).toEqual(setResult('a'));
    expect(resultB).toEqual(setResult('b'));
    expect(api.setModel).toHaveBeenNthCalledWith(1, {
      profile: 'qa',
      sessionId: 'public-session',
      provider: 'anthropic',
      model: 'a',
      scope: 'session',
    });
    expect(api.setModel).toHaveBeenNthCalledWith(2, {
      profile: 'qa',
      sessionId: 'public-session',
      provider: 'anthropic',
      model: 'b',
      scope: 'session',
    });
    expect(api.listModelOptions).toHaveBeenCalledTimes(2);
    expect(api.listModelOptions).toHaveBeenLastCalledWith({
      profile: 'qa',
      sessionId: 'public-session',
      explicitOnly: true,
    });
    expect(hook.current().mutation).toMatchObject({
      operation: 'setModel',
      pending: false,
      error: null,
      refreshError: null,
    });
  });

  it('writes auxiliary overrides only to the selected Profile and validates the global library identity', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() =>
      hook.current().setAuxiliaryModel({ task: 'vision', provider: 'qa', model: 'qa-model' })
    );
    expect(api.setAuxiliaryModel).toHaveBeenLastCalledWith({
      profile: 'qa',
      task: 'vision',
      provider: 'qa',
      model: 'qa-model',
    });
    await act(() =>
      hook.current().setAuxiliaryModel({ task: 'vision', provider: null, model: null })
    );
    expect(api.setAuxiliaryModel).toHaveBeenLastCalledWith({
      profile: 'qa',
      task: 'vision',
      provider: null,
      model: null,
    });
    await expect(
      hook.current().setAuxiliaryModel({ task: 'unknown', provider: null, model: null })
    ).rejects.toThrow(/Unknown/);
    await expect(
      hook.current().setAuxiliaryModel({ task: 'vision', provider: 'qa', model: null })
    ).rejects.toThrow(/clear both/);
    await expect(
      hook.current().setAuxiliaryModel({ task: 'vision', provider: 'missing', model: 'missing' })
    ).rejects.toThrow(/global model library/);
    expect(api.setAuxiliaryModel).toHaveBeenCalledTimes(2);
  });

  it('keeps a global provider library across Profile switches while routing remains Profile-specific', async () => {
    const library = [providerRow('shared', true)];
    const api = oriaCoreApi({
      listModelOptions: vi.fn(async ({ profile }: { profile: string | null }) =>
        catalog(profile, 'shared', 'shared-model', [...library])
      ),
      upsertCustomModelProvider: vi.fn(async () => {
        const added = { ...providerRow('added', true), current: false };
        library.push(added);
        return added;
      }),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    const custom = {
      name: 'Shared provider',
      baseUrl: 'https://shared.example/v1',
      apiMode: 'chat_completions' as const,
      defaultModel: 'added-model',
      models: ['added-model'],
      discovery: false,
    };
    await act(() => hook.current().upsertCustomModelProvider(custom));
    expect(api.upsertCustomModelProvider).toHaveBeenCalledWith({ ...custom, profile: null });
    await hook.rerender({ profile: 'writer' });
    expect(hook.current().catalog?.providers.map((provider) => provider.slug)).toEqual([
      'shared',
      'added',
    ]);
    await act(() =>
      hook.current().setModel({ provider: 'added', model: 'added-model', scope: 'profile' })
    );
    expect(api.setModel).toHaveBeenCalledWith({
      profile: 'writer',
      provider: 'added',
      model: 'added-model',
      scope: 'profile',
    });
    await act(() =>
      hook.current().setAuxiliaryModel({ task: 'curator', provider: 'added', model: 'added-model' })
    );
    expect(api.setAuxiliaryModel).toHaveBeenCalledWith({
      profile: 'writer',
      task: 'curator',
      provider: 'added',
      model: 'added-model',
    });
  });

  it('ignores a failed old auxiliary save and rejects an abandoned Profile callback', async () => {
    const oldSave = deferred<void>();
    const api = oriaCoreApi({ setAuxiliaryModel: vi.fn(() => oldSave.promise) });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    const abandoned = hook.current().setAuxiliaryModel;
    let pending!: Promise<void>;
    act(() => {
      pending = abandoned({ task: 'vision', provider: 'qa', model: 'qa-model' });
    });
    await hook.rerender({ profile: 'writer' });
    await act(async () => {
      oldSave.reject(new Error('old auxiliary save failed'));
      await expect(pending).rejects.toThrow('old auxiliary save failed');
    });
    expect(hook.current().mutation.error).toBeNull();
    expect(hook.current().mutation.pending).toBe(false);
    await expect(abandoned({ task: 'vision', provider: null, model: null })).rejects.toThrow(
      /Profile changed/
    );
    expect(api.setAuxiliaryModel).toHaveBeenCalledOnce();
  });

  it('sets live capabilities with the exact controller Profile and public session authority', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });

    await act(() =>
      hook.current().setSessionModelCapability({
        sessionId: 'public-session',
        capability: 'fast',
        value: true,
      })
    );
    await act(() =>
      hook.current().setSessionModelCapability({
        sessionId: 'public-session',
        capability: 'reasoning',
        value: 'none',
      })
    );

    expect(api.setSessionModelCapability).toHaveBeenNthCalledWith(1, {
      profile: 'qa',
      sessionId: 'public-session',
      capability: 'fast',
      value: true,
    });
    expect(api.setSessionModelCapability).toHaveBeenNthCalledWith(2, {
      profile: 'qa',
      sessionId: 'public-session',
      capability: 'reasoning',
      value: 'none',
    });
    expect(hook.current().mutation).toMatchObject({
      operation: 'setCapability',
      pending: false,
      error: null,
    });
  });

  it('fails closed for stale or mismatched live capability authority', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });

    await expect(
      hook.current().setSessionModelCapability({
        sessionId: 'forged-session',
        capability: 'fast',
        value: true,
      })
    ).rejects.toThrow(/current session/i);
    await act(async () => hook.current().refresh({ force: true }));
    const staleApi = api.listModelOptions as ReturnType<typeof vi.fn>;
    staleApi.mockRejectedValueOnce(new Error('catalog offline'));
    await act(async () => hook.current().refresh({ force: true }));
    expect(hook.current().stale).toBe(true);
    await expect(
      hook.current().setSessionModelCapability({
        sessionId: 'public-session',
        capability: 'reasoning',
        value: 'none',
      })
    ).rejects.toThrow(/fresh catalog/i);
    expect(api.setSessionModelCapability).not.toHaveBeenCalled();
  });

  it('does not let a failed old capability mutation patch a newer controller authority', async () => {
    const oldCapability = deferred<PublicOriaCoreSessionModelCapabilityResult>();
    const api = oriaCoreApi({ setSessionModelCapability: vi.fn(() => oldCapability.promise) });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });
    let pending!: Promise<PublicOriaCoreSessionModelCapabilityResult>;
    act(() => {
      pending = hook.current().setSessionModelCapability({
        sessionId: 'public-session',
        capability: 'fast',
        value: true,
      });
    });

    await hook.rerender({ profile: 'new-profile', sessionId: 'new-public-session' });
    oldCapability.reject(new Error('old capability failed'));
    await expect(pending).rejects.toThrow('old capability failed');

    expect(hook.current().catalog?.profile).toBe('new-profile');
    expect(hook.current().mutation).toMatchObject({ operation: null, pending: false, error: null });
  });

  it('returns the exact mutation result while reporting a later refresh failure separately', async () => {
    const expected = setResult('claude-opus-4-6', { deferred: true });
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(
          catalog('qa', 'anthropic', 'claude-opus-4-6', [
            providerRow('anthropic', true, [model('anthropic', 'claude-opus-4-6')]),
          ])
        )
        .mockRejectedValueOnce(new Error('inventory offline')),
      setAuxiliaryModel: vi.fn(async () => undefined),
      setModel: vi.fn(async () => expected),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });

    let returned!: PublicOriaCoreSetModelResult;
    await act(async () => {
      returned = await hook.current().setModel({
        provider: 'anthropic',
        model: 'claude-opus-4-6',
        scope: 'session',
      });
    });

    expect(returned).toEqual(expected);
    expect(hook.current().catalog?.current?.model).toBe('claude-opus-4-6');
    expect(hook.current().stale).toBe(true);
    expect(hook.current().mutation).toMatchObject({
      pending: false,
      error: null,
      refreshError: 'inventory offline',
    });
  });

  it('does not attach a superseded refresh failure to the current mutation result', async () => {
    const oldRefresh = deferred<PublicOriaCoreModelCatalog>();
    const currentRefresh = deferred<PublicOriaCoreModelCatalog>();
    const selected = setResult('selected');
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(
          catalog('qa', 'anthropic', 'initial', [
            providerRow('anthropic', true, [
              model('anthropic', 'initial'),
              model('anthropic', 'selected'),
            ]),
          ])
        )
        .mockImplementationOnce(() => oldRefresh.promise)
        .mockImplementationOnce(() => currentRefresh.promise),
      setAuxiliaryModel: vi.fn(async () => undefined),
      setModel: vi.fn(async () => selected),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });
    let mutation!: Promise<PublicOriaCoreSetModelResult>;
    let refresh!: Promise<'committed' | 'stale'>;

    act(() => {
      mutation = hook
        .current()
        .setModel({ provider: 'anthropic', model: 'selected', scope: 'session' });
    });
    await vi.waitFor(() => expect(api.listModelOptions).toHaveBeenCalledTimes(2));
    act(() => {
      refresh = hook.current().refresh();
    });
    await act(async () => currentRefresh.resolve(catalog('qa', 'anthropic', 'current')));
    await refresh;
    await act(async () => oldRefresh.reject(new Error('superseded refresh failed')));

    await expect(mutation).resolves.toEqual(selected);
    expect(hook.current().catalog?.current?.model).toBe('current');
    expect(hook.current().mutation).toMatchObject({
      operation: 'setModel',
      pending: false,
      error: null,
      refreshError: null,
    });
  });

  it('fails closed on a mismatched Profile response and marks a retained snapshot stale', async () => {
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(catalog('qa'))
        .mockResolvedValueOnce(catalog('other')),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await act(() => hook.current().refresh());

    expect(hook.current().catalog?.profile).toBe('qa');
    expect(hook.current().stale).toBe(true);
    expect(hook.current().error).toMatch(/mismatched Profile/i);
  });

  it('forwards a forced refresh with the exact Profile and session key', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });

    let result!: 'committed' | 'stale';
    await act(async () => {
      result = await hook.current().refresh({ force: true });
    });
    expect(result).toBe('committed');
    expect(api.listModelOptions).toHaveBeenLastCalledWith({
      profile: 'qa',
      sessionId: 'public-session',
      refresh: true,
      explicitOnly: true,
    });
  });

  it('blocks disconnect, delete, and Profile copy while the committed snapshot is stale', async () => {
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(catalog('qa'))
        .mockRejectedValueOnce(new Error('refresh failed')),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().refresh());

    await expect(hook.current().disconnectModelProvider({ provider: 'qa' })).rejects.toThrow(
      /fresh catalog/i
    );
    await expect(
      hook.current().deleteCustomModelProvider({
        provider: 'qa',
        revision: 'revision-1',
        confirm: true,
      })
    ).rejects.toThrow(/fresh catalog/i);
    await expect(
      hook.current().copyProfileModels({
        sourceProfile: 'qa',
        targetProfile: 'prod',
        providers: ['qa'],
      })
    ).rejects.toThrow(/fresh catalog/i);
    expect(api.disconnectModelProvider).not.toHaveBeenCalled();
    expect(api.deleteCustomModelProvider).not.toHaveBeenCalled();
    expect(api.copyProfileModels).not.toHaveBeenCalled();
  });

  it('invalidates and cancels an OAuth attempt on Profile change', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));

    await hook.rerender({ profile: 'prod' });

    expect(hook.current().mutation.authAttempt).toBeNull();
    expect(api.cancelModelProviderAuth).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
      attemptId: 'attempt-1',
    });
  });

  it('publishes the exact secret-free OAuth provider owner for the active attempt lifecycle', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));
    expect(hook.current().mutation.authProvider).toBe('qa');

    await act(() =>
      hook.current().getModelProviderAuthStatus({ provider: 'qa', attemptId: 'attempt-1' })
    );
    expect(hook.current().mutation.authProvider).toBe('qa');

    await act(() =>
      hook.current().cancelModelProviderAuth({ provider: 'qa', attemptId: 'attempt-1' })
    );
    expect(hook.current().mutation.authProvider).toBeNull();
  });

  it('retains the exact OAuth owner when cancel RPC fails so status and cancel can retry', async () => {
    const cancel = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('cancel RPC failed'))
      .mockResolvedValueOnce(undefined);
    const api = oriaCoreApi({
      cancelModelProviderAuth: cancel,
      getModelProviderAuthStatus: vi.fn(async () => ({
        attemptId: 'attempt-1',
        status: 'pending' as const,
      })),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));

    await expect(
      act(() => hook.current().cancelModelProviderAuth({ provider: 'qa', attemptId: 'attempt-1' }))
    ).rejects.toThrow('cancel RPC failed');

    expect(hook.current().mutation).toMatchObject({
      operation: 'cancelAuth',
      pending: false,
      error: 'cancel RPC failed',
      authProvider: 'qa',
      authAttempt: { attemptId: 'attempt-1' },
      authStatus: { attemptId: 'attempt-1', status: 'pending' },
    });
    expect(
      hook.current().isModelProviderAuthAttemptCurrent({
        provider: 'qa',
        attemptId: 'attempt-1',
      })
    ).toBe(true);

    await act(() =>
      hook.current().getModelProviderAuthStatus({ provider: 'qa', attemptId: 'attempt-1' })
    );
    await act(() =>
      hook.current().cancelModelProviderAuth({ provider: 'qa', attemptId: 'attempt-1' })
    );

    expect(api.getModelProviderAuthStatus).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
      attemptId: 'attempt-1',
    });
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(hook.current().mutation).toMatchObject({
      operation: 'cancelAuth',
      pending: false,
      error: null,
      authProvider: null,
      authAttempt: null,
      authStatus: { attemptId: 'attempt-1', status: 'cancelled' },
    });
  });

  it('publishes the exact OAuth start owner before the RPC resolves', async () => {
    const start = deferred<PublicOriaCoreModelAuthAttempt>();
    const api = oriaCoreApi({ startModelProviderAuth: vi.fn(() => start.promise) });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    let pending!: Promise<PublicOriaCoreModelAuthAttempt>;

    act(() => {
      pending = hook.current().startModelProviderAuth({ provider: 'qa' });
    });

    expect(hook.current().mutation).toMatchObject({
      operation: 'startAuth',
      pending: true,
      authProvider: 'qa',
      authAttempt: null,
      authStatus: null,
    });

    await act(async () =>
      start.resolve({
        attemptId: 'attempt-pending',
        kind: 'browser',
        authorizationUrl: 'https://auth.example/pending',
        userCode: null,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
    );
    await pending;
    expect(hook.current().mutation.authAttempt?.attemptId).toBe('attempt-pending');
  });

  it('invalidates an OAuth attempt on explicit cancel and ignores its late status', async () => {
    const status = deferred<PublicOriaCoreModelAuthStatus>();
    const api = oriaCoreApi({ getModelProviderAuthStatus: vi.fn(() => status.promise) });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));
    let pending!: Promise<PublicOriaCoreModelAuthStatus>;
    act(() => {
      pending = hook.current().getModelProviderAuthStatus({
        provider: 'qa',
        attemptId: 'attempt-1',
      });
    });

    await act(() =>
      hook.current().cancelModelProviderAuth({ provider: 'qa', attemptId: 'attempt-1' })
    );
    await act(async () => status.resolve({ attemptId: 'attempt-1', status: 'connected' }));
    await pending;

    expect(hook.current().mutation.authAttempt).toBeNull();
    expect(hook.current().mutation.authStatus).toEqual({
      attemptId: 'attempt-1',
      status: 'cancelled',
    });
  });

  it('rejects an OAuth status returned for a different attempt identity', async () => {
    const api = oriaCoreApi({
      getModelProviderAuthStatus: vi.fn(async () => ({
        attemptId: 'different-attempt',
        status: 'connected' as const,
      })),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));

    await act(async () => {
      await expect(
        hook.current().getModelProviderAuthStatus({
          provider: 'qa',
          attemptId: 'attempt-1',
        })
      ).rejects.toThrow(/attempt identity/i);
    });
    expect(hook.current().mutation.authAttempt?.attemptId).toBe('attempt-1');
  });

  it('does not let a connected OAuth refresh patch a newer mutation slot', async () => {
    const status = deferred<PublicOriaCoreModelAuthStatus>();
    const connectedRefresh = deferred<PublicOriaCoreModelCatalog>();
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(catalog('qa'))
        .mockImplementationOnce(() => connectedRefresh.promise),
      getModelProviderAuthStatus: vi.fn(() => status.promise),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));
    let authStatus!: Promise<PublicOriaCoreModelAuthStatus>;

    act(() => {
      authStatus = hook.current().getModelProviderAuthStatus({
        provider: 'qa',
        attemptId: 'attempt-1',
      });
    });
    await act(async () => status.resolve({ attemptId: 'attempt-1', status: 'connected' }));
    await vi.waitFor(() => expect(api.listModelOptions).toHaveBeenCalledTimes(2));
    await act(() =>
      hook.current().testCustomModelProvider({
        provider: 'qa',
        name: 'QA provider',
        baseUrl: 'https://models.example/v1',
        apiMode: 'chat_completions',
        defaultModel: 'qa-model',
        models: ['qa-model'],
        discovery: false,
      })
    );
    await act(async () => connectedRefresh.reject(new Error('connected refresh failed')));

    await expect(authStatus).resolves.toEqual({ attemptId: 'attempt-1', status: 'connected' });
    expect(hook.current().mutation).toMatchObject({
      operation: 'testCustomProvider',
      pending: false,
      error: null,
      refreshError: null,
      authStatus: { attemptId: 'attempt-1', status: 'connected' },
    });
    expect(hook.current().error).toBeNull();
    expect(hook.current().stale).toBe(false);
  });

  it.each(['connected', 'failed', 'cancelled', 'expired'] as const)(
    'keeps the exact attempt publicly and internally active after a superseded %s status',
    async (terminalStatus) => {
      const status = deferred<PublicOriaCoreModelAuthStatus>();
      const api = oriaCoreApi({
        listModelOptions: vi
          .fn()
          .mockResolvedValueOnce(catalog('qa'))
          .mockRejectedValueOnce(new Error('superseded auth refresh failed')),
        getModelProviderAuthStatus: vi.fn(() => status.promise),
      });
      vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
      const hook = await renderCatalog({ profile: 'qa' });
      await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));
      let authStatus!: Promise<PublicOriaCoreModelAuthStatus>;
      act(() => {
        authStatus = hook.current().getModelProviderAuthStatus({
          provider: 'qa',
          attemptId: 'attempt-1',
        });
      });

      await act(() =>
        hook.current().testCustomModelProvider({
          provider: 'qa',
          name: 'QA provider',
          baseUrl: 'https://models.example/v1',
          apiMode: 'chat_completions',
          defaultModel: 'qa-model',
          models: ['qa-model'],
          discovery: false,
        })
      );
      const currentMutation = hook.current().mutation;
      let returnedStatus!: PublicOriaCoreModelAuthStatus;
      await act(async () => {
        status.resolve({ attemptId: 'attempt-1', status: terminalStatus });
        returnedStatus = await authStatus;
      });

      expect(returnedStatus).toEqual({ attemptId: 'attempt-1', status: terminalStatus });
      expect(hook.current().mutation).toEqual(currentMutation);
      expect(api.listModelOptions).toHaveBeenCalledTimes(1);
      await act(() =>
        hook.current().cancelModelProviderAuth({
          provider: 'qa',
          attemptId: 'attempt-1',
        })
      );
      expect(api.cancelModelProviderAuth).toHaveBeenCalledWith({
        profile: null,
        provider: 'qa',
        attemptId: 'attempt-1',
      });
    }
  );

  it('expires and cancels an OAuth attempt using its exact Profile/provider key', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T04:00:00.000Z'));
    const api = oriaCoreApi({
      startModelProviderAuth: vi.fn(async () => ({
        attemptId: 'attempt-expiring',
        kind: 'browser' as const,
        authorizationUrl: 'https://auth.example/authorize',
        userCode: null,
        expiresAt: '2026-08-16T04:00:01.000Z',
      })),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));

    await act(async () => vi.advanceTimersByTimeAsync(1_001));

    expect(hook.current().mutation.authAttempt).toBeNull();
    expect(hook.current().mutation.authStatus).toEqual({
      attemptId: 'attempt-expiring',
      status: 'expired',
    });
    expect(api.cancelModelProviderAuth).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
      attemptId: 'attempt-expiring',
    });
  });

  it('does not let OAuth expiry overwrite a concurrent non-OAuth mutation slot', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T04:00:00.000Z'));
    const test = deferred<PublicOriaCoreConnectionTestResult>();
    const api = oriaCoreApi({
      startModelProviderAuth: vi.fn(async () => ({
        attemptId: 'attempt-expiring',
        kind: 'browser' as const,
        authorizationUrl: 'https://auth.example/authorize',
        userCode: null,
        expiresAt: '2026-08-16T04:00:01.000Z',
      })),
      testCustomModelProvider: vi.fn(() => test.promise),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));
    let pending!: Promise<PublicOriaCoreConnectionTestResult>;

    act(() => {
      pending = hook.current().testCustomModelProvider({
        provider: 'qa',
        name: 'QA provider',
        baseUrl: 'https://models.example/v1',
        apiMode: 'chat_completions',
        defaultModel: 'qa-model',
        models: ['qa-model'],
        discovery: false,
      });
    });
    await act(async () => vi.advanceTimersByTimeAsync(1_001));

    expect(hook.current().mutation).toMatchObject({
      operation: 'testCustomProvider',
      pending: true,
      error: null,
      refreshError: null,
      authAttempt: null,
      authStatus: { attemptId: 'attempt-expiring', status: 'expired' },
    });

    await act(async () => test.resolve({ ok: true, reachable: true, models: ['qa-model'] }));
    await pending;
  });

  it('invalidates the exact pending OAuth status mutation when its attempt expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T04:00:00.000Z'));
    const status = deferred<PublicOriaCoreModelAuthStatus>();
    const api = oriaCoreApi({
      startModelProviderAuth: vi.fn(async () => ({
        attemptId: 'attempt-expiring',
        kind: 'browser' as const,
        authorizationUrl: 'https://auth.example/authorize',
        userCode: null,
        expiresAt: '2026-08-16T04:00:01.000Z',
      })),
      getModelProviderAuthStatus: vi.fn(() => status.promise),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));
    let pending!: Promise<PublicOriaCoreModelAuthStatus>;
    act(() => {
      pending = hook.current().getModelProviderAuthStatus({
        provider: 'qa',
        attemptId: 'attempt-expiring',
      });
    });

    await act(async () => vi.advanceTimersByTimeAsync(1_001));
    expect(hook.current().mutation).toMatchObject({
      operation: 'getAuthStatus',
      pending: false,
      error: null,
      authAttempt: null,
      authStatus: { attemptId: 'attempt-expiring', status: 'expired' },
    });

    const rejected = expect(pending).rejects.toThrow('late status failed');
    await act(async () => status.reject(new Error('late status failed')));
    await rejected;
    expect(hook.current().mutation).toMatchObject({
      operation: 'getAuthStatus',
      pending: false,
      error: null,
      authStatus: { attemptId: 'attempt-expiring', status: 'expired' },
    });
  });

  it('cancels the active OAuth attempt on unmount without publishing late state', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().startModelProviderAuth({ provider: 'qa' }));

    hook.unmount();

    expect(api.cancelModelProviderAuth).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
      attemptId: 'attempt-1',
    });
  });

  it.each(['success', 'failure'] as const)(
    'clears an API key submission after %s',
    async (outcome) => {
      const clear = vi.fn();
      const api = oriaCoreApi({
        saveModelProviderKey:
          outcome === 'success'
            ? vi.fn(async () => undefined)
            : vi.fn(async () => {
                throw new Error('invalid key');
              }),
      });
      vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
      const hook = await renderCatalog({ profile: 'qa' });

      await act(async () => {
        const submission = hook.current().saveModelProviderKey({
          provider: 'qa',
          apiKey: 'secret-provider-key',
          clear,
        });
        if (outcome === 'success') await submission;
        else await expect(submission).rejects.toThrow('invalid key');
      });

      expect(clear).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(hook.current())).not.toContain('secret-provider-key');
    }
  );

  it('clears an API key rejected by unknown-provider preflight', async () => {
    const clear = vi.fn();
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await act(async () => {
      await expect(
        hook.current().saveModelProviderKey({
          provider: 'unknown-provider',
          apiKey: 'secret-provider-key',
          clear,
        })
      ).rejects.toThrow(/exact Oria Core catalog/i);
    });

    expect(clear).toHaveBeenCalledTimes(1);
    expect(api.saveModelProviderKey).not.toHaveBeenCalled();
  });

  it('clears an API key rejected because the committed catalog became stale', async () => {
    const clear = vi.fn();
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(catalog('qa'))
        .mockRejectedValueOnce(new Error('refresh unavailable')),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().refresh());

    await act(async () => {
      await expect(
        hook.current().saveModelProviderKey({
          provider: 'qa',
          apiKey: 'secret-provider-key',
          clear,
        })
      ).rejects.toThrow(/fresh catalog/i);
    });

    expect(clear).toHaveBeenCalledTimes(1);
    expect(api.saveModelProviderKey).not.toHaveBeenCalled();
  });

  it('clears an API key rejected while the catalog is unavailable', async () => {
    const clear = vi.fn();
    const api = oriaCoreApi({
      listModelOptions: vi.fn(async () => {
        throw new Error('catalog unavailable');
      }),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await act(async () => {
      await expect(
        hook.current().saveModelProviderKey({
          provider: 'qa',
          apiKey: 'secret-provider-key',
          clear,
        })
      ).rejects.toThrow(/fresh catalog/i);
    });

    expect(clear).toHaveBeenCalledTimes(1);
    expect(api.saveModelProviderKey).not.toHaveBeenCalled();
  });

  it('clears a pending API key submission after cancel and ignores its late completion', async () => {
    const save = deferred<void>();
    const clear = vi.fn();
    const api = oriaCoreApi({ saveModelProviderKey: vi.fn(() => save.promise) });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    let pending!: Promise<void>;
    act(() => {
      pending = hook.current().saveModelProviderKey({
        provider: 'qa',
        apiKey: 'secret-provider-key',
        clear,
      });
    });

    act(() => hook.current().cancelMutation());
    expect(clear).toHaveBeenCalledTimes(1);
    await act(async () => save.resolve());
    await pending;
    expect(hook.current().mutation.operation).toBeNull();
  });

  it('clears a pending API key submission on unmount', async () => {
    const save = deferred<void>();
    const clear = vi.fn();
    const api = oriaCoreApi({ saveModelProviderKey: vi.fn(() => save.promise) });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    let pending!: Promise<void>;
    act(() => {
      pending = hook.current().saveModelProviderKey({
        provider: 'qa',
        apiKey: 'secret-provider-key',
        clear,
      });
    });

    hook.unmount();
    expect(clear).toHaveBeenCalledTimes(1);
    save.resolve();
    await pending;

    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('commits a blank Profile and refreshes after the first custom provider is saved', async () => {
    const blank = { ...catalog('qa'), current: null, providers: [] };
    const firstProvider = { ...providerRow('loopback', true), current: false };
    const api = oriaCoreApi({
      listModelOptions: vi
        .fn()
        .mockResolvedValueOnce(blank)
        .mockResolvedValueOnce({ ...blank, providers: [firstProvider] }),
      upsertCustomModelProvider: vi.fn(async () => firstProvider),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    expect(hook.current().catalog).toEqual(blank);
    expect(hook.current().stale).toBe(false);
    const input = {
      name: 'Loopback',
      baseUrl: 'http://127.0.0.1:18740/v1',
      apiMode: 'chat_completions' as const,
      defaultModel: 'loopback-model',
      models: ['loopback-model'],
      discovery: false,
    };
    await act(() => hook.current().upsertCustomModelProvider(input));

    expect(api.upsertCustomModelProvider).toHaveBeenCalledWith({ ...input, profile: null });
    expect(hook.current().catalog).toEqual({ ...blank, providers: [firstProvider] });
    expect(hook.current().stale).toBe(false);
  });

  it('keeps includeUnconfigured results separate from the daily configured catalog', async () => {
    const configured = catalog('qa');
    const expanded = catalog(null, 'qa', 'qa-model', [
      providerRow('qa', true),
      { ...providerRow('openrouter', false), current: false },
    ]);
    const api = oriaCoreApi({
      listModelOptions: vi.fn(async (input: { includeUnconfigured?: boolean }) =>
        input.includeUnconfigured ? expanded : configured
      ),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await act(() => hook.current().loadAvailableProviders());

    expect(hook.current().catalog).toEqual(configured);
    expect(hook.current().catalog?.providers.map(({ slug }) => slug)).toEqual(['qa']);
    expect(hook.current().availableProviders?.map(({ slug }) => slug)).toEqual(['openrouter']);
    expect(api.listModelOptions).toHaveBeenLastCalledWith({
      profile: null,
      includeUnconfigured: true,
    });
  });

  it.each(['api-key', 'oauth', 'custom'] as const)(
    'removes a newly configured provider from available inventory after %s refresh',
    async (mutationKind) => {
      const configured = catalog('qa');
      const expanded = catalog(null, 'qa', 'qa-model', [
        providerRow('qa', true),
        { ...providerRow('openrouter', false), current: false, authKind: 'oauth' },
      ]);
      const refreshed = catalog('qa', 'openrouter', 'openrouter-model', [
        { ...providerRow('qa', true), current: false },
        { ...providerRow('openrouter', true), current: true, authKind: 'oauth' },
      ]);
      let dailyCalls = 0;
      const api = oriaCoreApi({
        listModelOptions: vi.fn(async (input: { includeUnconfigured?: boolean }) => {
          if (input.includeUnconfigured) return expanded;
          dailyCalls += 1;
          return dailyCalls === 1 ? configured : refreshed;
        }),
        startModelProviderAuth: vi.fn(async () => ({
          attemptId: 'inventory-attempt',
          kind: 'browser' as const,
          authorizationUrl: 'https://auth.example/inventory',
          userCode: null,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        })),
      });
      vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
      const hook = await renderCatalog({ profile: 'qa' });
      await act(() => hook.current().loadAvailableProviders());

      expect(hook.current().catalog?.providers.map(({ slug }) => slug)).toEqual(['qa']);
      expect(hook.current().availableProviders?.map(({ slug }) => slug)).toEqual(['openrouter']);

      if (mutationKind === 'api-key') {
        await act(() =>
          hook.current().saveModelProviderKey({
            provider: 'openrouter',
            apiKey: 'inventory-secret',
            clear: vi.fn(),
          })
        );
      } else if (mutationKind === 'oauth') {
        let attempt!: PublicOriaCoreModelAuthAttempt;
        await act(async () => {
          attempt = await hook.current().startModelProviderAuth({ provider: 'openrouter' });
        });
        await act(() =>
          hook.current().completeModelProviderAuth({
            provider: 'openrouter',
            attemptId: attempt.attemptId,
            authorizationCode: 'inventory-code',
          })
        );
      } else {
        await act(() =>
          hook.current().upsertCustomModelProvider({
            provider: 'openrouter',
            name: 'OpenRouter',
            baseUrl: 'https://openrouter.example/v1',
            apiMode: 'chat_completions',
            defaultModel: 'openrouter-model',
            models: ['openrouter-model'],
            discovery: false,
          })
        );
      }

      const configuredSlugs = hook.current().catalog?.providers.map(({ slug }) => slug) ?? [];
      const availableSlugs = hook.current().availableProviders?.map(({ slug }) => slug) ?? [];
      expect(configuredSlugs).toEqual(['qa', 'openrouter']);
      expect(availableSlugs).toEqual([]);
      expect(availableSlugs.filter((slug) => configuredSlugs.includes(slug))).toEqual([]);
    }
  );

  it('allows one-way authentication for an exact unconfigured provider from available inventory', async () => {
    const configured = catalog('qa');
    const expanded = catalog(null, 'qa', 'qa-model', [
      providerRow('qa', true),
      { ...providerRow('openrouter', false), current: false },
    ]);
    const api = oriaCoreApi({
      listModelOptions: vi.fn(async (input: { includeUnconfigured?: boolean }) =>
        input.includeUnconfigured ? expanded : configured
      ),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    await act(() => hook.current().loadAvailableProviders());
    const clear = vi.fn();

    await act(() =>
      hook.current().saveModelProviderKey({
        provider: 'openrouter',
        apiKey: 'one-way-secret',
        clear,
      })
    );
    await act(() => hook.current().startModelProviderAuth({ provider: 'openrouter' }));

    expect(api.saveModelProviderKey).toHaveBeenCalledWith({
      profile: null,
      provider: 'openrouter',
      apiKey: 'one-way-secret',
    });
    expect(api.startModelProviderAuth).toHaveBeenCalledWith({
      profile: null,
      provider: 'openrouter',
    });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(hook.current().catalog?.providers.map(({ slug }) => slug)).toEqual(['qa']);
  });

  it('rejects private compatible-provider outbound choices before IPC', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await expect(
      hook.current().setModel({
        provider: 'openai-compatible-1784802071250',
        model: 'mimo-v2.5',
        scope: 'profile',
      })
    ).rejects.toThrow(/canonical Oria Core model/i);
    expect(api.setModel).not.toHaveBeenCalled();
  });

  it('rejects a missing catalog identity stand-in before IPC while keeping real models submittable', async () => {
    const api = oriaCoreApi({
      listModelOptions: vi.fn(async () =>
        catalog('qa', 'qa', 'ghost-model', [providerRow('qa', true, [model('qa', 'qa-model')])])
      ),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });

    // The hook projects the missing current identity into a stand-in entry;
    // that stand-in must not reach IPC.
    await expect(
      hook.current().setModel({ provider: 'qa', model: 'ghost-model', scope: 'session' })
    ).rejects.toThrow(/canonical Oria Core model/i);
    expect(api.setModel).not.toHaveBeenCalled();

    await act(async () => {
      await hook.current().setModel({ provider: 'qa', model: 'qa-model', scope: 'session' });
    });
    expect(api.setModel).toHaveBeenCalledOnce();
  });

  it('tests only a configured canonical provider bound to the fresh Profile without refreshing', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await expect(hook.current().testModelProvider({ provider: 'missing' })).rejects.toThrow(
      /configured provider.*fresh/i
    );
    await expect(
      hook.current().testModelProvider({ provider: 'openai-compatible-1784802071250' })
    ).rejects.toThrow(/canonical Oria Core provider/i);
    let result!: Awaited<ReturnType<ReturnType<typeof hook.current>['testModelProvider']>>;
    await act(async () => {
      result = await hook.current().testModelProvider({ provider: 'qa' });
    });

    expect(result).toMatchObject({ provider: 'qa', ok: true, reachable: true });
    expect(api.testModelProvider).toHaveBeenCalledOnce();
    expect(api.testModelProvider).toHaveBeenCalledWith({ profile: null, provider: 'qa' });
    expect(api.listModelOptions).toHaveBeenCalledTimes(1);
    expect(hook.current().mutation).toMatchObject({
      operation: 'testProvider',
      pending: false,
      error: null,
      refreshError: null,
    });
  });

  it('routes every typed custom, destructive, copy, repair, and OAuth completion port exactly', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-session' });
    const custom = {
      provider: 'qa',
      name: 'QA provider',
      baseUrl: 'https://models.example/v1',
      apiMode: 'chat_completions' as const,
      defaultModel: 'qa-model',
      models: ['qa-model'],
      discovery: false,
    };
    const copy = {
      sourceProfile: 'prod',
      targetProfile: 'qa',
      providers: ['qa'],
    };

    await act(() => hook.current().testCustomModelProvider(custom));
    await act(() => hook.current().upsertCustomModelProvider(custom));
    await act(() => hook.current().disconnectModelProvider({ provider: 'qa' }));
    await act(() => hook.current().preflightDeleteCustomModelProvider({ provider: 'qa' }));
    await act(() =>
      hook.current().deleteCustomModelProvider({
        provider: 'qa',
        revision: 'revision-1',
        confirm: true,
      })
    );
    await act(() => hook.current().preflightCopyProfileModels(copy));
    await act(() => hook.current().copyProfileModels(copy));
    await act(() =>
      hook.current().repairSessionModelIdentity({
        provider: 'qa',
        sessionId: 'public-session',
      })
    );
    let attempt!: PublicOriaCoreModelAuthAttempt;
    await act(async () => {
      attempt = await hook.current().startModelProviderAuth({ provider: 'qa' });
    });
    await act(() =>
      hook.current().completeModelProviderAuth({
        provider: 'qa',
        attemptId: attempt.attemptId,
        authorizationCode: 'one-way-code',
      })
    );

    expect(api.testCustomModelProvider).toHaveBeenCalledWith({ ...custom, profile: null });
    expect(api.upsertCustomModelProvider).toHaveBeenCalledWith({ ...custom, profile: null });
    expect(api.disconnectModelProvider).toHaveBeenCalledWith({ profile: null, provider: 'qa' });
    expect(api.preflightDeleteCustomModelProvider).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
    });
    expect(api.deleteCustomModelProvider).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
      revision: 'revision-1',
      confirm: true,
    });
    expect(api.preflightCopyProfileModels).toHaveBeenCalledWith(copy);
    expect(api.copyProfileModels).toHaveBeenCalledWith(copy);
    expect(api.repairSessionModelIdentity).toHaveBeenCalledWith({
      profile: 'qa',
      provider: 'qa',
      sessionId: 'public-session',
    });
    expect(api.completeModelProviderAuth).toHaveBeenCalledWith({
      profile: null,
      provider: 'qa',
      attemptId: 'attempt-1',
      authorizationCode: 'one-way-code',
    });
    expect(JSON.stringify(hook.current())).not.toContain('one-way-code');
  });

  it('rejects Profile copy when its exact target is not the controller Profile', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await expect(
      hook.current().copyProfileModels({
        sourceProfile: 'qa',
        targetProfile: 'prod',
        providers: ['qa'],
      })
    ).rejects.toThrow(/target Profile/i);
    expect(api.copyProfileModels).not.toHaveBeenCalled();
  });

  it('delegates source-only copy provider authority to the Hermes runtime', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });
    const copy = {
      sourceProfile: 'prod',
      targetProfile: 'qa',
      providers: ['source-only'],
    };

    await act(() => hook.current().preflightCopyProfileModels(copy));
    await act(() => hook.current().copyProfileModels(copy));

    expect(api.preflightCopyProfileModels).toHaveBeenCalledWith(copy);
    expect(api.copyProfileModels).toHaveBeenCalledWith(copy);
  });

  it('loads the exact source Profile provider authority without replacing the target catalog', async () => {
    const sourceProviders = [
      providerRow('source-first', true),
      { ...providerRow('source-second', true), current: false },
    ];
    const listModelOptions = vi.fn(async ({ profile }: { profile: string | null }) =>
      profile === 'prod'
        ? catalog('prod', 'source-first', 'source-first-model', sourceProviders)
        : catalog('qa')
    );
    const api = oriaCoreApi({ listModelOptions });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa', sessionId: 'public-target-session' });

    let loaded!: PublicOriaCoreModelProvider[];
    await act(async () => {
      loaded = await hook.current().loadProfileProviders('prod');
    });

    expect(loaded.map(({ slug }) => slug)).toEqual(['source-first', 'source-second']);
    expect(listModelOptions).toHaveBeenCalledWith({ profile: 'prod', explicitOnly: true });
    expect(hook.current().catalog?.profile).toBe('qa');
  });

  it('rejects session mutations that do not match the controller session key', async () => {
    const api = oriaCoreApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const hook = await renderCatalog({ profile: 'qa' });

    await expect(
      hook.current().setModel({
        provider: 'qa',
        model: 'qa-model',
        scope: 'session',
        sessionId: 'forged-session',
      })
    ).rejects.toThrow(/current session/i);
    await expect(
      hook.current().repairSessionModelIdentity({
        provider: 'qa',
        sessionId: 'forged-session',
      })
    ).rejects.toThrow(/current session/i);
    expect(api.setModel).not.toHaveBeenCalled();
    expect(api.repairSessionModelIdentity).not.toHaveBeenCalled();
  });
});
