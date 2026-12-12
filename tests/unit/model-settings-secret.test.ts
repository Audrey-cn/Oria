import { rmSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testUserDataPath = '/tmp/new-cc-model-settings-test';

vi.mock('electron', () => ({
  app: {
    getPath: () => testUserDataPath,
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: () => {
      throw new Error('bad ciphertext');
    },
  },
}));

describe('model settings secret handling', () => {
  beforeEach(() => {
    rmSync(testUserDataPath, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('treats unreadable stored secrets as missing instead of throwing', async () => {
    const { decryptStoredSecret, hasReadableStoredSecret } =
      await import('../../electron/modules/model-settings/service');
    const ciphertext = Buffer.from('not-a-valid-safe-storage-secret', 'utf8').toString('base64');

    expect(hasReadableStoredSecret(ciphertext)).toBe(false);
    expect(decryptStoredSecret(ciphertext)).toBeUndefined();
  });

  it('uses provider API key environment variables when stored safeStorage secrets are unreadable', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'env-deepseek-key');
    const { modelSettingsService } = await import('../../electron/modules/model-settings/service');

    await modelSettingsService.setProviderConfig({
      providerId: 'deepseek',
      providerType: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'stored-key-that-will-not-decrypt-in-this-test',
      models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }],
    });

    const settings = await modelSettingsService.get();
    const runtime = await modelSettingsService.getRuntimeConfig('deepseek', 'deepseek-v4-flash');

    expect(settings.providers.deepseek.apiKeyConfigured).toBe(true);
    expect(settings.providers.deepseek).not.toHaveProperty('apiKey');
    expect(JSON.stringify(settings)).not.toContain('stored-key-that-will-not-decrypt-in-this-test');
    expect(JSON.stringify(settings)).not.toContain('env-deepseek-key');
    expect(runtime.apiKey).toBe('env-deepseek-key');
  });
});
