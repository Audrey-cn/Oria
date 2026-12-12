import { chmod, lstat, mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OAuthVault, type OAuthVaultRecord } from '../../electron/modules/mcp/oauth-vault';

function vaultAt(path: string): OAuthVault {
  return new OAuthVault({
    path,
    platform: process.platform,
    crypto: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) => Buffer.from(value),
      decryptStringAsync: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      getSelectedStorageBackend: () => 'gnome_libsecret',
    },
  });
}

function record(credentialRef: string): OAuthVaultRecord {
  return {
    version: 1,
    credentialRef,
    resource: 'https://mcp.example.test/mcp',
    issuers: {},
    updatedAt: new Date().toISOString(),
  };
}

const temporaryRoots: string[] = [];

describe.runIf(process.platform !== 'win32')('OAuth vault Unix filesystem boundary', () => {
  afterEach(async () => {
    await Promise.all(
      temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
    );
  });

  it.each([0o777, 0o720, 0o702])(
    'rejects a vault directory with group/world write permission %s',
    async (mode) => {
      const root = await mkdtemp(join(tmpdir(), 'newcc-oauth-vault-dir-'));
      temporaryRoots.push(root);
      await chmod(root, mode);
      const vault = vaultAt(join(root, 'vault.json'));

      await expect(vault.write(record('directory-mode-ref'))).rejects.toThrow(
        /directory.*permission|directory.*unsafe/i
      );
    }
  );

  it.each([0o644, 0o640, 0o604])('rejects an existing vault file with mode %s', async (mode) => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-oauth-vault-file-'));
    temporaryRoots.push(root);
    const path = join(root, 'vault.json');
    const vault = vaultAt(path);
    await vault.write(record('file-mode-ref'));
    await chmod(path, mode);

    await expect(vault.read('file-mode-ref')).rejects.toThrow(/file.*permission|file.*unsafe/i);
  });

  it('rejects a directory path replaced by a symlink without touching the original vault', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-oauth-vault-swap-'));
    temporaryRoots.push(root);
    const secureDirectory = join(root, 'secure');
    const movedDirectory = join(root, 'secure-original');
    const attackerDirectory = join(root, 'attacker');
    await mkdir(secureDirectory, { mode: 0o700 });
    await mkdir(attackerDirectory, { mode: 0o700 });
    const path = join(secureDirectory, 'vault.json');
    const vault = vaultAt(path);
    await vault.write(record('identity-ref'));

    await rename(secureDirectory, movedDirectory);
    await symlink(attackerDirectory, secureDirectory, 'dir');

    await expect(vault.read('identity-ref')).rejects.toThrow(/directory.*unsafe/i);
    expect((await lstat(join(movedDirectory, 'vault.json'))).isFile()).toBe(true);
  });
});
