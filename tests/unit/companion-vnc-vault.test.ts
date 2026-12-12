import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCompanionVncVault } from '../../electron/modules/sandbox/companion-vnc-vault';

describe('companion VNC vault', () => {
  let dir: string;
  let storagePath: string;
  const encryptionKey = randomBytes(32);
  const crypto = {
    isEncryptionAvailable: () => true,
    encryptString(password: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    decryptString(bytes: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
        'utf8'
      );
    },
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oria-vnc-vault-'));
    storagePath = join(dir, 'companion-vnc-vault.json');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes owner-only ciphertext that a new vault instance can decrypt', () => {
    const vault = createCompanionVncVault({ storagePath, crypto });
    expect(vault.set('desk', 'private password')).toBe(true);
    const contents = readFileSync(storagePath, 'utf8');
    expect(contents).not.toContain('private password');
    expect(crypto.decryptString(Buffer.from(JSON.parse(contents).desk, 'base64'))).toBe(
      'private password'
    );
    if (process.platform !== 'win32') expect(statSync(storagePath).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['companion-vnc-vault.json']);
    expect(createCompanionVncVault({ storagePath, crypto }).get('desk')).toBe('private password');
  });

  it('keeps passwords in memory when encryption is unavailable', () => {
    const vault = createCompanionVncVault({
      storagePath,
      crypto: { ...crypto, isEncryptionAvailable: () => false },
    });
    expect(vault.set('desk', 'temporary')).toBe(false);
    expect(vault.get('desk')).toBe('temporary');
    expect(existsSync(storagePath)).toBe(false);
    vault.delete('desk');
    expect(vault.get('desk')).toBeUndefined();
  });

  it('removes a saved entry even when the keychain is unavailable', () => {
    const vault = createCompanionVncVault({ storagePath, crypto });
    expect(vault.set('desk', 'private')).toBe(true);
    expect(vault.set('other', 'keep')).toBe(true);
    createCompanionVncVault({
      storagePath,
      crypto: { ...crypto, isEncryptionAvailable: () => false },
    }).delete('desk');
    expect(vault.get('desk')).toBeUndefined();
    expect(vault.get('other')).toBe('keep');
  });

  it('keeps the existing encrypted record if encrypting a replacement fails', () => {
    const vault = createCompanionVncVault({ storagePath, crypto });
    expect(vault.set('desk', 'original')).toBe(true);
    const failingVault = createCompanionVncVault({
      storagePath,
      crypto: {
        ...crypto,
        encryptString() {
          throw new Error('Keychain unavailable');
        },
      },
    });
    expect(failingVault.set('desk', 'replacement')).toBe(false);
    expect(failingVault.get('desk')).toBe('replacement');
    expect(vault.get('desk')).toBe('original');
  });
});
