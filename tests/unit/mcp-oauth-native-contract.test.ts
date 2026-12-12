import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { OAuthVault, type OAuthVaultRecord } from '../../electron/modules/mcp/oauth-vault';
import {
  canonicalizeOAuthResource,
  constantTimeStateMatches,
  NativeOAuthClientProvider,
  validateOAuthIssuer,
} from '../../electron/modules/mcp/oauth-provider';

const record = (credentialRef = '5f1c7a50-fb0c-4f70-b178-8a71971a89cd'): OAuthVaultRecord => ({
  version: 1,
  credentialRef,
  resource: 'https://mcp.example.test/mcp',
  issuers: {},
  updatedAt: '2026-07-30T00:00:00.000Z',
});

describe('native MCP OAuth vault and binding', () => {
  it('writes only versioned ciphertext with 0600 POSIX mode where supported and rotates it on read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-oauth-vault-'));
    let counter = 0;
    const crypto = {
      isAsyncEncryptionAvailable: vi.fn(async () => true),
      encryptStringAsync: vi.fn(async (value: string) =>
        Buffer.from(`cipher-${++counter}:${Buffer.from(value).toString('base64')}`)
      ),
      decryptStringAsync: vi.fn(async (value: Buffer) => ({
        result: Buffer.from(value.toString().split(':')[1]!, 'base64').toString(),
        shouldReEncrypt: true,
      })),
      getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret' as const),
    };
    const path = join(root, 'oauth.json');
    const vault = new OAuthVault({ path, crypto, platform: 'darwin' });
    await vault.write(record());
    const first = await readFile(path, 'utf8');
    expect(first).not.toContain('mcp.example.test');
    expect(JSON.parse(first)).toMatchObject({ version: 1 });
    const vaultStat = await stat(path);
    expect(vaultStat.isFile()).toBe(true);
    if (process.platform !== 'win32') {
      expect(vaultStat.mode & 0o777).toBe(0o600);
    }

    expect(await vault.read(record().credentialRef)).toEqual(record());
    expect(await readFile(path, 'utf8')).not.toBe(first);
  });

  it.each([
    { available: false, platform: 'darwin', backend: 'unknown' },
    { available: true, platform: 'linux', backend: 'basic_text' },
    { available: true, platform: 'linux', backend: 'unknown' },
  ])('fails closed with unavailable or weak storage: %o', async (testCase) => {
    const vault = new OAuthVault({
      path: join(await mkdtemp(join(tmpdir(), 'newcc-oauth-weak-')), 'oauth.json'),
      platform: testCase.platform,
      crypto: {
        isAsyncEncryptionAvailable: async () => testCase.available,
        encryptStringAsync: async () => Buffer.from('cipher'),
        decryptStringAsync: async () => ({ result: '{}', shouldReEncrypt: false }),
        getSelectedStorageBackend: () => testCase.backend,
      },
    });
    await expect(vault.write(record())).rejects.toThrow(
      /secure credential storage is unavailable/i
    );
  });

  it('binds canonical resource and validates HTTPS or loopback issuers', () => {
    expect(canonicalizeOAuthResource('https://mcp.example.test/mcp?tenant=1#x')).toBe(
      'https://mcp.example.test/mcp?tenant=1'
    );
    expect(validateOAuthIssuer('https://auth.example.test')).toBe('https://auth.example.test');
    expect(validateOAuthIssuer('http://127.0.0.1:3210')).toBe('http://127.0.0.1:3210');
    expect(() => validateOAuthIssuer('http://evil.example.test')).toThrow(/secure/i);
  });

  it('compares state in constant time without accepting missing or length-mismatched input', () => {
    expect(constantTimeStateMatches('expected-state', 'expected-state')).toBe(true);
    expect(constantTimeStateMatches('expected-state', undefined)).toBe(false);
    expect(constantTimeStateMatches('expected-state', 'expected-stat')).toBe(false);
    expect(constantTimeStateMatches('expected-state', 'wrong---state')).toBe(false);
  });

  it('rejects a symlinked vault instead of following it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-oauth-symlink-'));
    const target = join(root, 'target.json');
    const path = join(root, 'vault.json');
    await writeFile(target, JSON.stringify({ version: 1, records: {} }));
    await symlink(target, path);
    const vault = new OAuthVault({
      path,
      platform: 'darwin',
      crypto: {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (value) => Buffer.from(value),
        decryptStringAsync: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      },
    });
    await expect(vault.read('ref')).rejects.toThrow(/unsafe/i);
  });

  it('uses no-follow file descriptors for vault I/O instead of path read/chmod sequences', () => {
    const source = readFileSync(join(process.cwd(), 'electron/modules/mcp/oauth-vault.ts'), 'utf8');
    expect(source).toContain('O_NOFOLLOW');
    expect(source).toMatch(/\.stat\(\)/);
    expect(source).toMatch(/\.readFile\(/);
    expect(source).toMatch(/\.writeFile\(/);
    expect(source).toMatch(/\.sync\(\)/);
    expect(source).not.toContain('chmod(this.path');
  });

  it('fails closed when validated discovery changes issuer under an existing credential reference', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'newcc-oauth-issuer-')), 'vault.json');
    const vault = new OAuthVault({
      path,
      platform: 'darwin',
      crypto: {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async (value) => Buffer.from(value),
        decryptStringAsync: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      },
    });
    const bound = record();
    bound.activeIssuer = 'https://auth-one.example.test/';
    bound.issuers[bound.activeIssuer] = {};
    await vault.write(bound);
    const provider = new NativeOAuthClientProvider({
      credentialRef: bound.credentialRef,
      resource: bound.resource,
      redirectUrl: 'http://127.0.0.1:1234/callback',
      vault,
      onAuthorization: async () => undefined,
    });
    await expect(
      provider.saveDiscoveryState({
        authorizationServerUrl: 'https://auth-two.example.test/',
        authorizationServerMetadata: { issuer: 'https://auth-two.example.test/' },
      })
    ).rejects.toThrow(/issuer binding changed/i);
  });
});
