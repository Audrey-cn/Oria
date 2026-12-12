import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { McpServerConfig, McpSettingsFile } from './types';

const LOCK_TIMEOUT_MS = 2_000;
const STALE_LOCK_MS = 30_000;
const revisionBySettings = new WeakMap<object, string>();
let configuredSettingsPath: string | null = null;

export class McpSettingsReadError extends Error {
  constructor(
    readonly settingsPath: string,
    detail: string
  ) {
    super(`Failed to read MCP settings at "${settingsPath}": ${detail}`);
    this.name = 'McpSettingsReadError';
  }
}

export class McpSettingsConflictError extends Error {
  constructor(readonly settingsPath: string) {
    super(`MCP settings changed concurrently at "${settingsPath}"; reload before retrying.`);
    this.name = 'McpSettingsConflictError';
  }
}

export class McpSettingsSecurityError extends McpSettingsReadError {
  constructor(settingsPath: string, detail: string) {
    super(settingsPath, `Unsafe settings path: ${detail}`);
    this.name = 'McpSettingsSecurityError';
  }
}

export interface ConfigureMcpSettingsStorageOptions {
  userDataDir: string;
  legacyHomeDir?: string;
  migrateLegacy?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateOptionalStringArray(value: unknown, field: string, serverName: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`MCP server "${serverName}" has an invalid ${field} field.`);
  }
}

function validateOptionalStringMap(value: unknown, field: string, serverName: string): void {
  if (value === undefined) return;
  if (!isRecord(value) || Object.values(value).some((item) => typeof item !== 'string')) {
    throw new Error(`MCP server "${serverName}" has an invalid ${field} field.`);
  }
}

export function assertValidMcpServerConfig(
  serverName: string,
  value: unknown
): asserts value is McpServerConfig {
  if (!isRecord(value)) throw new Error(`MCP server "${serverName}" must be an object.`);
  if (!['stdio', 'sse', 'streamableHttp'].includes(String(value.type))) {
    throw new Error(`MCP server "${serverName}" has an unsupported transport type.`);
  }
  if (value.disabled !== undefined && typeof value.disabled !== 'boolean') {
    throw new Error(`MCP server "${serverName}" has an invalid disabled field.`);
  }
  if (
    value.timeout !== undefined &&
    (!Number.isFinite(value.timeout) || Number(value.timeout) <= 0)
  ) {
    throw new Error(`MCP server "${serverName}" has an invalid timeout field.`);
  }
  validateOptionalStringArray(value.autoApprove, 'autoApprove', serverName);

  if (value.credentials !== undefined) {
    const credentials = value.credentials;
    if (
      !isRecord(credentials) ||
      credentials.kind !== 'mcp-static' ||
      typeof credentials.credentialRef !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        credentials.credentialRef
      ) ||
      (credentials.migration !== undefined && credentials.migration !== 'pending') ||
      Object.keys(credentials).some((key) => !['kind', 'credentialRef', 'migration'].includes(key))
    ) {
      throw new Error(`MCP server "${serverName}" has an invalid static credential binding.`);
    }
    const plaintext = value.type === 'stdio' ? value.env : value.headers;
    if (credentials.migration === 'pending' ? plaintext === undefined : plaintext !== undefined) {
      throw new Error(`MCP server "${serverName}" has an ambiguous static credential binding.`);
    }
    if (value.auth !== undefined) {
      throw new Error(`MCP server "${serverName}" cannot combine OAuth and static credentials.`);
    }
  }

  if (value.type === 'stdio') {
    if (typeof value.command !== 'string' || !value.command.trim()) {
      throw new Error(`MCP server "${serverName}" requires a command.`);
    }
    if (value.cwd !== undefined && typeof value.cwd !== 'string') {
      throw new Error(`MCP server "${serverName}" has an invalid cwd field.`);
    }
    validateOptionalStringArray(value.args, 'args', serverName);
    validateOptionalStringMap(value.env, 'env', serverName);
    return;
  }

  if (typeof value.url !== 'string' || !value.url.trim()) {
    throw new Error(`MCP server "${serverName}" requires a URL.`);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(value.url);
  } catch {
    throw new Error(`MCP server "${serverName}" requires a valid URL.`);
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error(`MCP server "${serverName}" requires an HTTP(S) URL.`);
  }
  if (value.auth !== undefined) {
    if (
      value.type !== 'streamableHttp' ||
      !isRecord(value.auth) ||
      value.auth.kind !== 'oauth' ||
      typeof value.auth.credentialRef !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value.auth.credentialRef
      ) ||
      parsedUrl.protocol !== 'https:' ||
      value.headers !== undefined
    ) {
      throw new Error(`MCP server "${serverName}" has an invalid OAuth binding.`);
    }
  }
  validateOptionalStringMap(value.headers, 'headers', serverName);
}

function validateSettings(value: unknown): asserts value is McpSettingsFile {
  if (!isRecord(value) || !isRecord(value.mcpServers)) {
    throw new Error('Expected an object with an mcpServers map.');
  }
  for (const [serverName, config] of Object.entries(value.mcpServers)) {
    if (!serverName.trim()) throw new Error('MCP server names cannot be empty.');
    assertValidMcpServerConfig(serverName, config);
  }
}

function contentRevision(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

interface FileIdentity {
  dev: number;
  ino: number;
}

interface SecureSettingsDirectory {
  requestedPath: string;
  canonicalPath: string;
  identity: FileIdentity;
}

const NOFOLLOW_FLAG = process.platform === 'win32' ? 0 : (fs.constants.O_NOFOLLOW ?? 0);

function identityOf(stat: fs.Stats): FileIdentity {
  return { dev: stat.dev, ino: stat.ino };
}

function hasSameIdentity(left: FileIdentity | fs.Stats, right: FileIdentity | fs.Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function currentUid(): number | undefined {
  return typeof process.getuid === 'function' ? process.getuid() : undefined;
}

function assertOwned(settingsPath: string, targetPath: string, stat: fs.Stats): void {
  const uid = currentUid();
  if (uid !== undefined && stat.uid !== uid) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `"${targetPath}" is not owned by the current user.`
    );
  }
}

function lstatOrNull(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function validateDirectory(
  settingsPath: string,
  directoryPath: string,
  expected?: SecureSettingsDirectory
): SecureSettingsDirectory {
  const before = lstatOrNull(directoryPath);
  if (!before) {
    throw new McpSettingsSecurityError(settingsPath, `directory "${directoryPath}" is missing.`);
  }
  if (before.isSymbolicLink()) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `directory "${directoryPath}" is a symbolic link.`
    );
  }
  if (!before.isDirectory()) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `directory "${directoryPath}" is not a directory.`
    );
  }
  assertOwned(settingsPath, directoryPath, before);

  const canonicalPath = fs.realpathSync(directoryPath);
  const canonicalStat = fs.statSync(canonicalPath);
  const after = fs.lstatSync(directoryPath);
  if (
    after.isSymbolicLink() ||
    !after.isDirectory() ||
    !hasSameIdentity(before, after) ||
    !hasSameIdentity(before, canonicalStat)
  ) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `directory "${directoryPath}" changed during validation.`
    );
  }
  assertOwned(settingsPath, directoryPath, after);

  if (
    expected &&
    (canonicalPath !== expected.canonicalPath || !hasSameIdentity(after, expected.identity))
  ) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `directory "${directoryPath}" no longer resolves to its validated location.`
    );
  }

  return {
    requestedPath: directoryPath,
    canonicalPath,
    identity: identityOf(after),
  };
}

function findCreationAnchor(
  settingsPath: string,
  directoryPath: string
): {
  requestedPath: string;
  canonicalPath: string;
  missingSegments: string[];
} {
  const missingSegments: string[] = [];
  let candidate = directoryPath;
  while (true) {
    const entry = lstatOrNull(candidate);
    if (entry) {
      // Ancestor aliases such as macOS /tmp -> /private/tmp are valid. New directories
      // are created through the resolved anchor, while the final userData directory
      // itself is still required to be a real, current-user-owned directory.
      let canonicalPath: string;
      try {
        canonicalPath = fs.realpathSync(candidate);
      } catch (error) {
        throw new McpSettingsSecurityError(
          settingsPath,
          `creation ancestor "${candidate}" cannot be resolved: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      const canonicalStat = fs.statSync(canonicalPath);
      if (!canonicalStat.isDirectory()) {
        throw new McpSettingsSecurityError(
          settingsPath,
          `creation ancestor "${candidate}" is not a directory.`
        );
      }
      return { requestedPath: candidate, canonicalPath, missingSegments };
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) {
      throw new McpSettingsSecurityError(
        settingsPath,
        `no existing directory ancestor was found for "${directoryPath}".`
      );
    }
    missingSegments.unshift(path.basename(candidate));
    candidate = parent;
  }
}

function ensureSettingsDirectory(
  settingsPath: string,
  createIfMissing: boolean
): SecureSettingsDirectory | null {
  if (!path.isAbsolute(settingsPath)) {
    throw new McpSettingsSecurityError(settingsPath, 'the settings path must be absolute.');
  }
  const normalizedSettingsPath = path.resolve(settingsPath);
  const directoryPath = path.dirname(normalizedSettingsPath);
  const existing = lstatOrNull(directoryPath);
  if (existing) return validateDirectory(normalizedSettingsPath, directoryPath);
  if (!createIfMissing) return null;

  const anchor = findCreationAnchor(normalizedSettingsPath, directoryPath);
  let canonicalParent = anchor.canonicalPath;
  for (const segment of anchor.missingSegments) {
    const nextCanonicalPath = path.join(canonicalParent, segment);
    try {
      fs.mkdirSync(nextCanonicalPath, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const created = fs.lstatSync(nextCanonicalPath);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new McpSettingsSecurityError(
        normalizedSettingsPath,
        `created directory "${nextCanonicalPath}" is unsafe.`
      );
    }
    assertOwned(normalizedSettingsPath, nextCanonicalPath, created);
    canonicalParent = fs.realpathSync(nextCanonicalPath);
  }

  return validateDirectory(normalizedSettingsPath, directoryPath);
}

function revalidateDirectory(
  settingsPath: string,
  directory: SecureSettingsDirectory
): SecureSettingsDirectory {
  return validateDirectory(settingsPath, directory.requestedPath, directory);
}

function expectedCanonicalEntry(directory: SecureSettingsDirectory, entryPath: string): string {
  return path.join(directory.canonicalPath, path.basename(entryPath));
}

function validateRegularEntry(
  settingsPath: string,
  entryPath: string,
  directory: SecureSettingsDirectory,
  label: string
): fs.Stats {
  const stat = lstatOrNull(entryPath);
  if (!stat) {
    throw new McpSettingsSecurityError(settingsPath, `${label} "${entryPath}" is missing.`);
  }
  if (stat.isSymbolicLink()) {
    throw new McpSettingsSecurityError(settingsPath, `${label} "${entryPath}" is a symbolic link.`);
  }
  if (!stat.isFile()) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `${label} "${entryPath}" is not a regular file.`
    );
  }
  if (stat.nlink !== 1) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `${label} "${entryPath}" has multiple hard links.`
    );
  }
  assertOwned(settingsPath, entryPath, stat);
  const canonicalEntry = fs.realpathSync(entryPath);
  if (canonicalEntry !== expectedCanonicalEntry(directory, entryPath)) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `${label} "${entryPath}" resolves outside the validated settings directory.`
    );
  }
  return stat;
}

function validateDescriptor(
  settingsPath: string,
  entryPath: string,
  descriptor: number,
  expectedPathStat: fs.Stats,
  label: string
): fs.Stats {
  const descriptorStat = fs.fstatSync(descriptor);
  if (!descriptorStat.isFile() || descriptorStat.nlink !== 1) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `${label} "${entryPath}" did not open as a single-link regular file.`
    );
  }
  assertOwned(settingsPath, entryPath, descriptorStat);
  if (!hasSameIdentity(descriptorStat, expectedPathStat)) {
    throw new McpSettingsSecurityError(
      settingsPath,
      `${label} "${entryPath}" changed while it was opened.`
    );
  }
  return descriptorStat;
}

function readRawSettingsContents(
  settingsPath: string,
  hardenPermissions: boolean,
  expectedDirectory?: SecureSettingsDirectory
): string | null {
  const directory = expectedDirectory ?? ensureSettingsDirectory(settingsPath, false);
  if (!directory) return null;
  revalidateDirectory(settingsPath, directory);
  if (!lstatOrNull(settingsPath)) return null;
  const before = validateRegularEntry(settingsPath, settingsPath, directory, 'settings file');
  const descriptor = fs.openSync(settingsPath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    validateDescriptor(settingsPath, settingsPath, descriptor, before, 'settings file');
    revalidateDirectory(settingsPath, directory);
    const after = validateRegularEntry(settingsPath, settingsPath, directory, 'settings file');
    if (!hasSameIdentity(before, after)) {
      throw new McpSettingsSecurityError(
        settingsPath,
        `settings file "${settingsPath}" changed during validation.`
      );
    }
    if (hardenPermissions && process.platform !== 'win32') fs.fchmodSync(descriptor, 0o600);
    return fs.readFileSync(descriptor, 'utf8');
  } finally {
    fs.closeSync(descriptor);
  }
}

function currentRevision(settingsPath: string, directory: SecureSettingsDirectory): string {
  const contents = readRawSettingsContents(settingsPath, false, directory);
  return contents === null ? 'missing' : contentRevision(contents);
}

function readSettingsUnchecked(
  settingsPath: string,
  hardenPermissions = true,
  expectedDirectory?: SecureSettingsDirectory
): McpSettingsFile {
  const contents = readRawSettingsContents(settingsPath, hardenPermissions, expectedDirectory);
  if (contents === null) {
    const empty: McpSettingsFile = { mcpServers: {} };
    revisionBySettings.set(empty, 'missing');
    return empty;
  }
  const parsed: unknown = JSON.parse(contents);
  validateSettings(parsed);
  revisionBySettings.set(parsed, contentRevision(contents));
  return parsed;
}

export function readMcpSettingsFile(settingsPath: string): McpSettingsFile {
  try {
    return readSettingsUnchecked(settingsPath);
  } catch (error) {
    if (error instanceof McpSettingsReadError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new McpSettingsReadError(settingsPath, detail);
  }
}

function waitForLock(): void {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(signal, 0, 0, 25);
}

function withSettingsLock<T>(
  settingsPath: string,
  operation: (directory: SecureSettingsDirectory) => T
): T {
  const directory = ensureSettingsDirectory(settingsPath, true)!;
  const lockPath = path.join(directory.requestedPath, `.${path.basename(settingsPath)}.lock`);
  const token = `${process.pid}:${Date.now()}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let lockIdentity: FileIdentity | null = null;

  while (true) {
    revalidateDirectory(settingsPath, directory);
    try {
      const descriptor = fs.openSync(
        lockPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG,
        0o600
      );
      try {
        fs.writeFileSync(descriptor, token, 'utf8');
        fs.fsyncSync(descriptor);
        const pathStat = validateRegularEntry(settingsPath, lockPath, directory, 'settings lock');
        const descriptorStat = validateDescriptor(
          settingsPath,
          lockPath,
          descriptor,
          pathStat,
          'settings lock'
        );
        revalidateDirectory(settingsPath, directory);
        lockIdentity = identityOf(descriptorStat);
      } finally {
        fs.closeSync(descriptor);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existingLock = validateRegularEntry(settingsPath, lockPath, directory, 'settings lock');
      if (Date.now() - existingLock.mtimeMs > STALE_LOCK_MS) {
        revalidateDirectory(settingsPath, directory);
        const beforeUnlink = validateRegularEntry(
          settingsPath,
          lockPath,
          directory,
          'settings lock'
        );
        if (!hasSameIdentity(existingLock, beforeUnlink)) {
          throw new McpSettingsSecurityError(
            settingsPath,
            `settings lock "${lockPath}" changed before stale-lock cleanup.`
          );
        }
        fs.unlinkSync(lockPath);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for MCP settings lock at "${lockPath}".`);
      }
      waitForLock();
    }
  }

  let result: T | undefined;
  let operationError: unknown;
  try {
    result = operation(directory);
  } catch (error) {
    operationError = error;
  }

  let cleanupError: unknown;
  try {
    revalidateDirectory(settingsPath, directory);
    const currentLock = validateRegularEntry(settingsPath, lockPath, directory, 'settings lock');
    if (!lockIdentity || !hasSameIdentity(currentLock, lockIdentity)) {
      throw new McpSettingsSecurityError(
        settingsPath,
        `settings lock "${lockPath}" changed before cleanup.`
      );
    }
    fs.unlinkSync(lockPath);
  } catch (error) {
    cleanupError = error;
  }

  if (operationError) throw operationError;
  if (cleanupError) throw cleanupError;
  return result as T;
}

function safelyRemoveStagingFile(
  settingsPath: string,
  stagingPath: string,
  directory: SecureSettingsDirectory,
  identity: FileIdentity | null
): void {
  if (!identity) return;
  try {
    revalidateDirectory(settingsPath, directory);
    const current = validateRegularEntry(
      settingsPath,
      stagingPath,
      directory,
      'settings staging file'
    );
    if (hasSameIdentity(current, identity)) fs.unlinkSync(stagingPath);
  } catch {
    // Never follow or remove a replacement path while handling the primary failure.
  }
}

function validateOptionalDestination(
  settingsPath: string,
  directory: SecureSettingsDirectory
): fs.Stats | null {
  if (!lstatOrNull(settingsPath)) return null;
  return validateRegularEntry(settingsPath, settingsPath, directory, 'settings file');
}

function writeSettingsUnchecked(
  settingsPath: string,
  settings: McpSettingsFile,
  expectedDirectory?: SecureSettingsDirectory
): void {
  validateSettings(settings);
  const directory = expectedDirectory ?? ensureSettingsDirectory(settingsPath, true)!;
  revalidateDirectory(settingsPath, directory);
  validateOptionalDestination(settingsPath, directory);
  const contents = JSON.stringify(settings, null, 2);
  const tempPath = path.join(
    directory.requestedPath,
    `.${path.basename(settingsPath)}.${process.pid}.${randomUUID()}.tmp`
  );
  let descriptor: number | null = null;
  let stagingIdentity: FileIdentity | null = null;
  try {
    revalidateDirectory(settingsPath, directory);
    descriptor = fs.openSync(
      tempPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG,
      0o600
    );
    fs.writeFileSync(descriptor, contents, 'utf8');
    if (process.platform !== 'win32') fs.fchmodSync(descriptor, 0o600);
    fs.fsyncSync(descriptor);
    const stagingPathStat = validateRegularEntry(
      settingsPath,
      tempPath,
      directory,
      'settings staging file'
    );
    const stagingDescriptorStat = validateDescriptor(
      settingsPath,
      tempPath,
      descriptor,
      stagingPathStat,
      'settings staging file'
    );
    stagingIdentity = identityOf(stagingDescriptorStat);
    fs.closeSync(descriptor);
    descriptor = null;

    revalidateDirectory(settingsPath, directory);
    const stagingBeforeRename = validateRegularEntry(
      settingsPath,
      tempPath,
      directory,
      'settings staging file'
    );
    if (!hasSameIdentity(stagingBeforeRename, stagingIdentity)) {
      throw new McpSettingsSecurityError(
        settingsPath,
        `settings staging file "${tempPath}" changed before rename.`
      );
    }
    validateOptionalDestination(settingsPath, directory);
    revalidateDirectory(settingsPath, directory);
    const finalStagingCheck = validateRegularEntry(
      settingsPath,
      tempPath,
      directory,
      'settings staging file'
    );
    if (!hasSameIdentity(finalStagingCheck, stagingIdentity)) {
      throw new McpSettingsSecurityError(
        settingsPath,
        `settings staging file "${tempPath}" changed immediately before rename.`
      );
    }
    validateOptionalDestination(settingsPath, directory);
    fs.renameSync(tempPath, settingsPath);

    const finalStat = validateRegularEntry(settingsPath, settingsPath, directory, 'settings file');
    if (!hasSameIdentity(finalStat, stagingIdentity)) {
      throw new McpSettingsSecurityError(
        settingsPath,
        `settings file "${settingsPath}" changed during atomic replacement.`
      );
    }
    revalidateDirectory(settingsPath, directory);
    revisionBySettings.set(settings, contentRevision(contents));
  } catch (error) {
    if (descriptor !== null) fs.closeSync(descriptor);
    safelyRemoveStagingFile(settingsPath, tempPath, directory, stagingIdentity);
    throw error;
  }
}

export function writeMcpSettingsFileAtomically(
  settingsPath: string,
  settings: McpSettingsFile
): void {
  const expectedRevision = revisionBySettings.get(settings);
  withSettingsLock(settingsPath, (directory) => {
    if (
      expectedRevision === undefined ||
      currentRevision(settingsPath, directory) !== expectedRevision
    ) {
      throw new McpSettingsConflictError(settingsPath);
    }
    writeSettingsUnchecked(settingsPath, settings, directory);
  });
}

export function mutateMcpSettingsFile(
  settingsPath: string,
  updater: (settings: McpSettingsFile) => McpSettingsFile | void
): McpSettingsFile {
  return withSettingsLock(settingsPath, (directory) => {
    let current: McpSettingsFile;
    try {
      current = readSettingsUnchecked(settingsPath, true, directory);
    } catch (error) {
      if (error instanceof McpSettingsReadError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new McpSettingsReadError(settingsPath, detail);
    }
    const next = updater(current) ?? current;
    writeSettingsUnchecked(settingsPath, next, directory);
    return next;
  });
}

export function configureMcpSettingsStorage({
  userDataDir,
  legacyHomeDir,
  migrateLegacy = true,
}: ConfigureMcpSettingsStorageOptions): string {
  if (!path.isAbsolute(userDataDir)) {
    throw new McpSettingsSecurityError(
      path.join(userDataDir, 'mcp-settings.json'),
      'the Electron userData directory must be absolute.'
    );
  }
  const nextPath = path.join(userDataDir, 'mcp-settings.json');
  configuredSettingsPath = null;

  try {
    const targetDirectory = ensureSettingsDirectory(nextPath, true)!;
    validateOptionalDestination(nextPath, targetDirectory);

    if (migrateLegacy && legacyHomeDir) {
      const legacyPath = path.join(legacyHomeDir, '.newcc', 'mcp-settings.json');
      if (legacyPath !== nextPath && !lstatOrNull(nextPath) && lstatOrNull(legacyPath)) {
        withSettingsLock(nextPath, (lockedTargetDirectory) => {
          if (lstatOrNull(nextPath)) {
            validateOptionalDestination(nextPath, lockedTargetDirectory);
            return;
          }
          let legacySettings: McpSettingsFile;
          try {
            legacySettings = readSettingsUnchecked(legacyPath, false);
          } catch (error) {
            if (error instanceof McpSettingsReadError) throw error;
            const detail = error instanceof Error ? error.message : String(error);
            throw new McpSettingsReadError(legacyPath, detail);
          }
          writeSettingsUnchecked(nextPath, legacySettings, lockedTargetDirectory);
        });
      }
    }

    configuredSettingsPath = nextPath;
    return nextPath;
  } catch (error) {
    if (error instanceof McpSettingsReadError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new McpSettingsReadError(nextPath, detail);
  }
}

export function getMcpSettingsPath(): string {
  if (!configuredSettingsPath) {
    throw new Error('MCP settings storage has not been configured with Electron userData.');
  }
  return configuredSettingsPath;
}
