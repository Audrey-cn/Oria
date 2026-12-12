import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useModelManagement } from '../../src/features/model-management/model/useModelManagement';
import type { AppSettings } from '../../src/types';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';

const settings = {
  language: 'en',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet',
  temperature: 0.7,
  maxTokens: 4_096,
} as AppSettings;

type ModelManagementController = ReturnType<typeof useModelManagement>;
const activeRenderers: RenderedTree[] = [];

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    removeItem: vi.fn((key: string) => values.delete(key)),
  };
}

function modelSettingsApi() {
  const setProviderConfig = vi.fn(async (update) => ({
    ...update,
    apiKeyConfigured: Boolean(update.apiKey),
    models: update.models ?? [],
  }));
  return {
    api: {
      get: vi.fn(async () => ({ ...settings, providers: {} })),
      diagnoseProviderDraft: vi.fn(async (update) => ({
        ok: true,
        providerId: update.providerId,
        providerType: update.providerType,
        baseUrl: update.baseUrl,
        attemptedEndpoints: ['models'],
        modelCount: 1,
        models: [{ id: 'fixture-model', name: 'Fixture Model' }],
        latencyMs: 24,
        checkedAt: '2026-08-21T12:00:00.000Z',
      })),
      setProviderConfig,
    },
    setProviderConfig,
  };
}

async function renderController(api: ReturnType<typeof modelSettingsApi>['api']) {
  let renderer: RenderedTree | undefined;
  let current: ModelManagementController | undefined;

  function Harness() {
    current = useModelManagement({
      settings,
      labels: i18n.en,
      onUpdate: vi.fn(),
    });
    return null;
  }

  vi.stubGlobal('localStorage', createStorage());
  vi.stubGlobal('window', { electronAPI: { modelSettings: api } });
  await act(async () => {
    renderer = create(<Harness />);
    activeRenderers.push(renderer);
    await Promise.resolve();
    await Promise.resolve();
  });

  return {
    get current() {
      if (!current) throw new Error('model management controller did not render');
      return current;
    },
  };
}

describe('compatibility model provider secret transitions', () => {
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => {
    act(() => activeRenderers.splice(0).forEach((renderer) => renderer.unmount()));
    vi.unstubAllGlobals();
  });

  it('does not submit a stale API key after the provider identity changes', async () => {
    const { api, setProviderConfig } = modelSettingsApi();
    const hook = await renderController(api);

    act(() => hook.current.openProviderForm());
    act(() =>
      hook.current.setProviderForm((current) => ({ ...current, apiKey: 'synthetic-old-key' }))
    );
    act(() => hook.current.handleProviderTemplateChange('openai'));

    expect(hook.current.providerForm.apiKey).toBe('');
    await act(async () => hook.current.saveProviderCard());

    expect(setProviderConfig).toHaveBeenCalledTimes(1);
    expect(setProviderConfig.mock.calls[0]?.[0].apiKey).toBeUndefined();
  });

  it('submits only a newly entered API key after the provider identity changes', async () => {
    const { api, setProviderConfig } = modelSettingsApi();
    const hook = await renderController(api);

    act(() => hook.current.openProviderForm());
    act(() =>
      hook.current.setProviderForm((current) => ({ ...current, apiKey: 'synthetic-old-key' }))
    );
    act(() => hook.current.handleProviderTemplateChange('openai'));
    act(() =>
      hook.current.setProviderForm((current) => ({ ...current, apiKey: 'synthetic-new-key' }))
    );
    act(() =>
      hook.current.setProviderForm((current) => ({
        ...current,
        baseUrl: 'https://gateway.example.test/v1',
      }))
    );
    expect(hook.current.providerForm.apiKey).toBe('');
    act(() =>
      hook.current.setProviderForm((current) => ({ ...current, apiKey: 'synthetic-gateway-key' }))
    );
    act(() =>
      hook.current.setProviderForm((current) => ({
        ...current,
        baseUrl: 'https://gateway.example.test/v2',
      }))
    );
    expect(hook.current.providerForm.apiKey).toBe('synthetic-gateway-key');
    await act(async () => hook.current.saveProviderCard());

    expect(setProviderConfig).toHaveBeenCalledTimes(1);
    expect(setProviderConfig.mock.calls[0]?.[0]).toMatchObject({
      providerId: 'openai',
      providerType: 'openai',
      apiKey: 'synthetic-gateway-key',
      baseUrl: 'https://gateway.example.test/v2',
    });
  });

  it.each(['fetch', 'save'])('ignores an old %s handshake after an origin edit', async (action) => {
    const { api, setProviderConfig } = modelSettingsApi();
    const hook = await renderController(api);
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const diagnose = api.diagnoseProviderDraft.getMockImplementation()!;
    api.diagnoseProviderDraft.mockImplementationOnce(async (update) => {
      await waiting;
      return diagnose(update);
    });
    act(() => hook.current.openProviderForm());
    act(() =>
      hook.current.setProviderForm((current) => ({ ...current, apiKey: 'synthetic-old-key' }))
    );
    let pending!: Promise<void>;
    act(() => {
      pending =
        action === 'fetch'
          ? hook.current.fetchProviderFormModels()
          : hook.current.saveProviderCard();
    });
    act(() =>
      hook.current.setProviderForm((current) => ({ ...current, baseUrl: 'https://other.test' }))
    );
    await act(async () => {
      release();
      await pending;
    });
    expect(setProviderConfig).not.toHaveBeenCalled();
    expect(hook.current.providerFormDiagnostic).toBeNull();
    expect(hook.current.providerFormFetchedModels).toEqual([]);
    expect(hook.current.providerForm.apiKey).toBe('');
    expect(hook.current.isProviderFormOpen).toBe(true);
    await act(async () => hook.current.fetchProviderFormModels());
    expect(api.diagnoseProviderDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiKey: undefined,
        baseUrl: 'https://other.test',
      })
    );
  });
});
