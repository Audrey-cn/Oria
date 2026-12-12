import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProfileSecretVault,
  profileSecretVault,
} from '../../electron/modules/oria-engine/profile-secret-vault';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import { OriaCoreJsonRpcClient } from '../../electron/modules/oria-engine/json-rpc-client';
import { createSecretVaultService } from '../../electron/modules/secret-vault/service';

vi.mock('electron', () => ({ app: { getPath: vi.fn() }, safeStorage: undefined }));

const faults = vi.hoisted(() => ({ renameTarget: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync(from: string, to: string) {
      if (to === faults.renameTarget) throw new Error('simulated rename failure');
      fs.renameSync(from, to);
    },
  };
});

const crypto = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => Buffer.from(b).reverse().toString(),
};
let root: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oria-profile-vault-'));
  path = join(root, 'vault.json');
});
afterEach(() => {
  faults.renameTarget = '';
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
const create = () => {
  const redactor = createSecretVaultService({ path: join(root, 'other.json'), crypto });
  const vault = new ProfileSecretVault({
    path,
    crypto,
    platform: 'linux',
    registerRedaction: redactor.registerProfileRedaction.bind(redactor),
  });
  return { vault, redactor };
};

describe('profile credentials', () => {
  it('isolates instance and profile, persists private ciphertext and redacts rotated values in existing streams', () => {
    const { vault, redactor } = create();
    const stream = redactor.createStreamRedactor();
    vault.setProfileSecret(root, null, 'A_TOKEN', 'secret-before');
    vault.setProfileSecret(root, null, 'A_TOKEN', 'secret-after');
    vault.setProfileSecret(root, 'work', 'A_TOKEN', 'work-token');
    const other = join(root, 'second');
    vault.setProfileSecret(other, 'work', 'A_TOKEN', 'other-token');
    expect(create().vault.getProfileSecrets(root)).toEqual({ A_TOKEN: 'secret-after' });
    expect(vault.deleteProfileSecret(root, 'work', 'A_TOKEN')).toBe(true);
    expect(vault.getProfileSecrets(root, 'work')).toEqual({});
    expect(vault.getProfileSecrets(other, 'work')).toEqual({ A_TOKEN: 'other-token' });
    expect(stream.push('secret-before secret-af') + stream.push('ter') + stream.flush()).toBe(
      '[REDACTED:A_TOKEN] [REDACTED:A_TOKEN]'
    );
    vault.setProfileSecret(root, null, 'PIN', '0134');
    expect(redactor.redactVaultSecrets('PIN 0134')).toBe('PIN [REDACTED:PIN]');
    expect(redactor.redactVaultSecrets('other-token')).toBe('[REDACTED:A_TOKEN]');
    expect(readFileSync(path, 'utf8')).not.toContain('secret-after');
    expect(readdirSync(root)).toEqual(['vault.json']);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('commits before removing duplicate assignments and preserves config text byte for byte', () => {
    const { vault } = create();
    const env = join(root, '.env');
    const config =
      '# comment\r\nMODEL=demo\r\nMAX_TOKENS=8192\r\nAPI_BASE_URL=https://test.invalid';
    writeFileSync(
      env,
      'PROVIDER_API_KEY=first\r\nexport PROVIDER_API_KEY="the#last" # note\r\n' + config
    );
    expect(vault.migrateFromEnvFile(root, null, env)).toEqual(['PROVIDER_API_KEY']);
    expect(vault.getProfileSecrets(root)).toEqual({ PROVIDER_API_KEY: 'the#last' });
    expect(readFileSync(env, 'utf8')).toBe(config);
    expect(vault.migrateFromEnvFile(root, null, env)).toEqual([]);
    writeFileSync(env, 'PROVIDER_API_KEY=stale\n' + config);
    vault.migrateFromEnvFile(root, null, env);
    expect(vault.getProfileSecrets(root)).toEqual({ PROVIDER_API_KEY: 'the#last' });
    writeFileSync(path, 'corrupt');
    chmodSync(path, 0o600);
    writeFileSync(env, 'ANOTHER_TOKEN=keep-me\n');
    expect(() => vault.migrateFromEnvFile(root, null, env)).toThrow();
    expect(readFileSync(env, 'utf8')).toBe('ANOTHER_TOKEN=keep-me\n');
  });

  it('leaves the env file intact on an unavailable Linux backend or commit failure', () => {
    const env = join(root, '.env');
    writeFileSync(env, 'MY_TOKEN=input-secret');
    const unavailable = new ProfileSecretVault({
      path,
      platform: 'linux',
      crypto: { ...crypto, getSelectedStorageBackend: () => 'basic_text' },
    });
    expect(unavailable.isAvailable()).toBe(false);
    expect(() => unavailable.setProfileSecret(root, null, 'MY_TOKEN', 'input-secret')).toThrow();
    expect(unavailable.migrateFromEnvFile(root, null, env)).toEqual([]);
    const { vault } = create();
    faults.renameTarget = path;
    expect(() => vault.migrateFromEnvFile(root, null, env)).toThrow();
    expect(readFileSync(env, 'utf8')).toBe('MY_TOKEN=input-secret');
    expect(readdirSync(root)).toEqual(['.env']);
  });

  it('selects the encrypted backend for both provider RPCs after negotiation', async () => {
    const supervisor = {
      hasProfileVault: vi.fn(async () => true),
      request: vi.fn().mockResolvedValue({ accepted: true }),
      start: vi.fn(),
      stop: vi.fn(),
      getStatus: vi.fn(),
      onGatewayEvent: vi.fn(),
      onStatus: vi.fn(),
    };
    const service = createOriaCoreRuntimeService(supervisor, undefined, undefined, root);
    const target = { profile: 'work', provider: 'anthropic' };
    await service.saveModelProviderKey({ ...target, apiKey: 'updated-key' });
    await service.disconnectModelProvider(target);
    expect(supervisor.request.mock.calls).toEqual([
      ['model.save_key', { ...target, vault_backed: true, api_key: 'updated-key' }],
      ['model.disconnect', { ...target, vault_backed: true }],
    ]);
  });

  it('reads the active bot provider from the vault before the env file', async () => {
    const { app } = await import('electron');
    const { resolveOriaCoreProvider } =
      await import('../../electron/modules/cli-agent-bot/oria-core-provider');
    vi.spyOn(app, 'getPath').mockReturnValue(root);
    vi.stubEnv('ORIA_ENGINE_HOME', root);
    try {
      writeFileSync(join(root, '.env'), 'OPENAI_API_KEY=file-key');
      vi.spyOn(profileSecretVault, 'isAvailable').mockReturnValue(true);
      const read = vi
        .spyOn(profileSecretVault, 'getProfileSecrets')
        .mockReturnValue({ OPENAI_API_KEY: 'vault-key' });
      expect((await resolveOriaCoreProvider('openai'))?.apiKey).toBe('vault-key');
      expect(read).toHaveBeenCalledWith(root, 'default');
      expect((await resolveOriaCoreProvider('openai', null))?.apiKey).toBe('vault-key');
      expect(read).toHaveBeenLastCalledWith(root, 'default');
      read.mockReturnValueOnce({ OPENAI_API_KEY: 'named-vault-key' });
      expect((await resolveOriaCoreProvider('openai', 'research'))?.apiKey).toBe('named-vault-key');
      expect(read).toHaveBeenLastCalledWith(root, 'research');
      read.mockReturnValueOnce({});
      expect(await resolveOriaCoreProvider('openai', 'missing')).toBeUndefined();
      expect(read).toHaveBeenLastCalledWith(root, 'missing');
      const config = join(root, 'config.yaml');
      writeFileSync(config, 'model:\n  provider: openai\n  key_env: PINNED_KEY\n');
      read.mockReturnValue({ OPENAI_API_KEY: 'vault-key', PINNED_KEY: 'pinned-key' });
      expect((await resolveOriaCoreProvider('openai'))?.apiKey).toBe('pinned-key');
      rmSync(config);
      read.mockReturnValue({});
      expect((await resolveOriaCoreProvider('openai'))?.apiKey).toBe('file-key');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('answers a sessionless profile request only on the private live connection', () => {
    const frames: string[] = [];
    const client = new OriaCoreJsonRpcClient({ writeLine: (line) => frames.push(line) });
    const supervisor = {
      start: vi.fn(),
      stop: vi.fn(),
      request: vi.fn(),
      getStatus: vi.fn(),
      onGatewayEvent: vi.fn(),
      onStatus: vi.fn(),
      onServerRequest: client.onServerRequest.bind(client),
    };
    vi.spyOn(profileSecretVault, 'isAvailable').mockReturnValue(true);
    const read = vi
      .spyOn(profileSecretVault, 'getProfileSecrets')
      .mockReturnValue({ DEMO_TOKEN: 'test-secret' });
    createOriaCoreRuntimeService(supervisor, undefined, undefined, root);
    const request = {
      jsonrpc: '2.0',
      id: 'srq-000000000001',
      method: 'oria.vault.profile_secrets',
      params: { profile: 'work' },
    };
    client.acceptMessage(JSON.stringify(request));
    expect(JSON.parse(frames[0]).result).toEqual({ secrets: { DEMO_TOKEN: 'test-secret' } });
    expect(read).toHaveBeenCalledWith(root, 'work');
    client.replayServerRequests('s1', [
      { ...request, params: { session_id: 's1', profile: 'work' } },
    ]);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
