import { rmSync } from 'fs';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const testUserDataPath = '/tmp/new-cc-model-settings-provider-selection-test';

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

describe('model settings provider selection', () => {
  beforeEach(() => {
    rmSync(testUserDataPath, { recursive: true, force: true });
  });

  it('selects the first saved model each time a provider config is activated', async () => {
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'openai',
      providerType: 'openai',
      displayName: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      models: [{ id: 'gpt-4o', name: 'GPT-4o' }],
    });
    await modelSettingsService.setProviderConfig({
      providerId: 'anthropic',
      providerType: 'anthropic',
      displayName: 'Anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
    });

    const settings = await modelSettingsService.get();

    expect(settings.modelProvider).toBe('anthropic');
    expect(settings.modelName).toBe('claude-sonnet');
    expect(Object.keys(settings.providers)).toEqual(['openai', 'anthropic']);
  });
});
