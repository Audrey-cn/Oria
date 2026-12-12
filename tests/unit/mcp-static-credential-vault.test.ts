import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OAuthVault,
  type McpStaticCredentialRecord,
  type OAuthVaultRecord,
} from '../../electron/modules/mcp/oauth-vault';

const temporaryRoots: string[] = [];

function vaultAt(path: string): OAuthVault {
  return new OAuthVault({
    path,
    platform: process.platform,
    crypto: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) =>
        Buffer.from(value).toString('base64').length
          ? Buffer.from(Buffer.from(value).toString('base64'))
          : Buffer.alloc(0),
      decryptStringAsync: async (value) => ({
        result: Buffer.from(value.toString(), 'base64').toString(),
        shouldReEncrypt: false,
      }),
      getSelectedStorageBackend: () => 'gnome_libsecret',
    },
  });
}

describe('MCP static credential vault', () => {
  afterEach(async () => {
    await Promise.all(
      temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
    );
  });

  it('coexists with legacy OAuth records without writing static secrets in plaintext', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-static-vault-'));
    temporaryRoots.push(root);
    const path = join(root, 'mcp-oauth-vault.json');
    const vault = vaultAt(path);
    const oauthRecord: OAuthVaultRecord = {
      version: 1,
      credentialRef: '11111111-1111-4111-8111-111111111111',
      resource: 'https://oauth.example.test/mcp',
      issuers: {},
      updatedAt: '2026-07-31T00:00:00.000Z',
    };
    const staticRecord: McpStaticCredentialRecord = {
      version: 1,
      kind: 'mcp-static',
      credentialRef: '22222222-2222-4222-8222-222222222222',
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'pat-super-secret' },
      headers: { Authorization: 'Bearer header-super-secret' },
      updatedAt: '2026-07-31T00:00:00.000Z',
    };

    await vault.write(oauthRecord);
    await vault.writeStaticCredentials(staticRecord);

    expect(await vault.read(oauthRecord.credentialRef)).toEqual(oauthRecord);
    expect(await vault.readStaticCredentials(staticRecord.credentialRef)).toEqual(staticRecord);
    const contents = await readFile(path, 'utf8');
    expect(contents).not.toContain('pat-super-secret');
    expect(contents).not.toContain('header-super-secret');
  });

  it('fails closed when a static credential reference points at an OAuth record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'newcc-static-kind-'));
    temporaryRoots.push(root);
    const vault = vaultAt(join(root, 'mcp-oauth-vault.json'));
    const credentialRef = '33333333-3333-4333-8333-333333333333';

    await vault.write({
      version: 1,
      credentialRef,
      resource: 'https://oauth.example.test/mcp',
      issuers: {},
      updatedAt: '2026-07-31T00:00:00.000Z',
    });

    await expect(vault.readStaticCredentials(credentialRef)).rejects.toThrow(/integrity|kind/i);
  });
});
