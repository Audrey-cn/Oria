import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';

type VaultCrypto = Pick<
  typeof safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString'
> &
  Partial<Pick<typeof safeStorage, 'getSelectedStorageBackend'>>;

interface VaultOptions {
  storagePath?: string;
  crypto?: VaultCrypto;
}

function readEntries(path: string): Map<string, string> {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  const record: unknown = JSON.parse(contents);
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('Invalid companion VNC vault.');
  }
  return new Map(
    Object.entries(record).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(entry[1])
    )
  );
}

function writeEntries(path: string, entries: Map<string, string>): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Preserve the original write error.
    }
    throw error;
  }
}

export function createCompanionVncVault(options: VaultOptions = {}) {
  const memory = new Map<string, string>();
  const storagePath = () =>
    options.storagePath ?? join(app.getPath('userData'), 'companion-vnc-vault.json');

  function availableCrypto(): VaultCrypto | undefined {
    const crypto = options.crypto ?? safeStorage;
    if (!crypto?.isEncryptionAvailable()) return undefined;
    // Electron can report availability on Linux with a hardcoded encryption key.
    if (process.platform === 'linux') {
      const backend = crypto.getSelectedStorageBackend?.();
      if (backend === 'basic_text' || backend === 'unknown') return undefined;
    }
    return crypto;
  }

  return {
    get(key: string): string | undefined {
      const temporary = memory.get(key);
      if (temporary !== undefined) return temporary;
      try {
        const crypto = availableCrypto();
        if (!crypto) return undefined;
        const encoded = readEntries(storagePath()).get(key);
        return encoded === undefined
          ? undefined
          : crypto.decryptString(Buffer.from(encoded, 'base64'));
      } catch {
        return undefined;
      }
    },
    set(key: string, password: string): boolean {
      memory.set(key, password);
      try {
        const crypto = availableCrypto();
        if (!crypto) return false;
        const path = storagePath();
        const entries = readEntries(path);
        entries.set(key, crypto.encryptString(password).toString('base64'));
        writeEntries(path, entries);
        memory.delete(key);
        return true;
      } catch {
        return false;
      }
    },
    delete(key: string): void {
      memory.delete(key);
      try {
        const path = storagePath();
        const entries = readEntries(path);
        if (entries.delete(key)) writeEntries(path, entries);
      } catch {
        throw new Error('Could not remove the saved companion VNC credential.');
      }
    },
  };
}
