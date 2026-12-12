import { rmSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testUserDataPath = '/tmp/new-cc-model-settings-ollama-discovery-test';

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

describe('model settings Ollama discovery', () => {
  beforeEach(() => {
    rmSync(testUserDataPath, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('keeps existing Ollama models when automatic discovery cannot reach Ollama', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'ollama',
      providerType: 'ollama',
      displayName: 'Ollama',
      baseUrl: 'http://localhost:11434',
      models: [{ id: 'qwen2.5-coder:latest', name: 'qwen2.5-coder:latest' }],
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Ollama is offline')));

    const models = await modelSettingsService.refreshProviderModels('ollama');
    const settings = await modelSettingsService.get();

    expect(models.map((model) => model.id)).toEqual(['qwen2.5-coder:latest']);
    expect(settings.providers.ollama.models?.map((model) => model.id)).toEqual([
      'qwen2.5-coder:latest',
    ]);
    expect(settings.modelProvider).toBe('ollama');
    expect(settings.modelName).toBe('qwen2.5-coder:latest');
  });
});
