import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SecretVaultCrypto } from '../../electron/modules/secret-vault/service';
import { VaultOutputStreams } from '../../electron/modules/oria-engine/vault-output-streams';
import { redactVaultOutput } from '../../electron/modules/oria-engine/vault-output';
import { registerSecretVaultIpc } from '../../electron/modules/secret-vault/ipc';
import { createSecretVaultApi } from '../../electron/preload-api/secret-vault';
import {
  createSecretVaultService,
  getSecretVaultService,
  redactVaultSecrets,
  resolveAuthorizedSecretsForExecution,
} from '../../electron/modules/secret-vault';

const bridge = vi.hoisted(() => ({
  handle: vi.fn(),
  once: vi.fn(),
  getPath: vi.fn(),
  sender: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: bridge.handle },
  app: { once: bridge.once, getPath: bridge.getPath },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (input: string) => Buffer.from(input).reverse(),
    decryptString: (input: Buffer) => Buffer.from(input).reverse().toString(),
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: bridge.sender },
}));

const crypto: SecretVaultCrypto = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  // A reversible, deterministic substitute for the OS keychain in isolated tests.
  encryptString: (value) => Buffer.from(value, 'utf8').reverse(),
  decryptString: (buffer) => Buffer.from(buffer).reverse().toString('utf8'),
};
const value = 'test-only-value-9a2f';
const globalSecret = { scope: 'global' as const, envVar: 'SERVICE_KEY', value, profile: 'writer' };
let root: string;
let path: string;
const open = (adapter = crypto) =>
  createSecretVaultService({ path, crypto: adapter, platform: 'linux' });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oria-secret-vault-'));
  path = join(root, 'secret-vault.json');
  vi.clearAllMocks();
  bridge.getPath.mockReturnValue(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('SecretVaultService', () => {
  it('persists ciphertext atomically in a private file and returns only metadata through every renderer read', () => {
    const vault = open();
    const receipt = vault.storeSecret(globalSecret);
    expect(receipt).toEqual({
      envVar: 'SERVICE_KEY',
      scope: 'global',
      maskedHint: '••••9a2f',
      projectPath: null,
      trustedBots: ['writer'],
      autoTrustAllBots: false,
      updatedAt: expect.any(String),
    });
    const disk = readFileSync(path, 'utf8');
    expect(disk).not.toContain(value);
    expect(JSON.parse(disk).entries[0].encryptedValue).toBe(
      crypto.encryptString(value).toString('base64')
    );
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(root)).toEqual(['secret-vault.json']);
    const restarted = open();
    expect(restarted.lookupSecret({ envVar: 'SERVICE_KEY', profile: 'reader' })).toEqual({
      found: true,
      summary: receipt,
      alreadyAuthorized: false,
    });
    const grant = restarted.authorizeBot({ envVar: 'SERVICE_KEY', profile: 'reader' });
    expect(grant.trustedBots).toEqual(['writer', 'reader']);
    expect(restarted.listSecrets()).toEqual([grant]);
    expect(JSON.stringify(grant)).not.toContain(value);
    expect(grant).not.toHaveProperty('encryptedValue');
    // A receipt is a detached copy even when service methods are used in the main process.
    grant.trustedBots.push('outsider');
    expect(restarted.resolveAuthorizedSecretsForExecution({ profile: 'outsider' })).toEqual({});
    expect(open().resolveAuthorizedSecretsForExecution({ profile: 'reader' })).toEqual({
      SERVICE_KEY: value,
    });
    restarted.revokeSecret({ envVar: 'SERVICE_KEY' });
    expect(restarted.resolveAuthorizedSecretsForExecution({ profile: 'reader' })).toEqual({});
    expect(open().listSecrets()).toEqual([]);
  });

  it('keeps session-only values out of the filesystem even during later disk writes and clears them at quit', () => {
    const vault = open();
    const local = {
      envVar: 'TRANSIENT',
      value: 'memory_only_1122',
      scope: 'session' as const,
      profile: null,
    };
    expect(vault.storeSecret(local).trustedBots).toEqual(['default']);
    vault.authorizeBot({ envVar: 'TRANSIENT', profile: 'reader' });
    expect(existsSync(path)).toBe(false);
    expect(vault.resolveAuthorizedSecretsForExecution({})).toEqual({ TRANSIENT: local.value });
    expect(vault.lookupSecret({ envVar: 'TRANSIENT', profile: 'default' }).alreadyAuthorized).toBe(
      true
    );
    vault.storeSecret(globalSecret);
    const disk = readFileSync(path, 'utf8');
    expect(disk).not.toContain('TRANSIENT');
    expect(disk).not.toContain(local.value);
    expect(open().lookupSecret({ envVar: 'TRANSIENT' }).found).toBe(false);
    expect(vault.redactVaultSecrets(local.value)).toBe('[REDACTED:TRANSIENT]');
    vault.clearSessionSecrets();
    expect(vault.listSecrets().map((entry) => entry.envVar)).toEqual(['SERVICE_KEY']);
    expect(vault.resolveAuthorizedSecretsForExecution({})).toEqual({});
    expect(vault.redactVaultSecrets(local.value)).toBe(local.value);
  });

  it('requires the matching project for visibility, authorization, revocation, and resolution', () => {
    const vault = open();
    const envVar = 'DEPLOY_TOKEN';
    vault.storeSecret({
      scope: 'project',
      envVar,
      value: 'alpha_secret',
      projectPath: '/alpha',
      profile: 'owner',
    });
    vault.storeSecret({
      scope: 'project',
      envVar,
      value: 'beta_secret',
      projectPath: '/beta',
      profile: 'other',
    });
    for (const projectPath of [null, '/other', '/alpha/subproject']) {
      expect(vault.lookupSecret({ envVar, projectPath, profile: 'owner' })).toEqual({
        found: false,
        alreadyAuthorized: false,
        summary: null,
      });
      expect(() => vault.authorizeBot({ envVar, profile: 'reader', projectPath })).toThrow(
        /not found/
      );
      expect(vault.resolveAuthorizedSecretsForExecution({ profile: 'owner', projectPath })).toEqual(
        {}
      );
    }
    expect(
      vault.authorizeBot({ envVar, profile: 'reader', projectPath: '/alpha' }).trustedBots
    ).toEqual(['owner', 'reader']);
    expect(
      vault.resolveAuthorizedSecretsForExecution({ profile: 'reader', projectPath: '/alpha' })
    ).toEqual({ [envVar]: 'alpha_secret' });
    expect(
      vault.resolveAuthorizedSecretsForExecution({ profile: 'reader', projectPath: '/beta' })
    ).toEqual({});
    vault.revokeSecret({ envVar, projectPath: '/alpha', scope: 'project' });
    expect(
      open().resolveAuthorizedSecretsForExecution({ profile: 'other', projectPath: '/beta' })
    ).toEqual({ [envVar]: 'beta_secret' });
  });

  it('revokes every scope of a variable when only its name is supplied', () => {
    const vault = open();
    for (const projectPath of ['/one', '/two'])
      vault.storeSecret({ ...globalSecret, scope: 'project', projectPath });
    vault.storeSecret({ ...globalSecret, scope: 'session' });
    vault.storeSecret(globalSecret);
    vault.revokeSecret({ envVar: globalSecret.envVar });
    expect(vault.listSecrets()).toEqual([]);
    expect(open().listSecrets()).toEqual([]);
  });

  it('grants wildcard access explicitly for global scope and never falls through a narrower same-name entry', () => {
    const vault = open();
    const { envVar } = globalSecret;
    vault.storeSecret(globalSecret);
    vault.authorizeBot({ envVar, profile: 'reader', autoTrustAllBots: true });
    expect(vault.lookupSecret({ envVar, profile: 'third' }).alreadyAuthorized).toBe(true);
    vault.storeSecret({
      ...globalSecret,
      scope: 'project',
      projectPath: '/here',
      value: 'project_private',
    });
    expect(
      vault.resolveAuthorizedSecretsForExecution({ profile: 'third', projectPath: '/here' })
    ).toEqual({});
    expect(
      vault.resolveAuthorizedSecretsForExecution({ profile: 'third', projectPath: '/elsewhere' })
    ).toEqual({ [envVar]: value });
    expect(() =>
      vault.authorizeBot({
        envVar,
        profile: 'reader',
        projectPath: '/here',
        autoTrustAllBots: true,
      })
    ).toThrow(/global scope/);
    vault.authorizeBot({ envVar, scope: 'global', profile: 'reader', autoTrustAllBots: false });
    expect(vault.resolveAuthorizedSecretsForExecution({ profile: 'third' })).toEqual({});
    vault.storeSecret({ ...globalSecret, autoTrustAllBots: true });
    expect(open().lookupSecret({ envVar, profile: 'other' }).alreadyAuthorized).toBe(true);
  });

  it('rejects invalid requests and withholds hints for values shorter than eight characters', () => {
    const vault = open();
    for (const envVar of ['service', '_A', 'A-B', 'A'.repeat(129), 'A\nXYZ', '']) {
      expect(() => vault.storeSecret({ ...globalSecret, envVar })).toThrow(/Invalid vault request/);
      expect(() => vault.lookupSecret({ envVar })).toThrow(/Invalid vault request/);
      expect(() => vault.revokeSecret({ envVar })).toThrow(/Invalid vault request/);
    }
    for (const profile of ['*', ' ', 'writer\0'])
      expect(() => vault.resolveAuthorizedSecretsForExecution({ profile })).toThrow(/Invalid/);
    expect(() => vault.storeSecret({ ...globalSecret, scope: 'project' })).toThrow(/project path/);
    expect(() =>
      vault.storeSecret({ ...globalSecret, scope: 'session', autoTrustAllBots: true })
    ).toThrow(/global scope/);
    expect(() => vault.storeSecret({ ...globalSecret, neverEchoSecret: value } as never)).toThrow(
      /^Invalid vault request\.$/
    );
    expect(vault.storeSecret({ ...globalSecret, value: '1234567' }).maskedHint).toBe('••••••••');
    expect(vault.storeSecret({ ...globalSecret, value: '12345678' }).maskedHint).toBe('••••5678');
    expect(vault.storeSecret({ ...globalSecret, value: '🙂'.repeat(4) }).maskedHint).toBe(
      '••••••••'
    );
    expect(vault.storeSecret({ ...globalSecret, value: 'test' + '🙂'.repeat(4) }).maskedHint).toBe(
      '••••' + '🙂'.repeat(4)
    );
    expect(open().listSecrets()[0].maskedHint).toBe('••••' + '🙂'.repeat(4));
  });

  it('redacts all sufficiently long saved values, including overlapping prefixes and cross-chunk matches', () => {
    const vault = open();
    for (const [envVar, secret] of [
      ['SHORT', 'abcde'],
      ['SIX', 'abcde+'],
      ['LONG', 'abcde+.long'],
      ['ODD', 'я🙂$^[]'],
    ]) {
      vault.storeSecret({ envVar, value: secret, scope: 'global' });
    }
    const source = 'abcde;abcde+.long/abcde+;я🙂$^[]/abcde';
    const expected = 'abcde;[REDACTED:LONG]/[REDACTED:SIX];[REDACTED:ODD]/abcde';
    const restarted = open();
    expect(restarted.redactVaultSecrets(source)).toBe(expected);
    for (let split = 0; split <= source.length; split++) {
      const stream = restarted.createStreamRedactor();
      expect(
        stream.push(source.slice(0, split)) + stream.push(source.slice(split)) + stream.flush()
      ).toBe(expected);
    }
    const stream = restarted.createStreamRedactor();
    expect(stream.push('out: abcde')).toBe('out: ');
    restarted.revokeSecret({ envVar: 'LONG' });
    expect(stream.push('+.long') + stream.flush()).toBe('[REDACTED:LONG]');
  });

  it('updates active streams on later saves and rotation, preserving in-flight revocations', () => {
    const vault = open();
    const stdout = vault.createStreamRedactor();
    const stderr = vault.createStreamRedactor();
    expect(stdout.push('start ')).toBe('start ');
    vault.storeSecret(globalSecret);
    expect(stdout.push(value.slice(0, 9))).toBe('');
    vault.storeSecret({ ...globalSecret, value: 'rotated_$value' });
    expect(stderr.push('rotated_')).toBe('');
    vault.revokeSecret({ envVar: globalSecret.envVar });
    expect(stdout.push(value.slice(9)) + stdout.flush()).toBe('[REDACTED:SERVICE_KEY]');
    expect(stderr.push('$value') + stderr.flush()).toBe('[REDACTED:SERVICE_KEY]');
    expect(vault.redactVaultSecrets(value + '/rotated_$value')).toBe(value + '/rotated_$value');
  });

  it('checks the keychain again for a warmed vault and active stream, then recovers after unlocking', () => {
    let available = true;
    let decryptable = true;
    const decryptString = vi.fn((input: Buffer) => {
      if (!decryptable) throw new Error(value);
      return crypto.decryptString(input);
    });
    const vault = open({ ...crypto, isEncryptionAvailable: () => available, decryptString });
    vault.storeSecret(globalSecret);
    vault.storeSecret({
      ...globalSecret,
      envVar: 'OTHER_KEY',
      value: 'different-key',
      scope: 'session',
    });
    const stream = vault.createStreamRedactor();
    expect(vault.redactVaultSecrets(value)).toBe('[REDACTED:SERVICE_KEY]');
    decryptString.mockClear();
    expect(vault.redactVaultSecrets('ordinary diagnostic')).toBe('ordinary diagnostic');
    expect(decryptString).toHaveBeenCalledTimes(1);
    expect(stream.push('prefix test-only-')).toBe('prefix ');
    available = false;
    expect(() => vault.redactVaultSecrets(value)).toThrow(
      /^Secure credential storage is unavailable\.$/
    );
    expect(() => vault.resolveAuthorizedSecretsForExecution({ profile: 'writer' })).toThrow(
      /unavailable/
    );
    expect(stream.push(value)).toBe('[REDACTED]');
    available = true;
    decryptable = false;
    expect(() => vault.redactVaultSecrets(value)).toThrow(
      /^Secure credential storage is unavailable\.$/
    );
    expect(stream.push('different-key')).toBe('[REDACTED]');
    decryptable = true;
    expect(stream.push('restored ' + value) + stream.flush()).toBe(
      'restored [REDACTED:SERVICE_KEY]'
    );
    expect(vault.redactVaultSecrets('different-key')).toBe('[REDACTED:OTHER_KEY]');
  });

  it('provides named trusted-execution and redaction helpers backed by the main singleton', () => {
    const vault = getSecretVaultService();
    vault.storeSecret({ ...globalSecret, scope: 'session' });
    try {
      expect(resolveAuthorizedSecretsForExecution({ profile: 'writer' })).toEqual({
        SERVICE_KEY: value,
      });
      expect(redactVaultSecrets(value)).toBe('[REDACTED:SERVICE_KEY]');
    } finally {
      vault.clearSessionSecrets();
    }
  });

  it('prevents an outdated receipt from granting or revoking a replacement made in the same millisecond', () => {
    const vault = open();
    const timer = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try {
      const before = vault.storeSecret(globalSecret);
      const current = vault.storeSecret({ ...globalSecret, value: 'replacement_value' });
      const target = { envVar: before.envVar, expectedUpdatedAt: before.updatedAt };
      expect(current.updatedAt).not.toBe(before.updatedAt);
      expect(() => vault.revokeSecret(target)).toThrow(/has changed/);
      expect(() => vault.authorizeBot({ ...target, profile: 'other' })).toThrow(/has changed/);
      expect(vault.resolveAuthorizedSecretsForExecution({ profile: 'other' })).toEqual({});
      expect(vault.resolveAuthorizedSecretsForExecution({ profile: 'writer' })).toEqual({
        SERVICE_KEY: 'replacement_value',
      });
      vault.revokeSecret({ ...target, expectedUpdatedAt: current.updatedAt });
      expect(open().listSecrets()).toEqual([]);
    } finally {
      timer.mockRestore();
    }
  });

  it('fails closed on unavailable, weak, unknown, and failing encryption without leaking adapter errors', () => {
    const adapters = [
      { ...crypto, isEncryptionAvailable: () => false },
      { ...crypto, getSelectedStorageBackend: () => 'basic_text' },
      { ...crypto, getSelectedStorageBackend: () => 'unknown' },
      { ...crypto, getSelectedStorageBackend: () => 'unrecognized_backend' },
      { ...crypto, getSelectedStorageBackend: undefined },
      {
        ...crypto,
        encryptString: () => {
          throw new Error(value);
        },
      },
    ];
    for (const adapter of adapters) {
      const vault = open(adapter);
      expect(() => vault.storeSecret(globalSecret)).toThrow(
        /^Secure credential storage is unavailable\.$/
      );
      expect(vault.listSecrets()).toEqual([]);
      expect(existsSync(path)).toBe(false);
      expect(() => vault.storeSecret({ ...globalSecret, scope: 'session' })).toThrow(/unavailable/);
      expect(vault.listSecrets()).toEqual([]);
    }
    open().storeSecret(globalSecret);
    const locked = open({ ...crypto, isEncryptionAvailable: () => false });
    expect(() =>
      locked.authorizeBot({ envVar: globalSecret.envVar, profile: 'new-reader' })
    ).toThrow(/unavailable/);
    expect(() => locked.lookupSecret({ envVar: globalSecret.envVar })).toThrow(/unavailable/);
    expect(open().resolveAuthorizedSecretsForExecution({ profile: 'new-reader' })).toEqual({});
    const damaged = open({
      ...crypto,
      decryptString: () => {
        throw new Error(value);
      },
    });
    expect(() => damaged.resolveAuthorizedSecretsForExecution({ profile: 'writer' })).toThrow(
      /^Secure credential storage is unavailable\.$/
    );
    expect(() => damaged.redactVaultSecrets(value)).toThrow(
      /^Secure credential storage is unavailable\.$/
    );
  });

  it('preserves the prior state when a file is damaged or a replacement fails', () => {
    writeFileSync(path, value, { mode: 0o600 });
    expect(() => open().storeSecret(globalSecret)).toThrow(
      /^Unable to read the credential vault\.$/
    );
    expect(readFileSync(path, 'utf8')).toBe(value);
    rmSync(path);
    const vault = open();
    vault.storeSecret(globalSecret);
    if (process.platform !== 'win32') {
      chmodSync(path, 0o644);
      expect(() => open().listSecrets()).toThrow(/Unable to read/);
      chmodSync(path, 0o600);
    }
    renameSync(path, join(root, 'original'));
    mkdirSync(path);
    expect(() => vault.authorizeBot({ envVar: globalSecret.envVar, profile: 'stranger' })).toThrow(
      /Unable to save/
    );
    expect(vault.resolveAuthorizedSecretsForExecution({ profile: 'stranger' })).toEqual({});
    expect(readdirSync(root).sort()).toEqual(['original', 'secret-vault.json']);
  });

  it('exposes only five metadata operations to the registered main frame and empties session secrets on quit', async () => {
    registerSecretVaultIpc();
    const handlers = new Map(bridge.handle.mock.calls.map(([name, handler]) => [name, handler]));
    const frame = {};
    const sender = { id: 9, isDestroyed: () => false, mainFrame: frame };
    const event = { sender, senderFrame: frame };
    for (const handler of handlers.values()) {
      for (const type of ['thread', 'computer', undefined]) {
        bridge.sender.mockReturnValue(type && { type });
        expect(() => handler(event, globalSecret)).toThrow('Main window access required.');
      }
      bridge.sender.mockReturnValue({ type: 'main' });
      expect(() => handler({ ...event, senderFrame: {} }, globalSecret)).toThrow(
        'Main window access required.'
      );
      expect(() =>
        handler({ ...event, sender: { ...sender, isDestroyed: () => true } }, globalSecret)
      ).toThrow('Main window access required.');
    }
    const api = createSecretVaultApi({
      invoke: async (channel: string, ...args: unknown[]) => handlers.get(channel)(event, ...args),
    } as never);
    expect(Object.keys(api).sort()).toEqual([
      'authorizeBot',
      'listSecrets',
      'lookupSecret',
      'revokeSecret',
      'storeSecret',
    ]);
    const secret = await api.storeSecret({ ...globalSecret, scope: 'session' });
    expect((await api.lookupSecret({ envVar: secret.envVar })).summary).toEqual(secret);
    expect(await api.listSecrets()).toEqual([secret]);
    await api.authorizeBot({ envVar: secret.envVar, profile: 'reader' });
    await api.revokeSecret({ envVar: secret.envVar });
    expect(await api.listSecrets()).toEqual([]);
    await api.storeSecret({ ...globalSecret, scope: 'session' });
    bridge.once.mock.calls.find(([name]) => name === 'will-quit')![1]();
    expect(getSecretVaultService().listSecrets()).toEqual([]);
  });
});

it('preserves per-execution redaction across revocation, detached output and stream release', () => {
  const vault = open();
  vault.storeSecret(globalSecret);
  const streams = new VaultOutputStreams();
  const lease = streams.capture('owner', vault.captureExecutionRedactors());
  vault.revokeSecret({ envVar: globalSecret.envVar });
  const create = () => vault.createStreamRedactor();
  expect(() => streams.open('other', create, lease)).toThrow();
  const { streamId } = streams.open('owner', create, lease);
  streams.release('owner', lease);
  expect(() => streams.open('owner', create, lease)).toThrow();
  expect(streams.read('owner', { streamId, text: 'use ' + value.slice(0, 8) }, false)).toEqual({
    output: 'use ',
  });
  expect(() => streams.read('other', { streamId, text: 'bad' }, false)).toThrow();
  expect(streams.read('owner', { streamId, text: value.slice(8) + ' ok' }, false)).toEqual({
    output: '[REDACTED:SERVICE_KEY] ok',
  });
  expect(streams.read('owner', { streamId }, true)).toEqual({ output: '' });
  expect(() => streams.read('owner', { streamId }, true)).toThrow();
});

it('scrubs embedded JSON and numeric output without exposing multiline or quoted credentials', () => {
  const vault = open();
  const quoted = 'test-"secret"\nfixture';
  vault.storeSecret({ ...globalSecret, value: quoted });
  vault.storeSecret({ ...globalSecret, envVar: 'DIGITS', value: '12345678' });
  const result = redactVaultOutput(
    { tool: JSON.stringify({ nested: quoted }), output: 12345678 },
    vault
  );
  expect(result).toEqual({
    tool: JSON.stringify({ nested: '[REDACTED:SERVICE_KEY]' }),
    output: '[REDACTED:DIGITS]',
  });
});
