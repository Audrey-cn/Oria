import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { OriaCoreFallbackModelsControl } from '../../src/features/model-management/ui/OriaCoreModelManagementSection';

import {
  applyOriaCoreFallbackModelSelection,
  createOriaCoreFallbackModelService,
  parseOriaCoreFallbackModelsPayload,
  parseOriaCoreGetFallbackModelsInput,
  parseOriaCoreSetFallbackModelsInput,
} from '../../electron/modules/oria-engine/fallback-model-config';
import { createOriaCoreHubRestRequest } from '../../electron/modules/oria-engine/service-rest';
import type { OriaCoreHubRestRequest } from '../../electron/modules/oria-engine/service-rest';
import type { OriaCoreRestRequestOptions } from '../../electron/modules/oria-engine/rest-client';

const models = [
  { provider: 'custom:shared', model: 'shared-model' },
  { provider: 'openrouter', model: 'vendor/backup-model' },
];
const selection = { profile: 'work', models };
const record = {
  model: { provider: 'main', default: 'main-model' },
  providers: { shared: { api_key: 'unrelated-secret', base_url: 'https://shared.example' } },
  auxiliary: { compression: { provider: 'other', model: 'compression-model' } },
  fallback_providers: [
    {
      provider: 'old',
      model: 'old-model',
      api_key: 'old-secret',
      base_url: 'https://old.example',
      api_mode: 'anthropic_messages',
      key_env: 'OLD_KEY',
      api_key_env: 'OLD_ALIAS',
    },
  ],
  fallback_model: { provider: 'legacy', model: 'legacy-model', api_key: 'legacy-secret' },
};

const backend = {
  resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'fixture' }),
  stop: async () => undefined,
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('Oria Core fallback model config authority', () => {
  it('accepts zero through three ordered routes with the same identity limits as auxiliary models', () => {
    expect(parseOriaCoreGetFallbackModelsInput({ profile: null })).toEqual({ profile: null });
    expect(parseOriaCoreSetFallbackModelsInput({ profile: null, models: [] })).toEqual({
      profile: null,
      models: [],
    });
    expect(parseOriaCoreSetFallbackModelsInput(selection)).toEqual(selection);
    const maximum = {
      profile: 'a'.repeat(64),
      models: [...models, { provider: 'p'.repeat(256), model: 'm'.repeat(512) }],
    };
    expect(parseOriaCoreSetFallbackModelsInput(maximum)).toEqual(maximum);
  });

  it.each([
    null,
    {},
    { profile: undefined, models },
    { profile: '../work', models },
    { profile: '/tmp/work', models },
    { profile: 'work\\escape', models },
    { profile: 'Work', models },
    { profile: 'a'.repeat(65), models },
    { ...selection, models: null },
    { ...selection, models: [...models, ...models] },
    { ...selection, models: [{ provider: '', model: 'ok' }] },
    { ...selection, models: [{ provider: ' auto', model: 'ok' }] },
    { ...selection, models: [{ provider: 'AUTO', model: 'ok' }] },
    { ...selection, models: [{ provider: 'p'.repeat(257), model: 'ok' }] },
    { ...selection, models: [{ provider: 'ok\u0000provider', model: 'ok' }] },
    { ...selection, models: [{ provider: 'ok', model: '' }] },
    { ...selection, models: [{ provider: 'ok', model: ' model' }] },
    { ...selection, models: [{ provider: 'ok', model: 'model ' }] },
    { ...selection, models: [{ provider: 'ok', model: 'bad\nmodel' }] },
    { ...selection, models: [{ provider: 'ok', model: 'm'.repeat(513) }] },
    { ...selection, models: [{ provider: null, model: 'ok' }] },
    { ...selection, models: [{ provider: 'ok', model: null }] },
    { ...selection, models: [{ provider: 'ok', model: 'ok', api_key: 'not-allowed' }] },
    { ...selection, apiKey: 'not-allowed' },
  ])('rejects invalid mutation before any backend I/O: %j', async (input) => {
    const hubRest = vi.fn();
    const service = createOriaCoreFallbackModelService({ hubRest });
    await expect(service.setFallbackModels(input as typeof selection)).rejects.toThrow(
      /Invalid Oria Core fallback model input/
    );
    expect(hubRest).not.toHaveBeenCalled();
  });

  it.each([null, {}, { profile: '../work' }, { profile: null, secret: 'not-allowed' }])(
    'validates read Profile scope before backend I/O: %j',
    async (input) => {
      const hubRest = vi.fn();
      const service = createOriaCoreFallbackModelService({ hubRest });
      await expect(service.getFallbackModels(input as { profile: string | null })).rejects.toThrow(
        /Invalid Oria Core fallback model input/
      );
      expect(hubRest).not.toHaveBeenCalled();
    }
  );

  it('returns fresh provider/model pairs without exposing secret or transport extras', () => {
    const result = parseOriaCoreFallbackModelsPayload(record);
    expect(result).toEqual([
      { provider: 'old', model: 'old-model' },
      { provider: 'legacy', model: 'legacy-model' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/secret|https|OLD_KEY|api_key|base_url|api_mode/);
    result[0].provider = 'changed';
    expect(record.fallback_providers[0].provider).toBe('old');
    expect(parseOriaCoreFallbackModelsPayload({})).toEqual([]);
    expect(
      parseOriaCoreFallbackModelsPayload({ fallback_providers: null, fallback_model: null })
    ).toEqual([]);
  });

  it('reads legacy dict or list routes after the primary chain and skips identical declared routes', () => {
    expect(parseOriaCoreFallbackModelsPayload({ fallback_model: models[0] })).toEqual([models[0]]);
    expect(
      parseOriaCoreFallbackModelsPayload({
        fallback_providers: [models[0]],
        fallback_model: [models[0], models[1]],
      })
    ).toEqual(models);
  });

  it.each(
    [
      null,
      [],
      'fixture-secret',
      { fallback_providers: {} },
      { fallback_providers: 'fixture-secret' },
      { fallback_providers: [null] },
      { fallback_providers: [{ provider: 'auto', model: 'bad' }] },
      { fallback_providers: [{ provider: 'ok', model: 'bad\nmodel' }] },
      { fallback_providers: [{ provider: 'ok', model: 5, api_key: 'fixture-secret' }] },
      { fallback_providers: [...models, ...models] },
      { fallback_model: 'fixture-secret' },
    ].map((current) => ({ current }))
  )('fails closed with a safe error for malformed config: %j', ({ current }) => {
    expect(() => parseOriaCoreFallbackModelsPayload(current)).toThrow(/invalid/i);
    expect(() => parseOriaCoreFallbackModelsPayload(current)).not.toThrow(/fixture-secret/);
  });

  it('replaces only allowlisted fallback routes on a deep clone and disables the legacy chain', () => {
    const before = structuredClone(record);
    const merged = applyOriaCoreFallbackModelSelection(record, selection);
    expect(merged).toEqual({ ...record, fallback_providers: models, fallback_model: [] });
    expect(record).toEqual(before);
    expect(merged.providers).not.toBe(record.providers);
    (merged.providers as typeof record.providers).shared.api_key = 'changed';
    expect(record.providers.shared.api_key).toBe('unrelated-secret');
    const cleared = applyOriaCoreFallbackModelSelection(record, { ...selection, models: [] });
    expect(cleared.fallback_providers).toEqual([]);
    expect(cleared.fallback_model).toEqual([]);
    expect(parseOriaCoreFallbackModelsPayload(cleared)).toEqual([]);
    expect(applyOriaCoreFallbackModelSelection({}, selection)).toEqual({
      fallback_providers: models,
    });
  });

  it.each(
    [null, [], { fallback_providers: 'fixture-secret' }, { fallback_providers: [false] }].map(
      (current) => ({ current })
    )
  )('does not overwrite an invalid existing config: %j', ({ current }) => {
    expect(() => applyOriaCoreFallbackModelSelection(current, selection)).toThrow(/invalid/i);
    expect(() => applyOriaCoreFallbackModelSelection(current, selection)).not.toThrow(
      /fixture-secret/
    );
  });

  it('uses Profile-scoped GET/PUT and preserves unrelated config and other Profiles', async () => {
    const configs = new Map<string | null, Record<string, unknown>>([
      [null, structuredClone(record)],
      ['work', structuredClone(record)],
      ['other', { fallback_providers: [{ provider: 'other', model: 'other-model' }] }],
    ]);
    const originalGlobal = structuredClone(configs.get(null));
    const originalOther = structuredClone(configs.get('other'));
    const requests: Array<{ url: URL; init: RequestInit }> = [];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      requests.push({ url, init });
      expect(url.pathname).toBe('/api/config');
      const profile = url.searchParams.get('profile');
      if (init.method === 'PUT') {
        // Hermes PUT deep-merges top-level arrays into the current on-disk config.
        configs.set(profile, { ...configs.get(profile), ...JSON.parse(String(init.body)).config });
        return json({ ok: true });
      }
      expect(url.searchParams.get('include_defaults')).toBe('false');
      return json(configs.get(profile));
    });
    const service = createOriaCoreFallbackModelService({
      hubRest: createOriaCoreHubRestRequest(backend),
    });
    expect(await service.getFallbackModels({ profile: 'work' })).toEqual([
      { provider: 'old', model: 'old-model' },
      { provider: 'legacy', model: 'legacy-model' },
    ]);
    await expect(service.setFallbackModels(selection)).resolves.toBeUndefined();
    expect(await service.getFallbackModels({ profile: 'work' })).toEqual(models);
    expect(configs.get('work')).toEqual({
      ...record,
      fallback_providers: models,
      fallback_model: [],
    });
    expect(configs.get(null)).toEqual(originalGlobal);
    expect(configs.get('other')).toEqual(originalOther);
    expect(requests.every(({ url }) => url.searchParams.get('profile') === 'work')).toBe(true);
    await service.setFallbackModels({ profile: null, models: [] });
    expect(requests.at(-1)!.url.searchParams.has('profile')).toBe(false);
    expect(configs.get(null)!.fallback_providers).toEqual([]);
    expect(configs.get(null)!.fallback_model).toEqual([]);
  });

  it.each([null, {}, { ok: false }, { ok: 'true', api_key: 'fixture-secret' }])(
    'rejects missing, malformed, or unsuccessful save receipts: %j',
    async (receipt) => {
      const hubRest: OriaCoreHubRestRequest = async <T>(
        _path: string,
        options?: OriaCoreRestRequestOptions
      ) => (options?.method === 'PUT' ? receipt : {}) as T;
      const service = createOriaCoreFallbackModelService({ hubRest });
      await expect(service.setFallbackModels(selection)).rejects.toThrow(/Oria Core.*fallback/i);
      await expect(service.setFallbackModels(selection)).rejects.not.toThrow(/fixture-secret/);
    }
  );

  it('does not issue PUT when the config read is invalid and keeps backend errors safe', async () => {
    const paths: string[] = [];
    const hubRest: OriaCoreHubRestRequest = async <T>(
      path: string,
      options?: OriaCoreRestRequestOptions
    ) => {
      paths.push(`${options?.method ?? 'GET'} ${path}`);
      return { fallback_providers: 'fixture-secret' } as T;
    };
    await expect(
      createOriaCoreFallbackModelService({ hubRest }).setFallbackModels(selection)
    ).rejects.toThrow(/invalid/i);
    expect(paths).toEqual(['GET /api/config?include_defaults=false']);
    const failingRest: OriaCoreHubRestRequest = async () => {
      throw new Error('fixture-secret');
    };
    const failing = createOriaCoreFallbackModelService({ hubRest: failingRest });
    await expect(failing.getFallbackModels({ profile: null })).rejects.toThrow(
      /Oria Core.*fallback/i
    );
    await expect(failing.getFallbackModels({ profile: null })).rejects.not.toThrow(
      /fixture-secret/
    );
    await expect(failing.setFallbackModels(selection)).rejects.not.toThrow(/fixture-secret/);
  });

  it('retains concurrently changed main-model, thinking and auxiliary settings during a fallback save', async () => {
    let current: Record<string, unknown> = structuredClone({
      ...record,
      agent: { reasoning_effort: 'high' },
    });
    const hubRest: OriaCoreHubRestRequest = async <T>(
      _path: string,
      options?: OriaCoreRestRequestOptions
    ) => {
      if (options?.method !== 'PUT') return structuredClone(current) as T;
      // These edits commit after the fallback GET, before its PUT is applied.
      current.model = { provider: 'new-main', default: 'new-model' };
      current.agent = { reasoning_effort: 'low' };
      current.auxiliary = { compression: { provider: 'new-auxiliary', model: 'new-summary' } };
      Object.assign(current, (options.body as { config: Record<string, unknown> }).config);
      return { ok: true } as T;
    };
    const service = createOriaCoreFallbackModelService({ hubRest });
    await service.setFallbackModels(selection);
    expect(current.model).toEqual({ provider: 'new-main', default: 'new-model' });
    expect(current.agent).toEqual({ reasoning_effort: 'low' });
    expect(current.auxiliary).toEqual({
      compression: { provider: 'new-auxiliary', model: 'new-summary' },
    });
    expect(current.fallback_providers).toEqual(models);
    expect(current.fallback_model).toEqual([]);
    expect(current.providers).toEqual(record.providers);
  });

  it.each(['success', 'failure'] as const)(
    'reads the latest chain when a Profile is reopened during a pending save: %s',
    async (outcome) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let saving!: () => void;
      const started = new Promise<void>((resolve) => {
        saving = resolve;
      });
      let current = { fallback_providers: [models[0]] };
      let workReads = 0;
      const hubRest: OriaCoreHubRestRequest = async <T>(
        _path: string,
        options?: OriaCoreRestRequestOptions
      ) => {
        if (options?.method !== 'PUT') {
          if (options?.profile === 'work') workReads += 1;
          return structuredClone(current) as T;
        }
        saving();
        await gate;
        if (outcome === 'failure') throw new Error('not saved');
        current = { fallback_providers: [] };
        return { ok: true } as T;
      };
      const service = createOriaCoreFallbackModelService({ hubRest });
      const write = service.setFallbackModels({ profile: 'work', models: [] });
      const handledWrite = write.catch(() => undefined);
      await started;
      const reopenedRead = service.getFallbackModels({ profile: 'work' });
      await service.getFallbackModels({ profile: 'other' });
      const readsBeforeSaveCompleted = workReads;
      release();
      await handledWrite;
      const reopened = await reopenedRead;
      expect(readsBeforeSaveCompleted).toBe(1);
      expect(reopened).toEqual(outcome === 'success' ? [] : [models[0]]);
    }
  );

  it('serializes writes for the same Profile while allowing other Profiles and recovery after failure', async () => {
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const calls: string[] = [];
    let workWrites = 0;
    const hubRest: OriaCoreHubRestRequest = async <T>(
      _path: string,
      options?: OriaCoreRestRequestOptions
    ) => {
      const profile = options?.profile ?? 'default';
      calls.push(`${profile}:${options?.method ?? 'GET'}`);
      if (options?.method !== 'PUT') return {} as T;
      if (profile === 'work' && ++workWrites === 1) {
        firstStarted();
        await firstBlocked;
        throw new Error('fixture-secret');
      }
      return { ok: true } as T;
    };
    const service = createOriaCoreFallbackModelService({ hubRest });
    const first = service.setFallbackModels(selection);
    const failure = expect(first).rejects.not.toThrow(/fixture-secret/);
    await started;
    const second = service.setFallbackModels({ ...selection, models: [] });
    await service.setFallbackModels({ profile: 'other', models: [] });
    expect(calls).toEqual(['work:GET', 'work:PUT', 'other:GET', 'other:PUT']);
    releaseFirst();
    await failure;
    await second;
    expect(calls).toEqual([
      'work:GET',
      'work:PUT',
      'other:GET',
      'other:PUT',
      'work:GET',
      'work:PUT',
    ]);
  });
});

describe('fallback routing control', () => {
  let renderer: RenderedTree | undefined;
  const getFallbackModels = vi.fn<() => Promise<Array<{ provider: string; model: string }>>>();
  const setFallbackModels = vi.fn(async (_input: unknown): Promise<void> => undefined);
  type Provider = Parameters<typeof OriaCoreFallbackModelsControl>[0]['providers'][number];
  const providers: Provider[] = ['alpha', 'beta', 'hidden'].map((slug) => ({
    slug,
    name: slug,
    source: 'builtin',
    configured: slug !== 'hidden',
    authenticated: true,
    available: true,
    current: false,
    userDefined: false,
    authKind: 'api_key',
    warning: null,
    models: [1, 2].map((number) => ({
      provider: slug,
      model: `${slug}-${number}`,
      name: `${slug} ${number}`,
      featured: false,
      supportsFast: false,
      supportsReasoning: false,
      contextWindow: null,
      inputPrice: null,
      outputPrice: null,
      warning: null,
    })),
  }));

  async function render(profile: string | null = 'writer', language: 'en' | 'zh' = 'en') {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', { oriaCore: { getFallbackModels, setFallbackModels } });
    await act(async () => {
      const view = createElement(OriaCoreFallbackModelsControl, {
        selectedProfile: profile,
        providers,
        language,
        disabled: false,
      });
      if (renderer) renderer.update(view);
      else renderer = create(view);
    });
  }
  function button(attribute: string, value: number | boolean = true) {
    return renderer!.root
      .findAllByType('button')
      .find((entry) => entry.props[attribute] === value)!;
  }
  function select(index: number, field: string) {
    return renderer!.root
      .findAllByType('select')
      .find((entry) => entry.props.id === `oria-core-fallback-${index}-${field}`)!;
  }
  async function click(attribute: string, value: number | boolean = true) {
    await act(async () => button(attribute, value).props.onClick());
  }
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((accept, decline) => {
      resolve = accept;
      reject = decline;
    });
    return { promise, resolve, reject };
  }
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    getFallbackModels.mockReset();
    setFallbackModels.mockReset().mockResolvedValue(undefined);
  });

  it('adds ordered library routes up to three, excluding unconfigured providers', async () => {
    getFallbackModels.mockResolvedValue([]);
    await render();
    expect(renderer!.root.findAllByType('select')).toHaveLength(0);
    await click('data-fallback-add');
    await click('data-fallback-add');
    await click('data-fallback-add');
    expect(setFallbackModels).toHaveBeenLastCalledWith({
      profile: 'writer',
      models: [
        { provider: 'alpha', model: 'alpha-1' },
        { provider: 'alpha', model: 'alpha-2' },
        { provider: 'beta', model: 'beta-1' },
      ],
    });
    expect(button('data-fallback-add').props.disabled).toBe(true);
    expect(renderer!.root.findAllByType('select')).toHaveLength(6);
    expect(
      JSON.stringify(
        select(0, 'provider')
          .findAllByType('option')
          .map((entry) => entry.props.value)
      )
    ).not.toContain('hidden');
  });

  it('selects a provider then its model and persists move and remove order through an empty chain', async () => {
    getFallbackModels.mockResolvedValue([
      { provider: 'alpha', model: 'alpha-1' },
      { provider: 'beta', model: 'beta-1' },
    ]);
    await render();
    await act(async () => select(0, 'provider').props.onChange({ target: { value: 'beta' } }));
    expect(select(0, 'model').props.value).toBe('beta-1');
    await act(async () => select(0, 'model').props.onChange({ target: { value: 'beta-2' } }));
    await click('data-fallback-move-down', 0);
    expect(setFallbackModels).toHaveBeenLastCalledWith({
      profile: 'writer',
      models: [
        { provider: 'beta', model: 'beta-1' },
        { provider: 'beta', model: 'beta-2' },
      ],
    });
    await click('data-fallback-move-up', 1);
    expect(select(0, 'model').props.value).toBe('beta-2');
    expect(button('data-fallback-move-up', 0).props.disabled).toBe(true);
    expect(button('data-fallback-move-down', 1).props.disabled).toBe(true);
    await click('data-fallback-remove', 0);
    await click('data-fallback-remove', 0);
    expect(setFallbackModels).toHaveBeenLastCalledWith({ profile: 'writer', models: [] });
    expect(renderer!.root.findAllByType('select')).toHaveLength(0);
  });

  it('keeps the confirmed chain on save failure and allows retry without exposing diagnostics', async () => {
    getFallbackModels.mockResolvedValue([{ provider: 'alpha', model: 'alpha-1' }]);
    await render(null, 'zh');
    setFallbackModels.mockRejectedValueOnce(new Error('private-token'));
    await click('data-fallback-remove', 0);
    expect(select(0, 'model').props.value).toBe('alpha-1');
    expect(button('data-fallback-remove', 0).props.disabled).toBe(false);
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual([
      '备用模型未保存，请重试。',
    ]);
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('private-token');
    await click('data-fallback-remove', 0);
    expect(setFallbackModels).toHaveBeenLastCalledWith({ profile: null, models: [] });
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it('keeps unavailable configured routes visible and removable', async () => {
    getFallbackModels.mockResolvedValue([{ provider: 'missing', model: 'unknown' }]);
    await render();
    expect(select(0, 'provider').props.value).toBe('missing');
    expect(select(0, 'model').props.value).toBe('unknown');
    expect(select(0, 'model').props.disabled).toBe(true);
    expect(button('data-fallback-remove', 0).props.disabled).toBe(false);
    await click('data-fallback-remove', 0);
    expect(setFallbackModels).toHaveBeenLastCalledWith({ profile: 'writer', models: [] });
  });

  it('offers retry after loading fails and prevents overwriting an unread chain', async () => {
    getFallbackModels.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
    await render();
    expect(button('data-fallback-add').props.disabled).toBe(true);
    expect(setFallbackModels).not.toHaveBeenCalled();
    const retry = renderer!.root
      .findAllByType('button')
      .find((entry) => entry.children.includes('Retry'))!;
    await act(async () => retry.props.onClick());
    expect(button('data-fallback-add').props.disabled).toBe(false);
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it.each(['read', 'save'] as const)(
    'ignores a stale %s completion after switching Profiles',
    async (operation) => {
      const oldRead = deferred<Array<{ provider: string; model: string }>>();
      const oldSave = deferred<void>();
      if (operation === 'read') getFallbackModels.mockReturnValueOnce(oldRead.promise);
      else getFallbackModels.mockResolvedValueOnce([{ provider: 'alpha', model: 'alpha-1' }]);
      await render();
      if (operation === 'save') {
        setFallbackModels.mockReturnValueOnce(oldSave.promise);
        await click('data-fallback-remove', 0);
      }
      getFallbackModels.mockResolvedValueOnce([{ provider: 'beta', model: 'beta-2' }]);
      await render('reviewer');
      await act(async () => {
        if (operation === 'read') oldRead.resolve([{ provider: 'alpha', model: 'alpha-2' }]);
        else oldSave.resolve();
      });
      expect(select(0, 'model').props.value).toBe('beta-2');
      expect(button('data-fallback-remove', 0).props.disabled).toBe(false);
      await click('data-fallback-remove', 0);
      expect(setFallbackModels).toHaveBeenLastCalledWith({ profile: 'reviewer', models: [] });
    }
  );

  it('does not reload or lose a pending save when the language changes', async () => {
    getFallbackModels.mockResolvedValueOnce([{ provider: 'alpha', model: 'alpha-1' }]);
    await render();
    const oldSave = deferred<void>();
    setFallbackModels.mockReturnValueOnce(oldSave.promise);
    await click('data-fallback-remove', 0);
    await render('writer', 'zh');
    expect(getFallbackModels).toHaveBeenCalledTimes(1);
    await act(async () => oldSave.resolve());
    expect(renderer!.root.findAllByType('select')).toHaveLength(0);
    expect(button('data-fallback-add').props.disabled).toBe(false);
  });
});
