import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { safeStorage } from 'electron';
import type { SecretVaultCrypto, SecretVaultDependencies } from './service';

const secureLinuxBackends = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

const unavailable = () => new Error('Secure credential storage is unavailable.');

export function secureVaultStorage(options: SecretVaultDependencies): SecretVaultCrypto {
  try {
    const crypto = options.crypto ?? safeStorage;
    if (!crypto.isEncryptionAvailable()) throw unavailable();
    if ((options.platform ?? process.platform) === 'linux') {
      const backend = crypto.getSelectedStorageBackend?.();
      if (!backend || !secureLinuxBackends.has(backend)) throw unavailable();
    }
    return crypto;
  } catch {
    throw unavailable();
  }
}

export function readVaultFile(path: string): string | undefined {
  let fd: number | undefined;
  try {
    const original = lstatSync(path);
    if (!original.isFile()) throw new Error('Unsafe vault file.');
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    );
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      original.ino !== stat.ino ||
      original.dev !== stat.dev ||
      stat.nlink !== 1 ||
      (process.platform !== 'win32' &&
        ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.()))
    ) {
      throw new Error('Unsafe vault file.');
    }
    return readFileSync(fd, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT')
      throw new Error('Unable to read the credential vault.');
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function writeVaultFile(path: string, contents: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  let created = false;
  try {
    mkdirSync(dirname(path), { mode: 0o700, recursive: true });
    const fd = openSync(temporary, 'wx', 0o600);
    created = true;
    try {
      if (process.platform !== 'win32') fchmodSync(fd, 0o600);
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
    created = false;
  } catch {
    throw new Error('Unable to save the credential vault.');
  } finally {
    if (created) rmSync(temporary, { force: true });
  }
}
