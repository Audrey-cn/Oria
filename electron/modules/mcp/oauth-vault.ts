import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { app, safeStorage } from 'electron';
import type {
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from '@modelcontextprotocol/client';

export interface OAuthIssuerCredentials {
  client?: StoredOAuthClientInformation;
  tokens?: StoredOAuthTokens;
  tokenSavedAt?: string;
}

export interface OAuthFlowSecrets {
  state: string;
  codeVerifier?: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
}

export interface OAuthVaultRecord {
  version: 1;
  credentialRef: string;
  resource: string;
  activeIssuer?: string;
  issuers: Record<string, OAuthIssuerCredentials>;
  discovery?: OAuthDiscoveryState;
  flow?: OAuthFlowSecrets;
  updatedAt: string;
}

export interface McpStaticCredentialRecord {
  version: 1;
  kind: 'mcp-static';
  credentialRef: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  updatedAt: string;
}

export interface EncryptedOAuthRecord {
  version: 1;
  encrypted: string;
}

interface OAuthVaultFile {
  version: 1;
  records: Record<string, EncryptedOAuthRecord>;
}

export interface AsyncSafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(value: string): Promise<Buffer>;
  decryptStringAsync(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
  getSelectedStorageBackend?(): string;
}

export interface OAuthVaultOptions {
  path?: string;
  crypto?: AsyncSafeStorage;
  platform?: string;
}

const EMPTY_FILE: OAuthVaultFile = { version: 1, records: {} };

interface ValidatedDirectory {
  path: string;
  identity: Stats;
  handle?: FileHandle;
}

interface ValidatedFile {
  handle: FileHandle;
  identity: Stats;
}

function sameIdentity(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function defaultPath(): string {
  return join(app.getPath('userData'), 'mcp-oauth-vault.json');
}

function parseFile(raw: string): OAuthVaultFile {
  const parsed = JSON.parse(raw) as OAuthVaultFile;
  if (parsed.version !== 1 || !parsed.records || typeof parsed.records !== 'object') {
    throw new Error('OAuth credential vault has an unsupported format.');
  }
  return parsed;
}

function parseRecord(raw: string, credentialRef: string): OAuthVaultRecord {
  const parsed = JSON.parse(raw) as OAuthVaultRecord;
  if (
    parsed.version !== 1 ||
    parsed.credentialRef !== credentialRef ||
    typeof parsed.resource !== 'string' ||
    !parsed.issuers ||
    typeof parsed.issuers !== 'object'
  ) {
    throw new Error('OAuth credential record failed integrity validation.');
  }
  return parsed;
}

function isStringMap(value: unknown): value is Record<string, string> {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every((entry) => typeof entry === 'string')
  );
}

function parseStaticCredentialRecord(
  raw: string,
  credentialRef: string
): McpStaticCredentialRecord {
  const parsed = JSON.parse(raw) as McpStaticCredentialRecord;
  if (
    parsed.version !== 1 ||
    parsed.kind !== 'mcp-static' ||
    parsed.credentialRef !== credentialRef ||
    typeof parsed.updatedAt !== 'string' ||
    (parsed.env !== undefined && !isStringMap(parsed.env)) ||
    (parsed.headers !== undefined && !isStringMap(parsed.headers)) ||
    (parsed.env === undefined && parsed.headers === undefined)
  ) {
    throw new Error('MCP static credential record failed integrity validation.');
  }
  return parsed;
}

export class OAuthVault {
  private readonly configuredPath?: string;
  private readonly injectedCrypto?: AsyncSafeStorage;
  private readonly platform: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: OAuthVaultOptions = {}) {
    this.configuredPath = options.path;
    // Do not resolve Electron safeStorage while the module graph is loading.
    // Several non-OAuth services are imported under partial Electron mocks, and
    // secure storage is only required when a vault operation actually runs.
    this.injectedCrypto = options.crypto;
    this.platform = options.platform ?? process.platform;
  }

  private get crypto(): AsyncSafeStorage {
    return this.injectedCrypto ?? safeStorage;
  }

  private get path(): string {
    return this.configuredPath ?? defaultPath();
  }

  private get unixFilesystem(): boolean {
    return process.platform !== 'win32';
  }

  private async assertStrongStorage(): Promise<void> {
    const available = await this.crypto.isAsyncEncryptionAvailable();
    const backend =
      this.platform === 'linux' ? this.crypto.getSelectedStorageBackend?.() : undefined;
    if (
      !available ||
      (this.platform === 'linux' && (!backend || ['basic_text', 'unknown'].includes(backend)))
    ) {
      throw new Error('Secure credential storage is unavailable; OAuth remains disabled.');
    }
  }

  private validateDirectoryStat(stat: Stats): void {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('OAuth credential vault directory is unsafe.');
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    if (uid !== undefined && stat.uid !== uid) {
      throw new Error('OAuth credential vault directory is not owned by the current user.');
    }
    if (this.unixFilesystem && (stat.mode & 0o022) !== 0) {
      throw new Error('OAuth credential vault directory permissions are unsafe.');
    }
  }

  private validateFileStat(stat: Stats): void {
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (uid !== undefined && stat.uid !== uid)
    ) {
      throw new Error('OAuth credential vault file is unsafe.');
    }
    if (this.unixFilesystem && (stat.mode & 0o777) !== 0o600) {
      throw new Error('OAuth credential vault file permissions are unsafe.');
    }
  }

  private async openSafeDirectory(createDirectory: boolean): Promise<ValidatedDirectory> {
    const directory = dirname(this.path);
    if (createDirectory) await mkdir(directory, { recursive: true, mode: 0o700 });
    const pathStat = await lstat(directory);
    this.validateDirectoryStat(pathStat);
    if (!this.unixFilesystem) return { path: directory, identity: pathStat };

    let handle: FileHandle | undefined;
    try {
      handle = await open(
        directory,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
      );
      const descriptorStat = await handle.stat();
      this.validateDirectoryStat(descriptorStat);
      if (!sameIdentity(pathStat, descriptorStat)) {
        throw new Error('OAuth credential vault directory identity changed.');
      }
      return { path: directory, identity: descriptorStat, handle };
    } catch (error) {
      await handle?.close().catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
        throw new Error('OAuth credential vault directory is unsafe.');
      }
      throw error;
    }
  }

  private async assertDirectoryIdentity(directory: ValidatedDirectory): Promise<void> {
    const pathStat = await lstat(directory.path);
    this.validateDirectoryStat(pathStat);
    if (!sameIdentity(directory.identity, pathStat)) {
      throw new Error('OAuth credential vault directory identity changed.');
    }
    if (directory.handle) {
      const descriptorStat = await directory.handle.stat();
      this.validateDirectoryStat(descriptorStat);
      if (!sameIdentity(directory.identity, descriptorStat)) {
        throw new Error('OAuth credential vault directory identity changed.');
      }
    }
  }

  private async openExistingFile(
    directory: ValidatedDirectory
  ): Promise<ValidatedFile | undefined> {
    await this.assertDirectoryIdentity(directory);
    let handle: FileHandle | undefined;
    try {
      handle = await open(
        this.path,
        constants.O_RDONLY | (this.unixFilesystem ? constants.O_NOFOLLOW : 0)
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
        throw new Error('OAuth credential vault file is unsafe.');
      }
      throw error;
    }
    try {
      const descriptorStat = await handle.stat();
      this.validateFileStat(descriptorStat);
      const pathStat = await lstat(this.path);
      this.validateFileStat(pathStat);
      if (!sameIdentity(descriptorStat, pathStat)) {
        throw new Error('OAuth credential vault file identity changed.');
      }
      await this.assertDirectoryIdentity(directory);
      return { handle, identity: descriptorStat };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  private async assertDestinationIdentity(expected?: Stats): Promise<void> {
    try {
      const current = await lstat(this.path);
      this.validateFileStat(current);
      if (!expected || !sameIdentity(expected, current)) {
        throw new Error('OAuth credential vault file identity changed.');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !expected) return;
      throw error;
    }
  }

  private async readFile(): Promise<OAuthVaultFile> {
    let directory: ValidatedDirectory;
    try {
      directory = await this.openSafeDirectory(false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(EMPTY_FILE);
      throw error;
    }
    let file: ValidatedFile | undefined;
    try {
      file = await this.openExistingFile(directory);
      if (!file) return structuredClone(EMPTY_FILE);
      const raw = await file.handle.readFile({ encoding: 'utf8' });
      const afterRead = await file.handle.stat();
      this.validateFileStat(afterRead);
      if (!sameIdentity(file.identity, afterRead)) {
        throw new Error('OAuth credential vault file identity changed.');
      }
      await this.assertDirectoryIdentity(directory);
      return parseFile(raw);
    } finally {
      await file?.handle.close().catch(() => undefined);
      await directory.handle?.close().catch(() => undefined);
    }
  }

  private async writeFile(data: OAuthVaultFile): Promise<void> {
    const directory = await this.openSafeDirectory(true);
    const temporaryPath = join(
      dirname(this.path),
      `.${basename(this.path)}.${process.pid}.${randomUUID()}.tmp`
    );
    let existing: ValidatedFile | undefined;
    let existingIdentity: Stats | undefined;
    let temporary: ValidatedFile | undefined;
    let temporaryIdentity: Stats | undefined;
    let renamed = false;
    try {
      existing = await this.openExistingFile(directory);
      existingIdentity = existing?.identity;
      await existing?.handle.close();
      existing = undefined;

      const temporaryHandle = await open(
        temporaryPath,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          (this.unixFilesystem ? constants.O_NOFOLLOW : 0),
        0o600
      );
      const temporaryStat = await temporaryHandle.stat();
      this.validateFileStat(temporaryStat);
      temporaryIdentity = temporaryStat;
      temporary = { handle: temporaryHandle, identity: temporaryStat };
      await temporaryHandle.writeFile(JSON.stringify(data), { encoding: 'utf8' });
      await temporaryHandle.sync();
      const afterWrite = await temporaryHandle.stat();
      this.validateFileStat(afterWrite);
      if (!sameIdentity(temporaryStat, afterWrite)) {
        throw new Error('OAuth credential vault temporary file identity changed.');
      }
      await this.assertDirectoryIdentity(directory);
      await this.assertDestinationIdentity(existingIdentity);
      await rename(temporaryPath, this.path);
      renamed = true;
      const installed = await lstat(this.path);
      this.validateFileStat(installed);
      if (!sameIdentity(temporaryStat, installed)) {
        throw new Error('OAuth credential vault file identity changed during replacement.');
      }
      await this.assertDirectoryIdentity(directory);
      await directory.handle?.sync();
    } catch (error) {
      await existing?.handle.close().catch(() => undefined);
      await temporary?.handle.close().catch(() => undefined);
      temporary = undefined;
      if (!renamed) {
        const temporaryStat = await lstat(temporaryPath).catch(() => undefined);
        if (temporaryStat && temporaryIdentity && sameIdentity(temporaryIdentity, temporaryStat)) {
          await rm(temporaryPath, { force: true }).catch(() => undefined);
        }
      }
      throw error;
    } finally {
      await temporary?.handle.close().catch(() => undefined);
      await directory.handle?.close().catch(() => undefined);
    }
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  async assertAvailable(): Promise<void> {
    await this.serialize(async () => this.assertStrongStorage());
  }

  async read(credentialRef: string): Promise<OAuthVaultRecord | undefined> {
    return this.serialize(async () => {
      await this.assertStrongStorage();
      const file = await this.readFile();
      const stored = file.records[credentialRef];
      if (!stored) return undefined;
      if (stored.version !== 1 || typeof stored.encrypted !== 'string') {
        throw new Error('OAuth credential vault contains an invalid encrypted record.');
      }
      const decrypted = await this.crypto.decryptStringAsync(
        Buffer.from(stored.encrypted, 'base64')
      );
      const record = parseRecord(decrypted.result, credentialRef);
      if (decrypted.shouldReEncrypt) {
        const encrypted = await this.crypto.encryptStringAsync(decrypted.result);
        file.records[credentialRef] = { version: 1, encrypted: encrypted.toString('base64') };
        await this.writeFile(file);
      }
      return record;
    });
  }

  async write(record: OAuthVaultRecord): Promise<void> {
    await this.serialize(async () => {
      await this.assertStrongStorage();
      const file = await this.readFile();
      const encrypted = await this.crypto.encryptStringAsync(JSON.stringify(record));
      file.records[record.credentialRef] = { version: 1, encrypted: encrypted.toString('base64') };
      await this.writeFile(file);
    });
  }

  async readStaticCredentials(
    credentialRef: string
  ): Promise<McpStaticCredentialRecord | undefined> {
    return this.serialize(async () => {
      await this.assertStrongStorage();
      const file = await this.readFile();
      const stored = file.records[credentialRef];
      if (!stored) return undefined;
      if (stored.version !== 1 || typeof stored.encrypted !== 'string') {
        throw new Error('MCP credential vault contains an invalid encrypted record.');
      }
      const decrypted = await this.crypto.decryptStringAsync(
        Buffer.from(stored.encrypted, 'base64')
      );
      const record = parseStaticCredentialRecord(decrypted.result, credentialRef);
      if (decrypted.shouldReEncrypt) {
        const encrypted = await this.crypto.encryptStringAsync(decrypted.result);
        file.records[credentialRef] = { version: 1, encrypted: encrypted.toString('base64') };
        await this.writeFile(file);
      }
      return record;
    });
  }

  async writeStaticCredentials(record: McpStaticCredentialRecord): Promise<void> {
    parseStaticCredentialRecord(JSON.stringify(record), record.credentialRef);
    await this.serialize(async () => {
      await this.assertStrongStorage();
      const file = await this.readFile();
      const encrypted = await this.crypto.encryptStringAsync(JSON.stringify(record));
      file.records[record.credentialRef] = { version: 1, encrypted: encrypted.toString('base64') };
      await this.writeFile(file);
    });
  }

  async delete(credentialRef: string): Promise<boolean> {
    return this.serialize(async () => {
      await this.assertStrongStorage();
      const file = await this.readFile();
      if (!Object.hasOwn(file.records, credentialRef)) return false;
      delete file.records[credentialRef];
      await this.writeFile(file);
      return true;
    });
  }

  async snapshotEncrypted(credentialRef: string): Promise<EncryptedOAuthRecord | undefined> {
    return this.serialize(async () => {
      await this.assertStrongStorage();
      const stored = (await this.readFile()).records[credentialRef];
      return stored ? { ...stored } : undefined;
    });
  }

  async restoreEncrypted(credentialRef: string, record: EncryptedOAuthRecord): Promise<void> {
    await this.serialize(async () => {
      await this.assertStrongStorage();
      const file = await this.readFile();
      file.records[credentialRef] = { ...record };
      await this.writeFile(file);
    });
  }
}

export const mcpOAuthVault = new OAuthVault();
