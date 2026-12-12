import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCodeReviewModelRuntime } from '../../electron/modules/code-review/service';
import { modelSettingsService } from '../../electron/modules/model-settings';

describe('code review model runtime resolution', () => {
  afterEach(() => vi.restoreAllMocks());

  it('resolves credentials and endpoints through the selected provider runtime', async () => {
    vi.spyOn(modelSettingsService, 'get').mockResolvedValue({
      theme: 'auto',
      modelProvider: 'custom-vllm',
      modelName: 'default-model',
      temperature: 0.2,
      maxTokens: 4_096,
      modelIntelligence: 'standard',
      modelSpeed: 'standard',
      modelThinkingMode: 'auto',
      providers: {},
    });
    const runtime = {
      providerId: 'openai-compatible',
      modelId: 'review-model',
      baseUrl: 'http://localhost:8080/v1',
      apiKey: 'secret',
    };
    const getRuntimeConfig = vi
      .spyOn(modelSettingsService, 'getRuntimeConfig')
      .mockResolvedValue(runtime);

    await expect(resolveCodeReviewModelRuntime('review-model')).resolves.toEqual({
      selectedModel: 'review-model',
      runtimeConfig: runtime,
    });
    expect(getRuntimeConfig).toHaveBeenCalledWith('custom-vllm', 'review-model');
  });
});
