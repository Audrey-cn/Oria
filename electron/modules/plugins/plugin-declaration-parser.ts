import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  type BigIntStats,
  type Stats,
} from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import type {
  PackageInventoryEntry,
  UnsupportedAppDeclaration,
  UnsupportedHookDeclaration,
  VerifiedPluginDeclaration,
} from '../connectors/types';
import {
  assertManagedPluginStoragePath,
  assertManagedPluginStorageRoot,
  PLUGIN_PACKAGE_LIMITS,
  type ManagedPluginStorageRoot,
} from './plugin-package-security';

const DECLARATION_NAMES = ['.app.json', '.mcp.json'] as const;
const MAX_DECLARATION_BYTES = 64 * 1024;
const MAX_JSON_DEPTH = 16;
const MAX_JSON_KEYS = 256;
const MAX_JSON_ARRAY = 64;
const MAX_JSON_STRING = 4_096;
const MAX_DECLARATIONS = 32;
const MAX_ARGUMENTS = 32;
const MAX_ARGUMENT_BYTES = 1_024;
const MAX_COMPONENTS = 32;
const COMPONENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_DIGEST = /^[a-f0-9]{64}$/;

export type PluginDeclarationErrorCode =
  | 'unsafe_path'
  | 'unsafe_file'
  | 'file_too_large'
  | 'file_changed'
  | 'invalid_encoding'
  | 'invalid_json'
  | 'schema_invalid';

const SAFE_MESSAGES: Record<PluginDeclarationErrorCode, string> = {
  unsafe_path: 'Plugin declaration path is outside the captured managed package.',
  unsafe_file: 'Plugin declaration must be a regular file without links.',
  file_too_large: 'Plugin declaration exceeds the 64 KiB limit.',
  file_changed: 'Plugin declaration changed while it was being verified.',
  invalid_encoding: 'Plugin declaration must use canonical UTF-8 without BOM or NUL.',
  invalid_json: 'Plugin declaration is not valid JSON.',
  schema_invalid: 'Plugin declaration does not match the closed Oria v1 schema.',
};

export class PluginDeclarationError extends Error {
  constructor(readonly code: PluginDeclarationErrorCode) {
    super(SAFE_MESSAGES[code]);
    this.name = 'PluginDeclarationError';
  }
}

export interface InspectedPluginPackageDeclarations {
  packageDigest: string;
  declarationDigest: string;
  packageEntries: readonly PackageInventoryEntry[];
  declarations: readonly VerifiedPluginDeclaration[];
}

function fail(code: PluginDeclarationErrorCode): never {
  throw new PluginDeclarationError(code);
}

function sameBigIntIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameStableMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    sameBigIntIdentity(left, right) &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

interface StableFileRead {
  bytes: Buffer;
  stat: BigIntStats;
}

interface DirectorySnapshot {
  canonicalPath: string;
  stat: BigIntStats;
}

function captureDirectorySnapshot(path: string, expectedCanonicalPath: string): DirectorySnapshot {
  try {
    const stat = lstatSync(path, { bigint: true });
    const canonicalPath = realpathSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory() || canonicalPath !== expectedCanonicalPath) {
      fail('unsafe_path');
    }
    return { canonicalPath, stat };
  } catch (error) {
    if (error instanceof PluginDeclarationError) throw error;
    return fail('file_changed');
  }
}

function revalidateDirectorySnapshot(path: string, snapshot: DirectorySnapshot): void {
  try {
    const current = lstatSync(path, { bigint: true });
    if (
      current.isSymbolicLink() ||
      !current.isDirectory() ||
      realpathSync(path) !== snapshot.canonicalPath ||
      !sameStableMetadata(snapshot.stat, current)
    ) {
      fail('file_changed');
    }
  } catch (error) {
    if (error instanceof PluginDeclarationError) throw error;
    fail('file_changed');
  }
}

function assertDirectPackageRoot(root: ManagedPluginStorageRoot, packageRoot: string): string {
  try {
    assertManagedPluginStorageRoot(root);
    const candidate = resolve(packageRoot);
    if (dirname(candidate) !== root.logicalPath) fail('unsafe_path');
    const stat = assertManagedPluginStoragePath(root, candidate, { requireDirectory: true });
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) fail('unsafe_path');
    const canonical = realpathSync(candidate);
    if (dirname(canonical) !== root.canonicalPath) fail('unsafe_path');
    return candidate;
  } catch (error) {
    if (error instanceof PluginDeclarationError) throw error;
    return fail('unsafe_path');
  }
}

function readAll(descriptor: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < bytes.length) {
    const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
    if (count === 0) fail('file_changed');
    offset += count;
  }
  return bytes;
}

function readStableRegularFile(
  path: string,
  maximumBytes?: number,
  expectedCanonicalPath = realpathSync(path)
): StableFileRead {
  let before: BigIntStats;
  try {
    before = lstatSync(path, { bigint: true });
  } catch {
    return fail('unsafe_file');
  }
  if (before.isSymbolicLink() || !before.isFile()) fail('unsafe_file');
  if (realpathSync(path) !== expectedCanonicalPath) fail('unsafe_path');
  if (maximumBytes !== undefined && before.size > BigInt(maximumBytes)) fail('file_too_large');

  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(descriptor, { bigint: true });
    if (!opened.isFile() || !sameStableMetadata(before, opened)) fail('file_changed');
    if (maximumBytes !== undefined && opened.size > BigInt(maximumBytes)) fail('file_too_large');
    const bytes = readAll(descriptor, Number(opened.size));
    const afterRead = fstatSync(descriptor, { bigint: true });
    if (!afterRead.isFile() || !sameStableMetadata(opened, afterRead)) fail('file_changed');
    // Same-size rewrites can keep mtime/ctime in the same filesystem timestamp
    // tick, so metadata alone is not enough. Re-read and compare bytes.
    if (!bytes.equals(readAll(descriptor, Number(opened.size)))) fail('file_changed');
    const afterVerify = fstatSync(descriptor, { bigint: true });
    if (!afterVerify.isFile() || !sameStableMetadata(opened, afterVerify)) fail('file_changed');
    const afterPath = lstatSync(path, { bigint: true });
    if (
      afterPath.isSymbolicLink() ||
      !afterPath.isFile() ||
      !sameStableMetadata(opened, afterPath) ||
      realpathSync(path) !== expectedCanonicalPath
    ) {
      fail('file_changed');
    }
    return { bytes, stat: opened };
  } catch (error) {
    if (error instanceof PluginDeclarationError) throw error;
    return fail('file_changed');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function readDeclarationCandidate(
  root: ManagedPluginStorageRoot,
  packageRoot: string,
  name: (typeof DECLARATION_NAMES)[number]
): Buffer | null {
  const candidate = join(packageRoot, name);
  let initial: Stats;
  try {
    initial = lstatSync(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return fail('unsafe_file');
  }
  if (initial.isSymbolicLink()) fail('unsafe_path');
  if (!initial.isFile()) fail('unsafe_file');
  try {
    assertManagedPluginStorageRoot(root);
    if (dirname(candidate) !== packageRoot) fail('unsafe_path');
    const stat = assertManagedPluginStoragePath(root, candidate);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) fail('unsafe_file');
    if (realpathSync(candidate) !== join(realpathSync(packageRoot), name)) fail('unsafe_path');
    const { bytes } = readStableRegularFile(
      candidate,
      MAX_DECLARATION_BYTES,
      join(realpathSync(packageRoot), name)
    );
    assertManagedPluginStorageRoot(root);
    return bytes;
  } catch (error) {
    if (error instanceof PluginDeclarationError) throw error;
    return fail('unsafe_path');
  }
}

function decodeJson(bytes: Buffer): unknown {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    fail('invalid_encoding');
  }
  if (bytes.includes(0)) fail('invalid_encoding');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return fail('invalid_encoding');
  }
  if (!Buffer.from(text, 'utf8').equals(bytes)) fail('invalid_encoding');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail('invalid_json');
  }
}

function assertJsonBounds(value: unknown): void {
  let keyCount = 0;
  const visit = (current: unknown, depth: number): void => {
    if (depth > MAX_JSON_DEPTH) fail('schema_invalid');
    if (typeof current === 'string') {
      if (Buffer.byteLength(current, 'utf8') > MAX_JSON_STRING) fail('schema_invalid');
      return;
    }
    if (Array.isArray(current)) {
      if (current.length > MAX_JSON_ARRAY) fail('schema_invalid');
      current.forEach((entry) => visit(entry, depth + 1));
      return;
    }
    if (current === null || typeof current !== 'object') return;
    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) fail('schema_invalid');
    const entries = Object.entries(current as Record<string, unknown>);
    keyCount += entries.length;
    if (keyCount > MAX_JSON_KEYS) fail('schema_invalid');
    for (const [key, entry] of entries) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        fail('schema_invalid');
      }
      if (Buffer.byteLength(key, 'utf8') > MAX_JSON_STRING) fail('schema_invalid');
      visit(entry, depth + 1);
    }
  };
  visit(value, 0);
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('schema_invalid');
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  if (Object.keys(value).some((key) => !allowedSet.has(key))) fail('schema_invalid');
}

function normalizeId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    !/^[a-z0-9](?:[a-z0-9 _-]*[a-z0-9])?$/i.test(value.trim())
  ) {
    fail('schema_invalid');
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[ _-]+/g, '-');
  if (!COMPONENT_ID.test(normalized)) fail('schema_invalid');
  return normalized;
}

function normalizeRelativeExecutable(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    return fail('schema_invalid');
  }
  if (
    value.includes('\\') ||
    value.includes('\0') ||
    isAbsolute(value) ||
    posix.isAbsolute(value)
  ) {
    return fail('schema_invalid');
  }
  const segments = value.split('/');
  if (
    segments.some(
      (segment) =>
        !segment || segment === '.' || segment === '..' || !/^[a-z0-9._-]+$/i.test(segment)
    )
  ) {
    return fail('schema_invalid');
  }
  if (posix.normalize(value) !== value) fail('schema_invalid');
  return value;
}

function parseMcpEnvelope(value: unknown): VerifiedPluginDeclaration[] {
  const envelope = record(value);
  exactKeys(envelope, ['schemaVersion', 'mcpServers']);
  if (envelope.schemaVersion !== 1 || !Array.isArray(envelope.mcpServers)) {
    return fail('schema_invalid');
  }
  if (envelope.mcpServers.length > MAX_DECLARATIONS) fail('schema_invalid');
  const seen = new Set<string>();
  return envelope.mcpServers.map((entry): VerifiedPluginDeclaration => {
    const declaration = record(entry);
    exactKeys(declaration, ['id', 'transport', 'runtime', 'requiredComponents']);
    const key = normalizeId(declaration.id);
    if (seen.has(key)) fail('schema_invalid');
    seen.add(key);
    if (declaration.transport !== 'stdio') fail('schema_invalid');
    const runtime = record(declaration.runtime);
    exactKeys(runtime, ['executable', 'relativeExecutable', 'args']);
    if (runtime.executable !== 'managed-package' || !Array.isArray(runtime.args)) {
      return fail('schema_invalid');
    }
    if (runtime.args.length > MAX_ARGUMENTS) fail('schema_invalid');
    const args = runtime.args.map((argument) => {
      if (
        typeof argument !== 'string' ||
        argument.includes('\0') ||
        Buffer.byteLength(argument, 'utf8') > MAX_ARGUMENT_BYTES
      ) {
        return fail('schema_invalid');
      }
      return argument;
    });
    if (!Array.isArray(declaration.requiredComponents)) fail('schema_invalid');
    if (declaration.requiredComponents.length > MAX_COMPONENTS) fail('schema_invalid');
    const requiredComponents = declaration.requiredComponents.map(normalizeId);
    if (new Set(requiredComponents).size !== requiredComponents.length) fail('schema_invalid');
    return {
      kind: 'mcp',
      key,
      transport: 'stdio',
      runtime: {
        executable: 'managed-package',
        relativeExecutable: normalizeRelativeExecutable(runtime.relativeExecutable),
        args,
      },
      requiredComponents,
    };
  });
}

function parseAppEnvelope(value: unknown): VerifiedPluginDeclaration[] {
  const envelope = record(value);
  exactKeys(envelope, ['schemaVersion', 'apps', 'hooks']);
  if (envelope.schemaVersion !== 1) fail('schema_invalid');
  if (envelope.apps === undefined && envelope.hooks === undefined) fail('schema_invalid');
  const apps = envelope.apps ?? [];
  const hooks = envelope.hooks ?? [];
  if (!Array.isArray(apps) || !Array.isArray(hooks)) fail('schema_invalid');
  if (apps.length > MAX_DECLARATIONS || hooks.length > MAX_DECLARATIONS) fail('schema_invalid');
  const seen = new Set<string>();
  const appInventory = apps.map((entry): UnsupportedAppDeclaration => {
    const app = record(entry);
    exactKeys(app, ['id']);
    const key = normalizeId(app.id);
    if (seen.has(key)) fail('schema_invalid');
    seen.add(key);
    return { kind: 'app', key, support: 'unsupported' };
  });
  const hookInventory = hooks.map((entry): UnsupportedHookDeclaration => {
    const hook = record(entry);
    exactKeys(hook, ['id', 'event', 'scopes', 'action']);
    const key = normalizeId(hook.id);
    if (seen.has(key)) fail('schema_invalid');
    seen.add(key);
    if (hook.event !== 'connector.status.changed' || !Array.isArray(hook.scopes)) {
      return fail('schema_invalid');
    }
    const scopes = [...hook.scopes].sort();
    if (
      scopes.length !== 2 ||
      scopes[0] !== 'connector.status.read' ||
      scopes[1] !== 'ui.notice.write'
    ) {
      return fail('schema_invalid');
    }
    const action = record(hook.action);
    exactKeys(action, ['type', 'code']);
    if (
      action.type !== 'show-status-notice' ||
      (action.code !== 'connector-ready' && action.code !== 'connector-degraded')
    ) {
      return fail('schema_invalid');
    }
    return {
      kind: 'hook',
      key,
      event: 'connector.status.changed',
      scopes: ['connector.status.read', 'ui.notice.write'],
      action: { type: 'show-status-notice', code: action.code },
      support: 'unsupported',
    };
  });
  return [...appInventory, ...hookInventory];
}

function toPosixPath(packageRoot: string, path: string): string {
  return relative(packageRoot, path).split(sep).join('/');
}

function inspectPackageFiles(packageRoot: string): PackageInventoryEntry[] {
  const entries: PackageInventoryEntry[] = [];
  let totalBytes = 0;
  const visit = (directory: string, expectedCanonicalPath: string): void => {
    const directorySnapshot = captureDirectorySnapshot(directory, expectedCanonicalPath);
    const children = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, 'en')
    );
    for (const child of children) {
      const path = join(directory, child.name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) fail('unsafe_file');
      if (stat.isDirectory()) {
        visit(path, join(directorySnapshot.canonicalPath, child.name));
        continue;
      }
      if (entries.length >= PLUGIN_PACKAGE_LIMITS.maxEntries) fail('file_too_large');
      const { bytes, stat: openedStat } = readStableRegularFile(
        path,
        PLUGIN_PACKAGE_LIMITS.maxExpandedFileBytes,
        join(directorySnapshot.canonicalPath, child.name)
      );
      totalBytes += bytes.length;
      if (totalBytes > PLUGIN_PACKAGE_LIMITS.maxExpandedBytes) fail('file_too_large');
      entries.push({
        path: toPosixPath(packageRoot, path),
        kind: 'regular-file',
        executable: (openedStat.mode & 0o111n) !== 0n,
        byteLength: bytes.length,
        byteDigest: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    revalidateDirectorySnapshot(directory, directorySnapshot);
  };
  visit(packageRoot, realpathSync(packageRoot));
  return entries.sort((left, right) =>
    Buffer.compare(Buffer.from(left.path, 'utf8'), Buffer.from(right.path, 'utf8'))
  );
}

function packageDigest(entries: readonly PackageInventoryEntry[]): string {
  const rows = entries
    .map((entry) =>
      JSON.stringify([
        entry.path,
        entry.kind,
        entry.executable ? 1 : 0,
        entry.byteLength,
        entry.byteDigest,
      ])
    )
    .join('\n');
  return createHash('sha256').update(`newcc-plugin-inventory-v1\0${rows}`, 'utf8').digest('hex');
}

function declarationDigest(files: ReadonlyMap<string, Buffer | null>): string {
  const digest = createHash('sha256').update('newcc-plugin-declarations-v1\0', 'utf8');
  for (const name of DECLARATION_NAMES) {
    const bytes = files.get(name) ?? null;
    const nameBytes = Buffer.from(name, 'utf8');
    const nameLength = Buffer.alloc(4);
    nameLength.writeUInt32BE(nameBytes.length);
    const byteLength = Buffer.alloc(8);
    byteLength.writeBigUInt64BE(BigInt(bytes?.length ?? 0));
    digest.update(Buffer.from([bytes ? 1 : 0]));
    digest.update(nameLength);
    digest.update(nameBytes);
    digest.update(byteLength);
    if (bytes) digest.update(bytes);
  }
  return digest.digest('hex');
}

export function inspectPluginPackageDeclarations(
  managedRoot: ManagedPluginStorageRoot,
  packageRoot: string
): InspectedPluginPackageDeclarations {
  const directPackageRoot = assertDirectPackageRoot(managedRoot, packageRoot);
  const packageSnapshot = captureDirectorySnapshot(
    directPackageRoot,
    join(managedRoot.canonicalPath, directPackageRoot.split(sep).at(-1)!)
  );
  const files = new Map<string, Buffer | null>();
  const declarations: VerifiedPluginDeclaration[] = [];
  for (const name of DECLARATION_NAMES) {
    const bytes = readDeclarationCandidate(managedRoot, directPackageRoot, name);
    files.set(name, bytes);
    if (!bytes) continue;
    const value = decodeJson(bytes);
    assertJsonBounds(value);
    declarations.push(
      ...(name === '.app.json' ? parseAppEnvelope(value) : parseMcpEnvelope(value))
    );
  }
  const declarationKeys = new Set<string>();
  for (const declaration of declarations) {
    const key = `${declaration.kind}:${declaration.key}`;
    if (declarationKeys.has(key)) fail('schema_invalid');
    declarationKeys.add(key);
  }
  let packageEntries: PackageInventoryEntry[];
  try {
    packageEntries = inspectPackageFiles(directPackageRoot);
  } catch (error) {
    if (error instanceof PluginDeclarationError) throw error;
    return fail('unsafe_file');
  }
  if (packageEntries.some((entry) => !SAFE_DIGEST.test(entry.byteDigest))) fail('unsafe_file');
  for (const declaration of declarations) {
    if (declaration.kind === 'mcp') {
      const executable = packageEntries.find(
        (entry) => entry.path === declaration.runtime.relativeExecutable
      );
      if (!executable || (process.platform !== 'win32' && !executable.executable)) {
        fail('schema_invalid');
      }
    }
  }
  revalidateDirectorySnapshot(directPackageRoot, packageSnapshot);
  assertManagedPluginStorageRoot(managedRoot);
  return {
    packageDigest: packageDigest(packageEntries),
    declarationDigest: declarationDigest(files),
    packageEntries,
    declarations,
  };
}
