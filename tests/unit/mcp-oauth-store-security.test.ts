import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const oauthHarness = vi.hoisted(() => ({ userData: '', available: true }));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => oauthHarness.userData) },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => oauthHarness.available),
    encryptStringAsync: vi.fn(async (value: string) => Buffer.from(value)),
    decryptStringAsync: vi.fn(async (value: Buffer) => ({
      result: value.toString('utf8'),
      shouldReEncrypt: false,
    })),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
  },
  shell: { openExternal: vi.fn() },
}));

const temporaryRoots: string[] = [];

describe('MCP OAuth manager storage boundary', () => {
  afterEach(() => {
    for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
    oauthHarness.available = true;
    vi.resetModules();
  });

  it('truthfully reports that clearing an absent encrypted record deletes nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-oauth-'));
    temporaryRoots.push(root);
    oauthHarness.userData = root;
    const { mcpOAuthManager } = await import('@electron/modules/mcp/oauth-manager');

    await expect(
      mcpOAuthManager.clearServerAuth('11111111-1111-4111-8111-111111111111')
    ).resolves.toEqual({
      localDeleted: false,
      remoteRevoked: false,
    });
    expect(readdirSync(root)).toEqual([]);
  });

  it('fails closed before discovery or browser opening when async secure storage is unavailable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-oauth-disabled-'));
    temporaryRoots.push(root);
    oauthHarness.userData = root;
    oauthHarness.available = false;
    const { mcpOAuthManager } = await import('@electron/modules/mcp/oauth-manager');
    const { shell } = await import('electron');

    await expect(
      mcpOAuthManager.startOAuthFlow(
        'remote',
        'https://example.test/mcp',
        '11111111-1111-4111-8111-111111111111',
        async () => undefined
      )
    ).rejects.toThrow(/secure credential storage is unavailable/i);
    expect(shell.openExternal).not.toHaveBeenCalled();
    expect(readdirSync(root)).toEqual([]);
  });
});
