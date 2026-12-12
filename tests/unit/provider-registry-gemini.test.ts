import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerCircuitBreaker } from '../../electron/modules/provider-registry/circuit-breaker';
import { providerRegistryService } from '../../electron/modules/provider-registry/service';

const okResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }) as unknown as Response;

describe('provider registry Gemini support', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    providerCircuitBreaker.reset();
  });

  it.each([
    { entry: 'createFromConfig', baseUrl: 'https://proxy.example/tenant/v1beta/openai/' },
    {
      entry: 'resolveProvider',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    },
    { entry: 'resolveProvider', baseUrl: undefined },
  ])('uses the Gemini OpenAI interface via $entry with $baseUrl', async ({ entry, baseUrl }) => {
    const model = 'gemini-2.5-flash';
    const root =
      baseUrl?.replace(/\/$/, '') ?? 'https://generativelanguage.googleapis.com/v1beta/openai';
    const apiKey = 'gemini-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse({ data: [{ id: model }] }))
      .mockResolvedValueOnce(
        okResponse({
          choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 5 },
        })
      );
    vi.stubGlobal('fetch', fetchMock);
    const execute = vi.spyOn(providerCircuitBreaker, 'execute');
    const provider =
      entry === 'createFromConfig'
        ? await providerRegistryService.createFromConfig({
            providerId: 'my-google-profile',
            providerType: 'gemini',
            baseUrl,
            apiKey,
          })
        : providerRegistryService.resolveProvider('gemini', {
            providerId: 'gemini',
            modelId: model,
            baseUrl,
            apiKey,
          });
    expect(provider.kind).toBe('openai-compatible');
    await expect(provider.listModels()).resolves.toEqual([{ id: model, name: model }]);
    const messages = [{ role: 'user' as const, content: 'hi' }];
    await expect(
      provider.chatCompletion({ model, messages, maxTokens: 128 })
    ).resolves.toMatchObject({
      content: 'hello',
      inputTokens: 3,
      outputTokens: 5,
      finishReason: 'stop',
    });
    const endpoints = [`${root}/models`, `${root}/chat/completions`];
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(endpoints);
    expect(execute.mock.calls.map(([key]) => key.endpoint)).toEqual(endpoints);
    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers.Authorization).toBe('Bearer gemini-key');
    }
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      model,
      messages,
      max_tokens: 128,
      stream: false,
    });
  });

  it('keeps native model discovery when openai is only a proxy path prefix', async () => {
    const baseUrl = 'https://proxy.example/openai/tenant/v1beta';
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        models: [{ name: 'models/gemini-2.5-flash', displayName: 'Flash' }],
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = await providerRegistryService.createFromConfig({
      providerId: 'gemini',
      baseUrl,
      apiKey: 'gemini-key',
    });
    expect(provider.kind).toBe('gemini');
    await expect(provider.listModels()).resolves.toEqual([
      { id: 'gemini-2.5-flash', name: 'Flash' },
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${baseUrl}/models?key=gemini-key`);
  });

  it('uses generateContent for a native Gemini endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        candidates: [{ content: { parts: [{ text: 'Gemini registry response' }] } }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 5 },
        modelVersion: 'gemini-2.0-flash',
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await providerRegistryService.chatCompletionWithProvider(
      'gemini',
      {
        providerId: 'gemini',
        modelId: 'gemini-2.0-flash',
        apiKey: 'gemini-key',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      },
      {
        model: 'gemini-2.0-flash',
        messages: [{ role: 'user', content: 'hello' }],
        temperature: 0.4,
        maxTokens: 1024,
      }
    );

    expect(result).toMatchObject({
      content: 'Gemini registry response',
      inputTokens: 3,
      outputTokens: 5,
      model: 'gemini-2.0-flash',
    });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=gemini-key'
    );
    expect(JSON.parse(options.body)).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 1024 },
    });
  });
});
