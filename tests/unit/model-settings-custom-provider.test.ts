import { rmSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { validateCustomProviderDraft } from '../../src/features/model-management/ui/OriaCoreModelCenterHelpers';

const testUserDataPath = '/tmp/new-cc-model-settings-custom-provider-test';

vi.mock('electron', () => ({
  app: {
    getPath: () => testUserDataPath,
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}));

describe('model settings custom provider compatibility', () => {
  beforeEach(() => {
    rmSync(testUserDataPath, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('keeps custom-provider validation strict before controller save', () => {
    expect(
      validateCustomProviderDraft(
        {
          name: 'Fixture Lab',
          baseUrl: 'https://user:secret@fixture.invalid/v1',
          apiMode: 'chat_completions',
          defaultModel: 'fixture-v1',
          models: 'fixture-v1',
          discovery: false,
        },
        'en'
      )
    ).toMatchObject({ mutation: null, error: expect.any(String) });

    expect(
      validateCustomProviderDraft(
        {
          name: 'Fixture Lab',
          baseUrl: 'https://fixture.invalid/v1',
          apiMode: 'chat_completions',
          defaultModel: 'fixture-v1',
          models: 'fixture-v1\nfixture-v2',
          discovery: false,
        },
        'en'
      ).mutation
    ).toEqual({
      name: 'Fixture Lab',
      baseUrl: 'https://fixture.invalid/v1',
      apiMode: 'chat_completions',
      defaultModel: 'fixture-v1',
      models: ['fixture-v1', 'fixture-v2'],
      discovery: false,
    });
  });

  it('uses a manually saved custom model as the active model', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-vllm',
      providerType: 'openai-compatible',
      displayName: 'Custom vLLM',
      baseUrl: 'http://localhost:8000/v1',
      models: [{ id: 'qwen-coder-local', name: 'qwen-coder-local' }],
    });

    const settings = await modelSettingsService.get();

    expect(settings.modelProvider).toBe('custom-vllm');
    expect(settings.modelName).toBe('qwen-coder-local');
    expect(settings.providers['custom-vllm'].models?.map((model) => model.id)).toEqual([
      'qwen-coder-local',
    ]);
  });

  it('keeps unknown custom model capabilities conservative', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-vllm',
      providerType: 'openai-compatible',
      displayName: 'Custom vLLM',
      baseUrl: 'http://localhost:8000/v1',
      models: [{ id: 'qwen-coder-local', name: 'qwen-coder-local' }],
    });

    const runtime = await modelSettingsService.getRuntimeConfig('custom-vllm', 'qwen-coder-local');

    expect(runtime.providerId).toBe('openai-compatible');
    expect(runtime.modelCapabilities).toMatchObject({
      source: 'unknown',
      nativeThinking: false,
    });
    expect(runtime.temperature).toBeUndefined();
    expect(runtime.maxTokens).toBeUndefined();
    expect(runtime.modelOptions).toBeUndefined();
  });

  it('keeps manually saved custom models when provider model discovery fails', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-one-api',
      providerType: 'openai-compatible',
      displayName: 'Custom One API',
      baseUrl: 'http://localhost:3000/v1',
      models: [{ id: 'manual-model-id', name: 'manual-model-id' }],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      })
    );

    const models = await modelSettingsService.refreshProviderModels('custom-one-api');
    const settings = await modelSettingsService.get();

    expect(models.map((model) => model.id)).toEqual(['manual-model-id']);
    expect(settings.providers['custom-one-api'].models?.map((model) => model.id)).toEqual([
      'manual-model-id',
    ]);
    expect(settings.modelName).toBe('manual-model-id');
  });

  it('uses a custom model list path for compatible providers', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-lite-llm',
      providerType: 'openai-compatible',
      displayName: 'Custom LiteLLM',
      baseUrl: 'http://localhost:4000/v1',
      modelListPath: '/api/models',
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ models: ['qwen-coder-local'] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await modelSettingsService.refreshProviderModels('custom-lite-llm');
    const settings = await modelSettingsService.get();

    expect(fetchMock).toHaveBeenCalledWith('http://localhost:4000/v1/api/models', {
      headers: { Accept: 'application/json' },
    });
    expect(models.map((model) => model.id)).toEqual(['qwen-coder-local']);
    expect(settings.providers['custom-lite-llm'].models?.map((model) => model.id)).toEqual([
      'qwen-coder-local',
    ]);
    expect(settings.providers['custom-lite-llm'].modelListPath).toBe('/api/models');
  });

  it('automatically retries /v1/models when a custom provider uses a root base URL', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-root-gateway',
      providerType: 'openai-compatible',
      displayName: 'Custom Root Gateway',
      baseUrl: 'http://localhost:4000',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ id: 'qwen-coder-local' }] }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const models = await modelSettingsService.refreshProviderModels('custom-root-gateway');

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://localhost:4000/models',
      'http://localhost:4000/v1/models',
    ]);
    expect(models.map((model) => model.id)).toEqual(['qwen-coder-local']);
  });

  it('reports authentication failures with a provider setup hint', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-auth-gateway',
      providerType: 'openai-compatible',
      displayName: 'Custom Auth Gateway',
      baseUrl: 'http://localhost:4000/v1',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'invalid api key',
      })
    );

    await expect(modelSettingsService.refreshProviderModels('custom-auth-gateway')).rejects.toThrow(
      'Authentication failed'
    );
  });

  it('treats a provider as reachable when model listing fails but chat completions work', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'deepseek',
      providerType: 'deepseek',
      displayName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'deepseek-key',
      models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
    });
    await modelSettingsService.set({
      modelProvider: 'deepseek',
      modelName: 'deepseek-v4-pro',
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'models endpoint rejected this key',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const result = await modelSettingsService.pingProvider('deepseek');

    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.deepseek.com/models',
      'https://api.deepseek.com/chat/completions',
    ]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).model).toBe('deepseek-v4-pro');
  });

  it('prefers provider API key environment variables over older stored keys', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'env-deepseek-key');
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'deepseek',
      providerType: 'deepseek',
      displayName: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'old-stored-key',
      models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }],
    });

    const runtime = await modelSettingsService.getRuntimeConfig('deepseek', 'deepseek-v4-flash');

    expect(runtime.apiKey).toBe('env-deepseek-key');
  });

  it('reports missing model list endpoints with attempted paths', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-missing-models',
      providerType: 'openai-compatible',
      displayName: 'Custom Missing Models',
      baseUrl: 'http://localhost:4000',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: async () => 'not found',
      })
    );

    await expect(
      modelSettingsService.refreshProviderModels('custom-missing-models')
    ).rejects.toThrow('Model list endpoint not found: tried models, v1/models');
  });

  it('diagnoses a provider model list without mutating saved models', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-diagnostic-gateway',
      providerType: 'openai-compatible',
      displayName: 'Custom Diagnostic Gateway',
      baseUrl: 'http://localhost:4000',
      models: [{ id: 'manual-model-id', name: 'manual-model-id' }],
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: async () => 'not found',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ id: 'remote-model-id' }] }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const diagnostic = await modelSettingsService.diagnoseProvider('custom-diagnostic-gateway');
    const settings = await modelSettingsService.get();

    expect(diagnostic).toMatchObject({
      ok: true,
      providerId: 'custom-diagnostic-gateway',
      baseUrl: 'http://localhost:4000',
      modelCount: 1,
    });
    expect(diagnostic.attemptedEndpoints).toEqual(['models', 'v1/models']);
    expect(
      settings.providers['custom-diagnostic-gateway'].models?.map((model) => model.id)
    ).toEqual(['manual-model-id']);
    expect(settings.modelName).toBe('manual-model-id');
  });

  it('diagnoses provider failures without falling back to saved manual models', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-diagnostic-failure',
      providerType: 'openai-compatible',
      displayName: 'Custom Diagnostic Failure',
      baseUrl: 'http://localhost:4000/v1',
      models: [{ id: 'manual-model-id', name: 'manual-model-id' }],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [] }),
      })
    );

    const diagnostic = await modelSettingsService.diagnoseProvider('custom-diagnostic-failure');

    expect(diagnostic.ok).toBe(false);
    expect(diagnostic.modelCount).toBe(0);
    expect(diagnostic.error).toContain('Model list is empty');
  });

  it('diagnoses an unsaved provider draft without persisting it', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'draft-model-id' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const diagnostic = await modelSettingsService.diagnoseProviderDraft({
      providerId: 'draft-provider',
      providerType: 'openai-compatible',
      baseUrl: 'http://localhost:4000/v1',
      apiKey: 'draft-key',
    });
    const settings = await modelSettingsService.get();

    expect(diagnostic).toMatchObject({
      ok: true,
      providerId: 'draft-provider',
      baseUrl: 'http://localhost:4000/v1',
      attemptedEndpoints: ['models'],
      modelCount: 1,
      models: [{ id: 'draft-model-id', name: 'draft-model-id' }],
    });
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:4000/v1/models', {
      headers: { Accept: 'application/json', Authorization: 'Bearer draft-key' },
      redirect: 'error',
    });
    expect(settings.providers['draft-provider']).toBeUndefined();
  });

  it('never borrows an environment key for an unauthenticated draft', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'fixture-environment-key');
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'draft-model-id' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await modelSettingsService.diagnoseProviderDraft({
      providerId: 'openai',
      providerType: 'openai-compatible',
      baseUrl: 'https://different.example/v1',
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://different.example/v1/models', {
      headers: { Accept: 'application/json' },
    });
  });

  it('preserves the chosen origin for DeepSeek-compatible names and ports', async () => {
    const { modelListBaseUrl } =
      await import('../../electron/modules/model-settings/provider-logic');
    for (const url of ['https://api.deepseek.com.example/v1', 'https://api.deepseek.com:8443/v1']) {
      expect(modelListBaseUrl('deepseek', url)).toBe(url);
    }
  });

  it('reports invalid model list JSON clearly', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-html-gateway',
      providerType: 'openai-compatible',
      displayName: 'Custom HTML Gateway',
      baseUrl: 'http://localhost:4000/v1',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      })
    );

    await expect(modelSettingsService.refreshProviderModels('custom-html-gateway')).rejects.toThrow(
      'Model list response is not valid JSON'
    );
  });

  it('reports empty model lists clearly', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-empty-gateway',
      providerType: 'openai-compatible',
      displayName: 'Custom Empty Gateway',
      baseUrl: 'http://localhost:4000/v1',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [] }),
      })
    );

    await expect(
      modelSettingsService.refreshProviderModels('custom-empty-gateway')
    ).rejects.toThrow('Model list is empty');
  });

  it('only enables runtime parameters declared by custom model metadata', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-metadata-gateway',
      providerType: 'openai-compatible',
      displayName: 'Custom Metadata Gateway',
      baseUrl: 'http://localhost:4000/v1',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'metadata-model',
              supported_parameters: ['temperature'],
            },
          ],
        }),
      })
    );

    await modelSettingsService.refreshProviderModels('custom-metadata-gateway');
    const runtime = await modelSettingsService.getRuntimeConfig(
      'custom-metadata-gateway',
      'metadata-model'
    );

    expect(runtime.temperature).toBe(0.7);
    expect(runtime.maxTokens).toBeUndefined();
    expect(runtime.modelCapabilities).toMatchObject({
      source: 'provider-metadata',
      temperature: true,
      maxTokens: false,
    });
  });

  it('prefers max_completion_tokens for native OpenAI chat models without metadata (C-1)', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'openai',
      providerType: 'openai',
      displayName: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'gpt-4o-2024-08-06' }] }),
      })
    );

    await modelSettingsService.refreshProviderModels('openai');
    const runtime = await modelSettingsService.getRuntimeConfig('openai', 'gpt-4o');

    expect(runtime.modelCapabilities).toMatchObject({
      maxCompletionTokens: true,
      temperature: true,
    });
  });

  it('exposes a custom chat completion path in runtime config', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-one-api',
      providerType: 'openai-compatible',
      displayName: 'Custom One API',
      baseUrl: 'http://localhost:3000/v1',
      chatCompletionPath: '/chat',
      models: [{ id: 'manual-model-id', name: 'manual-model-id' }],
    });

    const provider = await modelSettingsService.getProviderConfig('custom-one-api');
    const runtime = await modelSettingsService.getRuntimeConfig(
      'custom-one-api',
      'manual-model-id'
    );

    expect(provider.chatCompletionPath).toBe('/chat');
    expect(runtime.chatCompletionPath).toBe('/chat');
  });

  it('uses custom OpenRouter attribution headers in runtime config', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'openrouter',
      providerType: 'openrouter',
      displayName: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      openRouterReferer: 'https://workspace.example.com',
      openRouterTitle: 'Workspace Gateway',
      models: [{ id: 'openrouter/auto', name: 'openrouter/auto' }],
    });

    const provider = await modelSettingsService.getProviderConfig('openrouter');
    const runtime = await modelSettingsService.getRuntimeConfig('openrouter', 'openrouter/auto');

    expect(provider.openRouterReferer).toBe('https://workspace.example.com');
    expect(provider.openRouterTitle).toBe('Workspace Gateway');
    expect(runtime.headers).toMatchObject({
      'HTTP-Referer': 'https://workspace.example.com',
      'X-Title': 'Workspace Gateway',
    });
  });

  it('uses Gemini native defaults in runtime config', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'gemini',
      providerType: 'gemini',
      displayName: 'Gemini',
      models: [{ id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' }],
    });

    const runtime = await modelSettingsService.getRuntimeConfig('gemini', 'gemini-2.0-flash');

    expect(runtime.providerId).toBe('gemini');
    expect(runtime.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
  });

  it('fetches Gemini models from the native models endpoint', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'gemini',
      providerType: 'gemini',
      displayName: 'Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'gemini-key',
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        models: [{ name: 'models/gemini-2.0-flash', displayName: 'Gemini 2.0 Flash' }],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await modelSettingsService.refreshProviderModels('gemini');

    expect(models).toEqual([
      expect.objectContaining({ id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' }),
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models?key=gemini-key',
      { headers: { Accept: 'application/json' }, redirect: 'error' }
    );
  });

  it('captures Gemini context limits during the first model handshake', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'gemini',
      providerType: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'gemini-key',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          models: [
            {
              name: 'models/gemini-custom',
              displayName: 'Gemini Custom',
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
            },
          ],
        }),
      })
    );

    const models = await modelSettingsService.refreshProviderModels('gemini');
    const runtime = await modelSettingsService.getRuntimeConfig('gemini', 'gemini-custom');

    expect(models[0]).toMatchObject({
      id: 'gemini-custom',
      contextWindowTokens: 1_048_576,
      maxOutputTokens: 65_536,
      contextWindowSource: 'provider-metadata',
    });
    expect(runtime).toMatchObject({
      contextWindowTokens: 1_048_576,
      contextWindowSource: 'provider-metadata',
    });
  });

  it('captures Anthropic-compatible max input tokens from model metadata', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-anthropic',
      providerType: 'anthropic-compatible',
      baseUrl: 'https://anthropic.example.com',
      apiKey: 'anthropic-key',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'claude-custom',
              display_name: 'Claude Custom',
              max_input_tokens: 200_000,
              max_tokens: 32_000,
            },
          ],
        }),
      })
    );

    const models = await modelSettingsService.refreshProviderModels('custom-anthropic');

    expect(models[0]).toMatchObject({
      id: 'claude-custom',
      name: 'Claude Custom',
      contextWindowTokens: 200_000,
      maxOutputTokens: 32_000,
      contextWindowSource: 'provider-metadata',
    });
  });

  it('uses the native Anthropic model handshake for the built-in provider', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'anthropic',
      providerType: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'anthropic-key',
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 'claude-custom', max_input_tokens: 200_000 }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await modelSettingsService.refreshProviderModels('anthropic');

    expect(models[0]?.contextWindowTokens).toBe(200_000);
    expect(fetchMock).toHaveBeenCalledWith('https://api.anthropic.com/v1/models', {
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'anthropic-version': '2023-06-01',
        'x-api-key': 'anthropic-key',
      },
    });
  });

  it('fills missing context limits from the built-in catalog', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'openai',
      providerType: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'gpt-4o' }] }),
      })
    );

    const models = await modelSettingsService.refreshProviderModels('openai');

    expect(models[0]).toMatchObject({
      contextWindowTokens: 128_000,
      contextWindowSource: 'built-in-catalog',
    });
  });

  it('rehydrates stale built-in catalog limits without overwriting upstream metadata', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'deepseek',
      providerType: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      models: [
        {
          id: 'deepseek-v4-flash',
          name: 'DeepSeek V4 Flash',
          contextWindowTokens: 64_000,
          contextWindowSource: 'built-in-catalog',
        },
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          contextWindowTokens: 777_777,
          contextWindowSource: 'provider-metadata',
        },
      ],
    });

    const provider = await modelSettingsService.getProviderConfig('deepseek');
    const flashRuntime = await modelSettingsService.getRuntimeConfig(
      'deepseek',
      'deepseek-v4-flash'
    );
    const proRuntime = await modelSettingsService.getRuntimeConfig('deepseek', 'deepseek-v4-pro');

    expect(provider.models?.[0]).toMatchObject({
      contextWindowTokens: 1_000_000,
      contextWindowSource: 'built-in-catalog',
    });
    expect(flashRuntime).toMatchObject({
      contextWindowTokens: 1_000_000,
      contextWindowSource: 'built-in-catalog',
    });
    expect(proRuntime).toMatchObject({
      contextWindowTokens: 777_777,
      contextWindowSource: 'provider-metadata',
    });
  });

  it('exposes a secret-free active-model context profile for renderer displays', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'deepseek',
      providerType: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }],
    });

    await expect(
      modelSettingsService.getModelContext('deepseek', 'deepseek-v4-flash')
    ).resolves.toEqual({
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 1_000_000,
      budgetTokens: 950_000,
      contextWindowSource: 'built-in-catalog',
    });
  });

  it('uses and preserves a manual provider context override', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'custom-context-gateway',
      providerType: 'openai-compatible',
      baseUrl: 'http://localhost:4000/v1',
      contextWindowOverride: 262_144,
      models: [{ id: 'custom-model', name: 'custom-model' }],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'custom-model', context_window: 65_536 }] }),
      })
    );

    await modelSettingsService.refreshProviderModels('custom-context-gateway');
    const provider = await modelSettingsService.getProviderConfig('custom-context-gateway');
    const runtime = await modelSettingsService.getRuntimeConfig(
      'custom-context-gateway',
      'custom-model'
    );

    expect(provider.contextWindowOverride).toBe(262_144);
    expect(provider.models?.[0]).toMatchObject({
      contextWindowTokens: 65_536,
      contextWindowSource: 'provider-metadata',
    });
    expect(runtime).toMatchObject({
      contextWindowTokens: 262_144,
      contextWindowSource: 'manual-override',
    });
  });

  it('keeps temperature and output limits independent for each provider', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.set({ temperature: 0.7, maxTokens: 4_096 });
    await modelSettingsService.setProviderConfig({
      providerId: 'provider-a',
      providerType: 'openai',
      baseUrl: 'http://localhost:4000/v1',
      temperature: 0.2,
      maxTokens: 16_384,
      models: [
        {
          id: 'model-a',
          name: 'model-a',
          capabilities: { temperature: true, maxTokens: true },
        },
      ],
    });
    await modelSettingsService.setProviderConfig({
      providerId: 'provider-b',
      providerType: 'openai',
      baseUrl: 'http://localhost:5000/v1',
      models: [
        {
          id: 'model-b',
          name: 'model-b',
          capabilities: { temperature: true, maxTokens: true },
        },
      ],
    });

    const providerA = await modelSettingsService.getProviderConfig('provider-a');
    const runtimeA = await modelSettingsService.getRuntimeConfig('provider-a', 'model-a');
    const runtimeB = await modelSettingsService.getRuntimeConfig('provider-b', 'model-b');

    expect(providerA).toMatchObject({ temperature: 0.2, maxTokens: 16_384 });
    expect(runtimeA).toMatchObject({ temperature: 0.2, maxTokens: 16_384 });
    expect(runtimeB).toMatchObject({ temperature: 0.7, maxTokens: 4_096 });
  });

  it('treats custom-compatible provider profiles as openai-compatible at runtime', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'local-vllm',
      providerType: 'vllm',
      displayName: 'Local vLLM',
      baseUrl: 'http://localhost:8000/v1',
      models: [{ id: 'qwen-coder-local', name: 'qwen-coder-local' }],
    });

    const runtime = await modelSettingsService.getRuntimeConfig('local-vllm', 'qwen-coder-local');

    expect(runtime.providerId).toBe('openai-compatible');
    expect(runtime.temperature).toBeUndefined();
    expect(runtime.maxTokens).toBeUndefined();
  });
});
