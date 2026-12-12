import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildOpenAiChatBody } from '../../electron/modules/agent-bridge/newcc-model/openai-translate';
import { bindDreamModel } from '../../electron/modules/memory/dream-pair';
import { providerRegistryService } from '../../electron/modules/provider-registry/service';

const deepseek = {
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-v4-pro',
};
const google = {
  providerId: 'gemini',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  model: 'gemini-3.8-flash',
};

describe('Dream short structured output budget', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [deepseek, { thinking: { type: 'disabled' } }],
    [google, { reasoning_effort: 'low' }],
    [{ ...deepseek, model: 'another-model' }, {}],
    [{ ...deepseek, baseUrl: 'https://proxy.example/v1' }, {}],
    [{ ...google, baseUrl: 'https://proxy.example/v1beta/openai/' }, {}],
  ] as const)(
    'limits reasoning only for tested light-model endpoints %j',
    async (config, extra) => {
      const fetchMock = vi
        .fn()
        .mockImplementation(async () =>
          Response.json({ choices: [{ message: { content: '[]' }, finish_reason: 'stop' }] })
        );
      vi.stubGlobal('fetch', fetchMock);
      const provider = await providerRegistryService.createFromConfig(config);
      const { model } = config;
      const wireConfig = { ...config, modelId: model };
      const request = { messages: [], tools: [] };
      const normal = buildOpenAiChatBody(request, wireConfig);
      expect(normal).not.toHaveProperty('thinking');
      expect(normal).not.toHaveProperty('reasoning_effort');
      expect(
        buildOpenAiChatBody({ ...request, options: { preferShortReasoning: true } }, wireConfig)
      ).toEqual({ ...normal, ...extra });
      for (const mode of ['light-model', 'research-brief'] as const) {
        const generation = bindDreamModel({ mode }, provider, model);
        expect(await generation.complete('one pair')).toBe('[]');
        const { messages, ...wire } = JSON.parse(fetchMock.mock.lastCall![1].body);
        expect(messages.map(({ role }: { role: string }) => role)).toEqual(['system', 'user']);
        expect(wire).toEqual({
          model,
          stream: false,
          max_tokens: mode === 'light-model' ? 3200 : 4096,
          ...(mode === 'light-model' ? extra : {}),
        });
      }
      await provider.chatCompletion({ model, messages: [] });
      expect(JSON.parse(fetchMock.mock.lastCall![1].body)).toEqual({
        model,
        messages: [],
        stream: false,
      });
    }
  );
});
