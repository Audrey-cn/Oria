import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  applyOriaCoreAuxiliaryModelSelection,
  ORIA_CORE_AUXILIARY_MODEL_TASKS,
  parseOriaCoreSetAuxiliaryModelInput,
} from '../../electron/modules/oria-engine/auxiliary-model-config';
import {
  createOriaCoreRuntimeService,
  createInvalidOriaCoreRuntimeService,
} from '../../electron/modules/oria-engine/service';
import type {
  OriaCoreGatewayEvent,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';

const selection = {
  profile: 'work',
  task: 'compression',
  provider: 'custom:shared',
  model: 'shared-model',
};
const record = {
  model: { provider: 'anthropic', default: 'main-model' },
  custom_providers: [{ name: 'untouched', api_key: 'fixture-secret' }],
  auxiliary: {
    free_only: true,
    compression: {
      provider: 'old',
      model: 'old-model',
      base_url: 'https://old.example',
      api_key: 'old-secret',
      api_mode: 'anthropic_messages',
      key_env: 'OLD_KEY',
      api_key_env: 'OLD_KEY_ALIAS',
      timeout: 180,
    },
    vision: { provider: 'other', model: 'vision-model' },
  },
};

function supervisor(request = vi.fn(async () => ({}))) {
  const status: OriaCoreRuntimeStatus = { state: 'ready', version: 'fixture', commit: 'fixture' };
  return {
    start: vi.fn(async () => status),
    getStatus: () => status,
    request,
    stop: vi.fn(async () => undefined),
    onGatewayEvent: (_listener: (event: OriaCoreGatewayEvent) => void) => () => undefined,
    onStatus: (_listener: (status: OriaCoreRuntimeStatus) => void) => () => undefined,
  };
}
const backend = {
  resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'fixture' }),
  stop: async () => undefined,
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

describe('auxiliary model config authority', () => {
  it('accepts all 11 declared tasks and clears identity/transport overrides while retaining policy', () => {
    expect(ORIA_CORE_AUXILIARY_MODEL_TASKS).toHaveLength(11);
    for (const task of ORIA_CORE_AUXILIARY_MODEL_TASKS) {
      expect(parseOriaCoreSetAuxiliaryModelInput({ ...selection, task }).task).toBe(task);
    }
    const merged = applyOriaCoreAuxiliaryModelSelection(record, selection);
    expect(merged).toEqual({
      ...record,
      auxiliary: {
        ...record.auxiliary,
        compression: {
          ...record.auxiliary.compression,
          provider: 'custom:shared',
          model: 'shared-model',
          base_url: '',
          api_key: '',
          api_mode: '',
          key_env: '',
          api_key_env: '',
        },
      },
    });
    expect(record.auxiliary.compression.provider).toBe('old');
    expect(
      applyOriaCoreAuxiliaryModelSelection(merged, { ...selection, provider: null, model: null })
        .auxiliary
    ).toMatchObject({
      compression: {
        provider: 'auto',
        model: '',
        base_url: '',
        api_key: '',
        api_mode: '',
        key_env: '',
        api_key_env: '',
        timeout: 180,
      },
    });
  });

  it.each([
    { task: '__proto__' },
    { task: 'constructor' },
    { task: 'vision.model' },
    { task: '../vision' },
    { profile: '../work' },
    { profile: '/tmp/work' },
    { profile: 'work\\escape' },
    { provider: '' },
    { provider: ' ' },
    { provider: 'auto' },
    { provider: 'foo\nbar' },
    { model: '' },
    { model: ' ' },
    { provider: null },
    { model: null },
    { apiKey: 'not-allowed' },
  ])('rejects unsafe or invalid input before backend I/O: %j', async (patch) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const service = createOriaCoreRuntimeService(supervisor(), backend);
    await expect(service.setAuxiliaryModel({ ...selection, ...patch })).rejects.toThrow(
      /Invalid Oria Core auxiliary model input/
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects malformed existing config without replacing it', () => {
    for (const current of [null, [], { auxiliary: [] }, { auxiliary: { compression: 'bad' } }]) {
      expect(() => applyOriaCoreAuxiliaryModelSelection(current, selection)).toThrow(/invalid/i);
    }
  });

  it('persists selected Profile routing against shared identities and reads it back without mutating other Profiles', async () => {
    const configs = new Map<string | null, Record<string, unknown>>([
      [null, structuredClone(record)],
      ['work', { model: { provider: 'global-main', default: 'work-main' }, auxiliary: {} }],
      ['other', { auxiliary: { compression: { provider: 'local', model: 'other-model' } } }],
    ]);
    const originalOther = structuredClone(configs.get('other'));
    const originalGlobal = structuredClone(configs.get(null));
    const fetchMock = vi.fn(async (url: URL, init: RequestInit) => {
      const profile = url.searchParams.get('profile');
      if (init.method === 'PUT') {
        configs.set(profile, JSON.parse(String(init.body)).config);
        return json({ ok: true });
      }
      expect(url.searchParams.get('include_defaults')).toBe('false');
      return json(configs.get(profile));
    });
    vi.stubGlobal('fetch', fetchMock);
    const request = vi.fn(async (_method: unknown, params: Record<string, unknown>) => {
      const cfg = configs.get(params.profile as string | null)!;
      const auxiliary = cfg.auxiliary as Record<string, Record<string, unknown>>;
      return {
        profile: params.profile,
        auxiliary: {
          main: { provider: 'global-main', model: 'work-main' },
          tasks: ORIA_CORE_AUXILIARY_MODEL_TASKS.map((task) => ({
            task,
            provider: auxiliary[task]?.provider ?? 'auto',
            model: auxiliary[task]?.model ?? '',
            base_url: auxiliary[task]?.base_url ?? '',
          })),
        },
        moa: {
          default_preset: 'default',
          active_preset: '',
          presets: {
            default: {
              enabled: false,
              aggregator: { provider: '', model: '' },
              reference_models: [],
            },
          },
        },
      };
    });
    const service = createOriaCoreRuntimeService(supervisor(request), backend);
    await expect(service.setAuxiliaryModel(selection)).resolves.toBeUndefined();
    expect((configs.get('work')!.auxiliary as Record<string, unknown>).compression).toMatchObject({
      provider: 'custom:shared',
      model: 'shared-model',
    });
    expect(
      (await service.listAdvancedModelSettings({ profile: 'work' })).auxiliary.tasks
    ).toContainEqual({
      task: 'compression',
      provider: 'custom:shared',
      model: 'shared-model',
      baseUrl: '',
    });
    await service.setAuxiliaryModel({ ...selection, provider: null, model: null });
    expect(
      (await service.listAdvancedModelSettings({ profile: 'work' })).auxiliary.tasks
    ).toContainEqual({ task: 'compression', provider: 'auto', model: '', baseUrl: '' });
    expect(configs.get(null)).toEqual(originalGlobal);
    expect(configs.get('other')).toEqual(originalOther);
    expect(configs.get('work')!.model).toEqual({ provider: 'global-main', default: 'work-main' });
    expect(request).toHaveBeenCalledWith('model.advanced', { profile: 'work' });
  });

  it('preserves unrelated config when saving the default Profile and rejects unsuccessful receipts', async () => {
    const fetchMock = vi.fn(async (_url: URL, init: RequestInit) =>
      init.method === 'PUT' ? json({ ok: false }) : json(record)
    );
    vi.stubGlobal('fetch', fetchMock);
    const service = createOriaCoreRuntimeService(supervisor(), backend);
    await expect(service.setAuxiliaryModel({ ...selection, profile: null })).rejects.toThrow(
      /rejected/
    );
    const [url, init] = fetchMock.mock.calls[1];
    expect(url.searchParams.has('profile')).toBe(false);
    expect(JSON.parse(String(init.body)).config).toEqual(
      applyOriaCoreAuxiliaryModelSelection(record, { ...selection, profile: null })
    );
  });

  it('fails closed without a backend or with an invalid runtime', async () => {
    await expect(
      createOriaCoreRuntimeService(supervisor()).setAuxiliaryModel(selection)
    ).rejects.toThrow(/not available/);
    await expect(
      createInvalidOriaCoreRuntimeService(new Error('missing')).setAuxiliaryModel(selection)
    ).rejects.toThrow(/invalid/);
  });
});
