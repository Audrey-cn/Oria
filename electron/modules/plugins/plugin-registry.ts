/**
 * Plugin registry: core list/enable/query methods, registry read/write,
 * and bundled-reference merge logic.
 *
 * Path helpers live in plugin-paths.ts, manifest parsing in plugin-manifest.ts,
 * and marketplace scanning in plugin-marketplace.ts.
 */

import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from 'fs';
import { createHash, randomUUID } from 'crypto';
import { basename, dirname, join } from 'path';
import * as electron from 'electron';
import { ensureParentDir } from '../../shared/fs-utils';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import { toolRegistryService } from '../tool-registry';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';
import type { PluginSkillSource } from '../skill-injector';
import {
  assertManagedPluginStoragePath,
  prepareManagedPluginStorageRoot,
  type ManagedPluginStorageRoot,
} from './plugin-package-security';
import { inspectPluginPackageDeclarations } from './plugin-declaration-parser';
import type { DeclarationProvenance, PluginDeclarationSourceKind } from '../connectors/types';
import type { ConnectorOwner, InternalConnectorOwnerId } from '../connectors/types';
import type {
  MainPluginRegistry,
  MarketplaceSource,
  PersistedPluginRecordV2,
  PersistedVerifiedPluginRecordV2,
  PluginItem,
  PluginPolicy,
  PluginRegistry,
  PluginManifest,
  RendererMarketplaceSource,
  RendererMarketplacePluginEntry,
  RendererMarketplaceUnsupportedCapability,
  RendererPluginDetails,
  RendererPluginItem,
  RendererPluginManifest,
  SkillDefinition,
} from './types';

import {
  discoverCodexBundledSources,
  discoverTrustedCodexBundledSources,
  latestCodexBundledSource,
  assertValidPluginId,
  localPluginsRoot,
  now,
  registryPath,
  codexPluginCacheRoot,
} from './plugin-paths';
import { enrichPlugin, findPluginManifestPath, readLocalPluginMetadata } from './plugin-manifest';
import {
  codexBundledMarketplaceEntries,
  codexCacheMarketplaceEntries,
  scanLocalMarketplaceSource,
  type MarketplacePluginEntry,
} from './plugin-marketplace';

// ─── Re-exports (preserve public API) ───

export type { CodexBundledSource } from './plugin-paths';
export {
  codexPluginCacheRoot,
  discoverCodexBundledSources,
  discoverTrustedCodexBundledSources,
  gitClonePathForSource,
  latestCodexBundledSource,
  localPluginsRoot,
  marketplaceCacheRoot,
  normalizeId,
  now,
  registryPath,
  sourceToLocalPath,
  assertValidPluginId,
} from './plugin-paths';

export {
  enrichPlugin,
  findPluginManifestPath,
  parseYamlFrontmatter,
  pluginManifestCandidates,
  readLocalPluginMetadata,
  readManifestString,
  readPluginManifest,
  readRawPluginManifest,
  readStringArray,
} from './plugin-manifest';

export type { MarketplacePluginEntry } from './plugin-marketplace';
export {
  codexBundledMarketplaceEntries,
  codexCacheMarketplaceEntries,
  marketplaceSourceName,
  codexCachedPluginRoots,
  findCodexBundledPluginRoot,
  findCodexCachedPluginRoot,
  findLocalMarketplacePluginRoot,
  isGitMarketplaceSource,
  listLocalMarketplacePluginRoots,
  manifestAuthor,
  mapCodexCategory,
  marketplaceSourceKind,
  marketplaceSourceLocalPath,
  normalizeGitSourceUrl,
  normalizeMarketplaceSources,
  readPluginCompatibility,
  scanLocalMarketplaceSource,
} from './plugin-marketplace';

// ─── Registry Read/Write ───

export class PluginRegistryReadError extends Error {
  constructor(
    readonly filePath: string,
    detail: string
  ) {
    super(`Failed to read plugin registry at "${filePath}": ${detail}`);
    this.name = 'PluginRegistryReadError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lstatIfPresent(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function assertDirectoryWithoutLink(path: string, label: string, required: boolean): void {
  const stat = lstatIfPresent(path);
  if (!stat) {
    if (required) throw new Error(`${label} does not exist.`);
    return;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory, not a link or special file.`);
  }
}

function assertLocalPluginPath(id: string, pluginPath: string): void {
  const pluginsRoot = localPluginsRoot();
  const expectedPath = join(pluginsRoot, id);
  if (pluginPath !== expectedPath) {
    throw new Error(`Local plugin "${id}" must use its canonical managed package path.`);
  }

  if (!lstatIfPresent(pluginsRoot)) return;
  const managedRoot = prepareManagedPluginStorageRoot(pluginsRoot);
  assertManagedPluginStoragePath(managedRoot, pluginPath, {
    allowMissing: true,
    requireDirectory: true,
  });
}

function isTrustedBundledPluginPath(id: string, pluginPath: string): boolean {
  return discoverTrustedCodexBundledSources().some((source) => {
    if (pluginPath !== join(source.pluginsRoot, id)) return false;
    try {
      assertDirectoryWithoutLink(source.bundledRoot, 'Bundled plugin resource root', true);
      assertDirectoryWithoutLink(source.pluginsRoot, 'Bundled plugins root', true);
      assertDirectoryWithoutLink(pluginPath, `Bundled plugin "${id}" package`, true);
      return dirname(realpathSync(pluginPath)) === realpathSync(source.pluginsRoot);
    } catch {
      return false;
    }
  });
}

function assertPersistedPluginEntry(value: unknown, index: number): asserts value is PluginItem {
  if (!isRecord(value)) throw new Error(`Plugin entry ${index} must be an object.`);
  const allowedPluginFields = new Set([
    'id',
    'name',
    'description',
    'source',
    'enabled',
    'status',
    'path',
    'version',
    'marketplaceSourceId',
    'updatedAt',
    'policy',
    'manifest',
    'manifestError',
  ]);
  if (Object.keys(value).some((key) => !allowedPluginFields.has(key))) {
    throw new Error(`Plugin entry ${index} contains an unknown field.`);
  }

  const id = assertValidPluginId(value.id, `Plugin entry ${index} id`);
  if (typeof value.name !== 'string' || !value.name.trim()) {
    throw new Error(`Plugin entry ${index} must contain a non-empty name.`);
  }
  if (typeof value.description !== 'string') {
    throw new Error(`Plugin entry ${index} must contain a description string.`);
  }
  if (value.source !== 'local' && value.source !== 'bundled-reference') {
    throw new Error(`Plugin entry ${index} contains an invalid source.`);
  }
  if (typeof value.enabled !== 'boolean') {
    throw new Error(`Plugin entry ${index} enabled must be a boolean.`);
  }
  if (value.status !== 'available' && value.status !== 'missing' && value.status !== 'disabled') {
    throw new Error(`Plugin entry ${index} contains an invalid status.`);
  }
  if (typeof value.path !== 'string' || !value.path) {
    throw new Error(`Plugin entry ${index} must contain a package path.`);
  }
  if (typeof value.updatedAt !== 'string' || !value.updatedAt) {
    throw new Error(`Plugin entry ${index} must contain an updatedAt timestamp.`);
  }
  if (value.marketplaceSourceId !== undefined) {
    assertValidPluginId(value.marketplaceSourceId, `Plugin entry ${index} marketplace source id`);
  }

  if (value.source === 'local') {
    assertLocalPluginPath(id, value.path);
  } else if (!isTrustedBundledPluginPath(id, value.path)) {
    throw new Error(`Bundled plugin "${id}" is outside the trusted bundled resource roots.`);
  }
}

export function createUnverifiedPluginRecordV2(plugin: PluginItem): PersistedPluginRecordV2 {
  return {
    schemaVersion: 2,
    integrity: 'unverified',
    plugin,
    inventory: { schemaVersion: 1, packageEntries: [], declarations: [] },
  };
}

function assertDigest(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error(`${label} must be a SHA-256 digest.`);
  }
}

function assertProvenance(
  value: unknown,
  plugin: PluginItem,
  index: number
): asserts value is DeclarationProvenance {
  if (!isRecord(value)) throw new Error(`Plugin record ${index} provenance must be an object.`);
  const allowed = new Set([
    'ownerId',
    'pluginId',
    'installedVersion',
    'packageDigest',
    'declarationDigest',
    'sourceKind',
    'installationKind',
    'marketplaceSourceId',
    'sourceRevision',
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error(`Plugin record ${index} provenance contains an unknown field.`);
  }
  if (typeof value.ownerId !== 'string' || !/^owner_[a-f0-9]{64}$/.test(value.ownerId)) {
    throw new Error(`Plugin record ${index} owner is invalid.`);
  }
  if (value.pluginId !== plugin.id || value.installedVersion !== plugin.version) {
    throw new Error(`Plugin record ${index} provenance does not match its plugin.`);
  }
  assertDigest(value.packageDigest, `Plugin record ${index} package digest`);
  assertDigest(value.declarationDigest, `Plugin record ${index} declaration digest`);
  if (value.sourceKind !== 'local' && value.sourceKind !== 'marketplace') {
    throw new Error(`Plugin record ${index} source kind is invalid.`);
  }
  if (value.installationKind !== (value.sourceKind === 'local' ? 'local-path' : 'marketplace')) {
    throw new Error(`Plugin record ${index} installation kind is invalid.`);
  }
  if (value.sourceKind === 'local') {
    if (
      value.marketplaceSourceId !== undefined ||
      value.sourceRevision !== undefined ||
      plugin.marketplaceSourceId !== undefined
    ) {
      throw new Error(`Plugin record ${index} local provenance contains marketplace fields.`);
    }
  } else {
    if (
      typeof value.marketplaceSourceId !== 'string' ||
      value.marketplaceSourceId !== plugin.marketplaceSourceId
    ) {
      throw new Error(`Plugin record ${index} marketplace source does not match its plugin.`);
    }
    if (
      value.sourceRevision !== undefined &&
      (typeof value.sourceRevision !== 'string' || !/^[a-f0-9]{40,64}$/.test(value.sourceRevision))
    ) {
      throw new Error(`Plugin record ${index} marketplace revision is invalid.`);
    }
  }
}

function assertPersistedPluginRecord(
  value: unknown,
  index: number
): asserts value is PersistedPluginRecordV2 {
  if (!isRecord(value)) throw new Error(`Plugin record ${index} must be an object.`);
  if (value.schemaVersion !== 2) throw new Error(`Plugin record ${index} version is unsupported.`);
  const allowedRecordFields =
    value.integrity === 'verified'
      ? new Set(['schemaVersion', 'integrity', 'plugin', 'provenance', 'inventory'])
      : new Set(['schemaVersion', 'integrity', 'plugin', 'inventory']);
  if (Object.keys(value).some((key) => !allowedRecordFields.has(key))) {
    throw new Error(`Plugin record ${index} contains an unknown field.`);
  }
  assertPersistedPluginEntry(value.plugin, index);
  if (!isRecord(value.inventory) || value.inventory.schemaVersion !== 1) {
    throw new Error(`Plugin record ${index} inventory is invalid.`);
  }
  const allowedInventoryFields =
    value.integrity === 'verified'
      ? new Set(['schemaVersion', 'provenance', 'packageEntries', 'declarations'])
      : new Set(['schemaVersion', 'packageEntries', 'declarations']);
  if (Object.keys(value.inventory).some((key) => !allowedInventoryFields.has(key))) {
    throw new Error(`Plugin record ${index} inventory contains an unknown field.`);
  }
  if (
    !Array.isArray(value.inventory.packageEntries) ||
    !Array.isArray(value.inventory.declarations)
  ) {
    throw new Error(`Plugin record ${index} inventory arrays are invalid.`);
  }
  if (value.integrity === 'unverified') {
    if (
      value.provenance !== undefined ||
      value.inventory.packageEntries.length !== 0 ||
      value.inventory.declarations.length !== 0
    ) {
      throw new Error(`Plugin record ${index} unverified inventory must be empty.`);
    }
    return;
  }
  if (value.integrity !== 'verified') {
    throw new Error(`Plugin record ${index} integrity state is invalid.`);
  }
  assertProvenance(value.provenance, value.plugin, index);
  if (
    !isRecord(value.inventory.provenance) ||
    JSON.stringify(value.inventory.provenance) !== JSON.stringify(value.provenance)
  ) {
    throw new Error(`Plugin record ${index} inventory provenance is invalid.`);
  }
}

function assertOptionalMarketplaceString(value: unknown, field: string, index: number): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value) {
    throw new Error(`Marketplace source ${index} ${field} must be a non-empty trimmed string.`);
  }
}

function assertPersistedMarketplaceSource(
  value: unknown,
  index: number
): asserts value is MarketplaceSource {
  if (!isRecord(value)) throw new Error(`Marketplace source ${index} must be an object.`);

  assertValidPluginId(value.id, `Marketplace source ${index} id`);
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.trim() !== value.name) {
    throw new Error(`Marketplace source ${index} must contain a non-empty trimmed name.`);
  }
  if (
    typeof value.source !== 'string' ||
    !value.source.trim() ||
    value.source.trim() !== value.source
  ) {
    throw new Error(`Marketplace source ${index} must contain a non-empty trimmed source.`);
  }
  if (value.kind !== 'local' && value.kind !== 'git') {
    throw new Error(`Marketplace source ${index} contains an invalid kind.`);
  }
  if (!Number.isSafeInteger(value.pluginCount) || Number(value.pluginCount) < 0) {
    throw new Error(`Marketplace source ${index} contains an invalid pluginCount.`);
  }
  if (typeof value.canUpgrade !== 'boolean' || typeof value.canRemove !== 'boolean') {
    throw new Error(`Marketplace source ${index} contains invalid lifecycle flags.`);
  }

  for (const field of [
    'refName',
    'sparsePaths',
    'localPath',
    'addedAt',
    'lastRefreshAt',
    'lastCommit',
    'remoteCommit',
  ] as const) {
    assertOptionalMarketplaceString(value[field], field, index);
  }
  if (value.error !== undefined && typeof value.error !== 'string') {
    throw new Error(`Marketplace source ${index} error must be a string.`);
  }
}

const RETIRED_METADATA_ONLY_PLUGIN_IDS = new Set(['playwright-browser', 'mcp-inspector']);

function isRetiredMetadataOnlyPlugin(value: unknown, index: number): boolean {
  if (
    !isRecord(value) ||
    value.source !== 'local' ||
    value.path !== undefined ||
    typeof value.id !== 'string' ||
    !RETIRED_METADATA_ONLY_PLUGIN_IDS.has(value.id)
  ) {
    return false;
  }
  assertPersistedPluginEntry({ ...value, path: join(localPluginsRoot(), value.id) }, index);
  return true;
}

function parseLegacyPluginRegistry(value: unknown): {
  plugins: PluginItem[];
  marketplaceSources?: MarketplaceSource[];
} {
  if (!isRecord(value)) throw new Error('Expected a JSON object.');
  if (!Array.isArray(value.plugins)) throw new Error('Expected a plugins array.');
  const plugins = value.plugins.filter((plugin, index) => {
    if (isRetiredMetadataOnlyPlugin(plugin, index)) return false;
    assertPersistedPluginEntry(plugin, index);
    return true;
  }) as PluginItem[];
  if (value.marketplaceSources !== undefined && !Array.isArray(value.marketplaceSources)) {
    throw new Error('Expected marketplaceSources to be an array.');
  }
  value.marketplaceSources?.forEach(assertPersistedMarketplaceSource);
  return {
    plugins,
    marketplaceSources: value.marketplaceSources as MarketplaceSource[] | undefined,
  };
}

function assertLegacyPluginRegistry(value: unknown): asserts value is {
  plugins: PluginItem[];
  marketplaceSources?: MarketplaceSource[];
} {
  const parsed = parseLegacyPluginRegistry(value);
  if (parsed.plugins.length !== (value as { plugins: unknown[] }).plugins.length) {
    throw new Error('Retired metadata-only plugins must be migrated before writing.');
  }
}

interface PersistedPluginRegistryV2 {
  schemaVersion: 2;
  plugins: PersistedPluginRecordV2[];
  marketplaceSources?: MarketplaceSource[];
}

function ownerIdFor(
  provenance: Omit<DeclarationProvenance, 'ownerId'>
): DeclarationProvenance['ownerId'] {
  const digest = createHash('sha256')
    .update('newcc-plugin-owner-v1\0', 'utf8')
    .update(JSON.stringify(provenance), 'utf8')
    .digest('hex');
  return `owner_${digest}` as DeclarationProvenance['ownerId'];
}

export function createPersistedPluginRecordV2(options: {
  managedRoot: ManagedPluginStorageRoot;
  packageRoot: string;
  plugin: PluginItem;
  sourceKind: PluginDeclarationSourceKind;
  marketplaceSourceId?: string;
  sourceRevision?: string;
}): PersistedVerifiedPluginRecordV2 {
  const version = options.plugin.version;
  if (!version) throw new Error('Verified plugin provenance requires an installed version.');
  if (options.sourceKind === 'local') {
    if (options.marketplaceSourceId !== undefined || options.sourceRevision !== undefined) {
      throw new Error('Local plugin provenance cannot contain marketplace source fields.');
    }
  } else if (
    !options.marketplaceSourceId ||
    options.plugin.marketplaceSourceId !== options.marketplaceSourceId
  ) {
    throw new Error('Marketplace plugin provenance requires its recorded source id.');
  }
  if (options.sourceRevision !== undefined && !/^[a-f0-9]{40,64}$/.test(options.sourceRevision)) {
    throw new Error('Marketplace source revision must be a validated Git object id.');
  }
  const inspected = inspectPluginPackageDeclarations(options.managedRoot, options.packageRoot);
  const provenanceWithoutOwner: Omit<DeclarationProvenance, 'ownerId'> = {
    pluginId: options.plugin.id,
    installedVersion: version,
    packageDigest: inspected.packageDigest,
    declarationDigest: inspected.declarationDigest,
    sourceKind: options.sourceKind,
    installationKind: options.sourceKind === 'local' ? 'local-path' : 'marketplace',
    marketplaceSourceId: options.marketplaceSourceId,
    sourceRevision: options.sourceRevision,
  };
  const provenance: DeclarationProvenance = {
    ownerId: ownerIdFor(provenanceWithoutOwner),
    ...provenanceWithoutOwner,
  };
  return {
    schemaVersion: 2,
    integrity: 'verified',
    plugin: options.plugin,
    provenance,
    inventory: {
      schemaVersion: 1,
      provenance,
      packageEntries: inspected.packageEntries,
      declarations: inspected.declarations,
    },
  };
}

export function assertPersistedPluginRecordIntegrity(
  managedRoot: ManagedPluginStorageRoot,
  record: PersistedVerifiedPluginRecordV2,
  expected: { sourceRevision?: string } = {}
): void {
  assertPersistedPluginRecord(record, 0);
  if (record.integrity !== 'verified') throw new Error('Plugin adapter integrity is unverified.');
  if (
    expected.sourceRevision !== undefined &&
    record.provenance.sourceRevision !== expected.sourceRevision
  ) {
    throw new Error('Plugin marketplace source revision does not match verified provenance.');
  }
  // Full re-verification reads and hashes every package file; on the hot
  // registry-read path it is skipped while the package tree fingerprint
  // (recursive lstat mtimes/sizes) is unchanged. Any content change alters an
  // mtime, so tampering still forces the full digest comparison below.
  const packageRoot = record.plugin.path!;
  const fingerprint = packageTreeFingerprint(packageRoot);
  const cached = fingerprint ? INTEGRITY_CACHE.get(packageRoot) : undefined;
  if (cached && cached.fingerprint === fingerprint) {
    assertIntegrityMatches(record, cached);
    return;
  }
  const rebuilt = createPersistedPluginRecordV2({
    managedRoot,
    packageRoot,
    plugin: record.plugin,
    sourceKind: record.provenance.sourceKind,
    marketplaceSourceId: record.provenance.marketplaceSourceId,
    sourceRevision: record.provenance.sourceRevision,
  });
  const verified: VerifiedIntegrityFingerprint = {
    fingerprint: fingerprint ?? '',
    ownerId: rebuilt.provenance.ownerId,
    packageDigest: rebuilt.provenance.packageDigest,
    declarationDigest: rebuilt.provenance.declarationDigest,
    inventoryJson: JSON.stringify(rebuilt.inventory),
  };
  assertIntegrityMatches(record, verified);
  if (fingerprint) INTEGRITY_CACHE.set(packageRoot, verified);
}

interface VerifiedIntegrityFingerprint {
  fingerprint: string;
  ownerId: DeclarationProvenance['ownerId'];
  packageDigest: string;
  declarationDigest: string;
  inventoryJson: string;
}

const INTEGRITY_CACHE = new Map<string, VerifiedIntegrityFingerprint>();

function assertIntegrityMatches(
  record: PersistedVerifiedPluginRecordV2,
  verified: VerifiedIntegrityFingerprint
): void {
  if (
    verified.ownerId !== record.provenance.ownerId ||
    verified.packageDigest !== record.provenance.packageDigest ||
    verified.declarationDigest !== record.provenance.declarationDigest ||
    verified.inventoryJson !== JSON.stringify(record.inventory)
  ) {
    throw new Error('Plugin package integrity does not match verified provenance.');
  }
}

/**
 * Cheap tamper detector for a plugin package tree: recursive lstat walk
 * capturing relative path, size, mtime, and mode. Returns null when the tree
 * cannot be fingerprinted safely (symlink, unreadable entry) so the caller
 * falls back to full verification.
 */
function packageTreeFingerprint(packageRoot: string): string | null {
  const rows: string[] = [];
  let failed = false;
  const visit = (directory: string): void => {
    if (failed) return;
    let entries: Dirent[];
    try {
      // encoding 显式 utf-8：新版 @types/node 下 withFileTypes 默认泛型为
      // Dirent<Buffer>，显式编码保证 Dirent<string>（entry.name: string）。
      entries = readdirSync(directory, { withFileTypes: true, encoding: 'utf-8' });
    } catch {
      failed = true;
      return;
    }
    for (const entry of entries) {
      const entryPath = join(directory, entry.name);
      try {
        const stat = lstatSync(entryPath, { throwIfNoEntry: false });
        if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
          failed = true;
          return;
        }
        rows.push(
          JSON.stringify([entryPath.slice(packageRoot.length), stat.size, stat.mtimeMs, stat.mode])
        );
        if (stat.isDirectory()) visit(entryPath);
      } catch {
        failed = true;
        return;
      }
    }
  };
  visit(packageRoot);
  if (failed) return null;
  return rows.sort().join('\n');
}

export function readRegistry(): MainPluginRegistry {
  const filePath = registryPath();
  if (!existsSync(filePath)) {
    return { plugins: [], persistedRecords: [] };
  }

  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!isRecord(parsed)) throw new Error('Expected a JSON object.');
    if (parsed.schemaVersion === undefined) {
      const legacy = parseLegacyPluginRegistry(parsed);
      return {
        plugins: legacy.plugins,
        persistedRecords: legacy.plugins.map(createUnverifiedPluginRecordV2),
        marketplaceSources: legacy.marketplaceSources,
        needsMigration: true,
      };
    }
    if (parsed.schemaVersion !== 2) throw new Error('Unsupported plugin registry schema version.');
    if (!Array.isArray(parsed.plugins)) throw new Error('Expected a plugins array.');
    parsed.plugins.forEach(assertPersistedPluginRecord);
    if (parsed.marketplaceSources !== undefined && !Array.isArray(parsed.marketplaceSources)) {
      throw new Error('Expected marketplaceSources to be an array.');
    }
    parsed.marketplaceSources?.forEach(assertPersistedMarketplaceSource);
    const persisted = parsed as unknown as PersistedPluginRegistryV2;
    const managedRoot = persisted.plugins.some(
      (record) => record.integrity === 'verified' && record.plugin.source === 'local'
    )
      ? prepareManagedPluginStorageRoot(localPluginsRoot())
      : undefined;
    for (const record of persisted.plugins) {
      if (record.integrity !== 'verified') continue;
      if (!managedRoot || record.plugin.source !== 'local') {
        throw new Error('Verified plugin package is not rooted in managed local storage.');
      }
      assertPersistedPluginRecordIntegrity(managedRoot, record);
    }
    return {
      plugins: persisted.plugins.map((record) => record.plugin),
      persistedRecords: persisted.plugins,
      marketplaceSources: persisted.marketplaceSources,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new PluginRegistryReadError(filePath, detail);
  }
}

export function writeRegistry(
  registry: MainPluginRegistry | { plugins: PluginItem[]; marketplaceSources?: MarketplaceSource[] }
): void {
  assertLegacyPluginRegistry(registry);
  const priorRecords = 'persistedRecords' in registry ? registry.persistedRecords : [];
  const records = registry.plugins.map((plugin) => {
    const existing = priorRecords.find(
      (record) => record.plugin.id === plugin.id && record.plugin.source === plugin.source
    );
    return existing ? { ...existing, plugin } : createUnverifiedPluginRecordV2(plugin);
  });
  records.forEach(assertPersistedPluginRecord);
  const filePath = registryPath();
  ensureParentDir(filePath);
  const temporaryPath = join(
    dirname(filePath),
    `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`
  );
  try {
    writeFileSync(
      temporaryPath,
      JSON.stringify(
        {
          schemaVersion: 2,
          plugins: records,
          marketplaceSources: registry.marketplaceSources ?? [],
        } satisfies PersistedPluginRegistryV2,
        null,
        2
      ),
      {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      }
    );
    renameSync(temporaryPath, filePath);
    chmodSync(filePath, 0o600);
    fsyncFileSync(filePath);
    fsyncDirectorySync(dirname(filePath));
  } catch (error) {
    try {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    } catch {
      // Preserve the primary persistence failure.
    }
    throw error;
  }
}

function backupLegacyRegistry(): void {
  const sourcePath = registryPath();
  const backupPath = join(dirname(sourcePath), 'plugins.legacy-v1.backup.json');
  if (existsSync(backupPath)) return;
  writeFileSync(backupPath, readFileSync(sourcePath, 'utf8'), {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  chmodSync(backupPath, 0o600);
}

function backfillVerifiedManagedPackages(registry: MainPluginRegistry): MainPluginRegistry {
  let changed = registry.needsMigration === true;
  const managedRoot = registry.persistedRecords.some((record) => record.plugin.source === 'local')
    ? prepareManagedPluginStorageRoot(localPluginsRoot())
    : undefined;
  const persistedRecords = registry.persistedRecords.map((record) => {
    if (record.integrity === 'verified' || !managedRoot || record.plugin.source !== 'local') {
      return record;
    }
    try {
      const inspected = inspectPluginPackageDeclarations(managedRoot, record.plugin.path!);
      if (inspected.declarations.length === 0) return record;
      const verified = createPersistedPluginRecordV2({
        managedRoot,
        packageRoot: record.plugin.path!,
        plugin: record.plugin,
        sourceKind: record.plugin.marketplaceSourceId ? 'marketplace' : 'local',
        marketplaceSourceId: record.plugin.marketplaceSourceId,
      });
      changed = true;
      return verified;
    } catch {
      return record;
    }
  });
  const result: MainPluginRegistry = {
    plugins: persistedRecords.map((record) => record.plugin),
    persistedRecords,
    marketplaceSources: registry.marketplaceSources,
  };
  if (changed) {
    if (registry.needsMigration) backupLegacyRegistry();
    writeRegistry(result);
  }
  return result;
}

export function readAndBackfillRegistry(): MainPluginRegistry {
  return backfillVerifiedManagedPackages(readRegistry());
}

/** Main-process-only resolver used by ConnectorBroker rehydrate/activation. */
export function resolveVerifiedConnectorOwner(
  ownerId: InternalConnectorOwnerId
): ConnectorOwner | undefined {
  const registry = readRegistry();
  const record = registry.persistedRecords.find(
    (candidate) => candidate.integrity === 'verified' && candidate.provenance.ownerId === ownerId
  );
  if (!record || record.integrity !== 'verified' || !record.plugin.path) return undefined;
  assertPersistedPluginRecordIntegrity(prepareManagedPluginStorageRoot(localPluginsRoot()), record);
  return {
    ownerId: record.provenance.ownerId,
    pluginId: record.plugin.id,
    packageRoot: record.plugin.path,
    packageDigest: record.provenance.packageDigest,
    declarationDigest: record.provenance.declarationDigest,
    enabled: record.plugin.enabled,
    inventory: record.inventory,
  };
}

function serializeManifest(
  manifest: PluginManifest | undefined
): RendererPluginManifest | undefined {
  if (!manifest) return undefined;
  return {
    name: manifest.name,
    version: manifest.version,
    displayName: manifest.displayName,
    shortDescription: manifest.shortDescription,
    longDescription: manifest.longDescription,
    capabilities: [...manifest.capabilities],
    category: manifest.category,
    brandColor: manifest.brandColor,
    defaultPrompt: manifest.defaultPrompt.map((prompt) => ({
      title: prompt.title,
      description: prompt.description,
    })),
    permissions: [...manifest.permissions],
    tools: [...manifest.tools],
    skills: manifest.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
    })),
  };
}

export function serializeMarketplaceSourceForRenderer(
  source: MarketplaceSource
): RendererMarketplaceSource {
  return {
    id: source.id,
    name: source.name,
    kind: source.kind,
    pluginCount: source.pluginCount,
    canUpgrade: source.canUpgrade,
    canRemove: source.canRemove,
    addedAt: source.addedAt,
    lastRefreshAt: source.lastRefreshAt,
    error: source.error
      ? {
          code: 'marketplace_unavailable',
          message: 'Marketplace source is unavailable.',
        }
      : undefined,
  };
}

const RENDERER_MARKETPLACE_CAPABILITIES = new Set<RendererMarketplaceUnsupportedCapability>([
  'agents',
  'apps',
  'browserExtensions',
  'commands',
  'hooks',
  'mcpServers',
  'manifest',
]);

export function serializeMarketplacePluginForRenderer(
  entry: MarketplacePluginEntry & { installed: boolean }
): RendererMarketplacePluginEntry {
  const unsupportedCapabilities = entry.unsupportedCapabilities?.flatMap(
    (capability): RendererMarketplaceUnsupportedCapability[] => {
      if (capability.startsWith('unknown:')) return ['unknown'];
      return RENDERER_MARKETPLACE_CAPABILITIES.has(
        capability as RendererMarketplaceUnsupportedCapability
      )
        ? [capability as RendererMarketplaceUnsupportedCapability]
        : [];
    }
  );
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    category: entry.category,
    version: entry.version,
    author: entry.author,
    installation: entry.installation,
    authentication: entry.authentication,
    installed: entry.installed,
    downloads: entry.downloads,
    rating: entry.rating,
    tags: [...entry.tags],
    sourceId: entry.sourceId,
    sourceName: entry.sourceName,
    tools: entry.tools ? [...entry.tools] : undefined,
    skills: entry.skills ? [...entry.skills] : undefined,
    compatibility: entry.compatibility,
    unsupportedCapabilities:
      unsupportedCapabilities && unsupportedCapabilities.length > 0
        ? [...new Set(unsupportedCapabilities)]
        : undefined,
  };
}

export function serializePluginForRenderer(plugin: PluginItem): RendererPluginItem {
  return {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description,
    source: plugin.source,
    enabled: plugin.enabled,
    status: plugin.status,
    path: plugin.path,
    version: plugin.version,
    marketplaceSourceId: plugin.marketplaceSourceId,
    updatedAt: plugin.updatedAt,
    policy: plugin.policy
      ? {
          installation: plugin.policy.installation,
          authentication: plugin.policy.authentication,
        }
      : undefined,
    manifest: serializeManifest(plugin.manifest),
    error: plugin.manifestError
      ? { code: 'manifest_unavailable', message: 'Plugin manifest is unavailable.' }
      : undefined,
  };
}

export function serializePluginDetailsForRenderer(plugin: PluginItem): RendererPluginDetails {
  const rendered = serializePluginForRenderer(plugin);
  return {
    ...rendered,
    tools: [...(rendered.manifest?.tools ?? [])],
    skills: (rendered.manifest?.skills ?? []).map((skill) => ({ ...skill })),
    executionStats: { totalCalls: 0, lastCalledAt: undefined },
  };
}

// ─── Registry Merge & Sync ───

function bundledReferencePlugins(): Array<
  Pick<PluginItem, 'id' | 'name' | 'description' | 'source' | 'path' | 'version'>
> {
  const source = latestCodexBundledSource();
  if (!source) return [];

  return ['browser', 'chrome', 'computer-use', 'latex'].flatMap((id) => {
    const pluginPath = join(source.pluginsRoot, id);
    if (!findPluginManifestPath(pluginPath)) return [];
    try {
      const metadata = readLocalPluginMetadata(pluginPath);
      return [
        {
          id: metadata.id || id,
          name: metadata.name,
          description: metadata.description,
          source: 'bundled-reference' as const,
          path: pluginPath,
          version: metadata.version || source.version || 'reference',
        },
      ];
    } catch {
      return [];
    }
  });
}

export function readMarketplacePolicies(bundledRoot?: string): Map<string, PluginPolicy> {
  if (!bundledRoot) return new Map();

  const marketplacePath = join(bundledRoot, '.agents', 'plugins', 'marketplace.json');
  const policies = new Map<string, PluginPolicy>();

  try {
    if (!existsSync(marketplacePath)) return policies;
    const raw = JSON.parse(readFileSync(marketplacePath, 'utf-8')) as Record<string, unknown>;
    const plugins = raw.plugins;
    if (!Array.isArray(plugins)) return policies;

    for (const entry of plugins) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const name = typeof record.name === 'string' ? record.name : '';
      const policy = record.policy as
        { installation?: string; authentication?: string } | undefined;
      if (!name || !policy) continue;

      const installation =
        policy.installation === 'AVAILABLE' ||
        policy.installation === 'ON_REQUEST' ||
        policy.installation === 'NOT_AVAILABLE'
          ? policy.installation
          : undefined;
      const authentication =
        policy.authentication === 'NONE' ||
        policy.authentication === 'ON_INSTALL' ||
        policy.authentication === 'ON_USE'
          ? policy.authentication
          : undefined;

      if (installation && authentication) {
        policies.set(name, { installation, authentication });
      }
    }
  } catch {
    // marketplace.json not available or malformed; continue without policies
  }

  return policies;
}

export function mergeWithBundledReferences(storedPlugins: PluginItem[]): PluginItem[] {
  const byId = new Map(storedPlugins.map((plugin) => [plugin.id, plugin]));
  const localIds = new Set(
    storedPlugins.filter((plugin) => plugin.source === 'local').map((plugin) => plugin.id)
  );
  const latestBundled = latestCodexBundledSource();
  const marketplacePolicies = readMarketplacePolicies(latestBundled?.bundledRoot);
  const references = bundledReferencePlugins()
    .filter((reference) => !localIds.has(reference.id))
    .map((reference): PluginItem => {
      const stored = byId.get(reference.id);
      const policy = marketplacePolicies.get(reference.id);
      return enrichPlugin({
        id: reference.id,
        name: reference.name,
        description: reference.description,
        source: 'bundled-reference',
        enabled: stored?.enabled ?? false,
        status: reference.path && existsSync(reference.path) ? 'available' : 'missing',
        path: reference.path,
        version: reference.version,
        updatedAt: stored?.updatedAt ?? now(),
        policy,
      });
    });

  const locals = storedPlugins
    .filter((plugin) => plugin.source === 'local')
    .map((plugin) => enrichPlugin(plugin));
  return [...references, ...locals];
}

export function syncToolCapabilities(plugins: PluginItem[]): void {
  const enabledPlugins = plugins.filter(
    (plugin) => plugin.enabled && plugin.status === 'available' && plugin.manifest
  );

  toolRegistryService.setPluginCapabilities(
    enabledPlugins.map((plugin) => ({
      pluginId: plugin.id,
      pluginName: plugin.name,
      enabled: plugin.enabled,
      manifestVersion: plugin.manifest?.version,
      permissions: plugin.manifest?.permissions ?? [],
      tools: plugin.manifest?.tools ?? [],
      toolContracts: plugin.manifest?.toolContracts ?? [],
      skills: plugin.manifest?.skills.map((s) => s.name) ?? [],
      commands: plugin.manifest?.commands ?? [],
    }))
  );

  for (const plugin of enabledPlugins) {
    if (plugin.path) {
      toolRegistryService.setPluginPath(plugin.id, plugin.path);
    }
  }

  const disabledPlugins = plugins.filter(
    (p) => !p.enabled || p.status !== 'available' || !p.manifest
  );
  for (const plugin of disabledPlugins) {
    toolRegistryService.removePluginPath(plugin.id);
  }
}

const ENGINE_PLUGIN_SKILL_PREFIX = 'oria-plugin-';
const ENGINE_PLUGIN_SKILL_OWNER = '.oria-plugin-mirror';

function syncEnginePluginSkills(
  home: string,
  plugins: ReadonlyArray<{ id: string; path: string }>,
  userDataPath: string
): boolean {
  const root = join(home, 'skills');
  const mirrors = new Map<string, { source: string; fingerprint: string }>();
  for (const plugin of plugins) {
    const source = join(plugin.path, 'skills');
    if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) continue;
    const fingerprint = packageTreeFingerprint(source);
    if (fingerprint === null) continue;
    mirrors.set(ENGINE_PLUGIN_SKILL_PREFIX + plugin.id, { source, fingerprint });
  }
  if (mirrors.size) mkdirSync(root, { recursive: true });
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return false;

  let changed = false;
  const names = new Set([
    ...mirrors.keys(),
    ...readdirSync(root).filter((name) => name.startsWith(ENGINE_PLUGIN_SKILL_PREFIX)),
  ]);
  for (const name of names) {
    const destination = join(root, name);
    const marker = join(destination, ENGINE_PLUGIN_SKILL_OWNER);
    const existing = lstatSync(destination, { throwIfNoEntry: false });
    if (
      existing &&
      (!existing.isDirectory() || !lstatSync(marker, { throwIfNoEntry: false })?.isFile())
    ) {
      continue;
    }
    const owner = JSON.stringify([userDataPath, name]);
    const previous = existing ? readFileSync(marker, 'utf8') : null;
    if (previous !== null && !previous.startsWith(owner + '\n')) continue;

    const mirror = mirrors.get(name);
    const receipt = mirror ? owner + '\n' + JSON.stringify(mirror) : null;
    if (receipt === previous) continue;
    const staging = mkdtempSync(join(home, '.plugin-skills-'));
    const next = join(staging, 'next');
    const backup = join(staging, 'previous');
    let committed = false;
    try {
      if (mirror && receipt) {
        cpSync(mirror.source, next, {
          recursive: true,
          filter: (path) => {
            const entry = lstatSync(path);
            if (!entry.isDirectory() && !entry.isFile()) {
              throw new Error('Unsafe plugin skill package entry');
            }
            return true;
          },
        });
        writeFileSync(join(next, ENGINE_PLUGIN_SKILL_OWNER), receipt, { flag: 'wx', mode: 0o600 });
      }
      if (existing) renameSync(destination, backup);
      if (mirror) renameSync(next, destination);
      committed = true;
      changed = true;
    } finally {
      if (!committed && existsSync(backup)) renameSync(backup, destination);
      rmSync(staging, { force: true, recursive: true });
    }
  }
  return changed;
}

export function hydrateMarketplaceSource(source: MarketplaceSource): MarketplaceSource {
  return {
    ...source,
    pluginCount: scanLocalMarketplaceSource(source).length,
  };
}

export function customMarketplaceEntries(sources: MarketplaceSource[]): MarketplacePluginEntry[] {
  return sources.flatMap((source) => scanLocalMarketplaceSource(hydrateMarketplaceSource(source)));
}

// ─── Core Registry Service (list / enable / query) ───

export const pluginRegistryService = {
  list: async (): Promise<PluginRegistry> => {
    const { BUILTIN_DEFINITIONS, listBuiltinPlugins, listEnabledBuiltinSkillSources } =
      await import('./builtin-plugins');
    const { resolveActiveOriaCoreProfileHome, invalidateDesktopEngineSkills } =
      await import('../skill-marketplace/service');
    const userDataPath = 'app' in electron ? electron.app.getPath('userData') : null;
    const home = userDataPath
      ? await resolveActiveOriaCoreProfileHome(userDataPath).catch((error) => {
          console.warn('[Plugins] Could not resolve the active engine profile.', error);
          return null;
        })
      : null;
    const registry = readAndBackfillRegistry();
    const allPlugins = mergeWithBundledReferences(registry.plugins);
    const builtinIds = new Set(BUILTIN_DEFINITIONS.map((d) => d.id));
    const plugins = allPlugins.filter((p) => !builtinIds.has(p.id));
    const builtinPlugins = listBuiltinPlugins();
    syncToolCapabilities(plugins);
    if (home && userDataPath) {
      try {
        const skillPackages = plugins.flatMap(({ id, path, enabled, status }) =>
          enabled && status === 'available' && path ? [{ id, path }] : []
        );
        for (const { pluginId, rootPath } of listEnabledBuiltinSkillSources()) {
          skillPackages.push({ id: pluginId, path: rootPath });
        }
        if (syncEnginePluginSkills(home, skillPackages, userDataPath)) {
          invalidateDesktopEngineSkills();
        }
      } catch (error) {
        console.warn('[Plugins] Could not synchronize engine skills.', error);
      }
    }
    return {
      plugins: plugins.map(serializePluginForRenderer),
      marketplaceSources: (registry.marketplaceSources ?? []).map(
        serializeMarketplaceSourceForRenderer
      ),
      builtinPlugins,
    };
  },

  setEnabled: async (pluginId: string, enabled: boolean): Promise<PluginRegistry> => {
    const id = assertValidPluginId(pluginId);
    if (typeof enabled !== 'boolean') {
      throw new TypeError('Plugin enabled must be a boolean.');
    }
    const registry = readAndBackfillRegistry();
    const plugins = mergeWithBundledReferences(registry.plugins);
    const existing = plugins.find((plugin) => plugin.id === id);
    if (!existing) {
      throw new Error(`Plugin "${pluginId}" is not installed.`);
    }
    if (enabled && (existing.status !== 'available' || !existing.manifest)) {
      throw new Error(
        `Plugin "${pluginId}" package is missing or unreadable. Reinstall it before enabling.`
      );
    }

    const nextPlugin: PluginItem = { ...existing, enabled, updatedAt: now() };

    const nextPlugins = [...plugins.filter((plugin) => plugin.id !== id), nextPlugin].filter(
      (plugin) => plugin.source === 'local' || plugin.enabled
    );

    writeRegistry({ ...registry, plugins: nextPlugins });
    try {
      const persisted = readRegistry().persistedRecords.find(
        (record) => record.plugin.id === id && record.integrity === 'verified'
      );
      const { getConfiguredConnectorBroker } = await import('../connectors');
      const broker = getConfiguredConnectorBroker();
      if (broker && persisted?.integrity === 'verified' && persisted.plugin.path) {
        if (enabled) {
          const owner = resolveVerifiedConnectorOwner(persisted.provenance.ownerId);
          if (!owner) throw new Error('Plugin connector integrity could not be verified.');
          await broker.stage(owner);
          await broker.activate(owner.ownerId);
        } else {
          await broker.deactivate(persisted.provenance.ownerId, 'disable');
        }
      }
      const result = await pluginRegistryService.list();
      emitCapabilityStateInvalidation('plugins');
      return result;
    } catch (error) {
      const { ConnectorDeactivationRollbackError, ConnectorProcessStopError } =
        await import('../connectors');
      if (error instanceof ConnectorProcessStopError) throw error;
      const { getConfiguredConnectorBroker } = await import('../connectors');
      if (error instanceof ConnectorDeactivationRollbackError) {
        await getConfiguredConnectorBroker()
          ?.rehydrate()
          .catch(() => undefined);
        throw error;
      }
      writeRegistry(registry);
      await getConfiguredConnectorBroker()
        ?.rehydrate()
        .catch(() => undefined);
      throw error;
    }
  },

  getEnabledSkills: async (): Promise<
    Array<{ pluginId: string; pluginName: string; skills: SkillDefinition[] }>
  > => {
    const registry = readAndBackfillRegistry();
    const plugins = mergeWithBundledReferences(registry.plugins);
    syncToolCapabilities(plugins);
    const result: Array<{
      pluginId: string;
      pluginName: string;
      skills: SkillDefinition[];
    }> = [];

    for (const plugin of plugins) {
      if (!plugin.enabled || plugin.status !== 'available') continue;
      const skills = plugin.manifest?.skills ?? [];
      if (skills.length === 0) continue;
      result.push({
        pluginId: plugin.id,
        pluginName: plugin.name,
        skills,
      });
    }

    return result;
  },

  /**
   * Return filesystem roots for installed, enabled plugin packages. Consumers
   * must still validate each manifest and SKILL.md; this registry method owns
   * only install/enable state and never exposes disabled package roots.
   */
  getEnabledSkillSources: async (): Promise<PluginSkillSource[]> => {
    const registry = readAndBackfillRegistry();
    const allPlugins = mergeWithBundledReferences(registry.plugins);
    const { BUILTIN_DEFINITIONS, listEnabledBuiltinSkillSources } =
      await import('./builtin-plugins');
    const builtinIds = new Set(BUILTIN_DEFINITIONS.map((definition) => definition.id));
    const plugins = allPlugins.filter((plugin) => !builtinIds.has(plugin.id));

    // Keep the run-time Tool Registry in sync even when the first consumer is
    // the agent prompt rather than the Plugins UI.
    syncToolCapabilities(plugins);

    const localSources = plugins.flatMap((plugin): PluginSkillSource[] => {
      if (!plugin.enabled || plugin.status !== 'available' || !plugin.path) return [];
      return [{ pluginId: plugin.id, pluginName: plugin.name, rootPath: plugin.path }];
    });
    const builtinSources: PluginSkillSource[] = listEnabledBuiltinSkillSources();

    const seenRoots = new Set<string>();
    return [...localSources, ...builtinSources].filter((source) => {
      if (seenRoots.has(source.rootPath)) return false;
      seenRoots.add(source.rootPath);
      return true;
    });
  },

  getPluginDetails: async (pluginId: string): Promise<RendererPluginDetails | null> => {
    const id = assertValidPluginId(pluginId);
    const registry = readAndBackfillRegistry();
    const plugins = mergeWithBundledReferences(registry.plugins);
    const plugin = plugins.find((p) => p.id === id);
    if (!plugin) return null;

    return serializePluginDetailsForRenderer(plugin);
  },

  listMarketplace: async (): Promise<Array<MarketplacePluginEntry & { installed: boolean }>> => {
    const registry = readAndBackfillRegistry();
    const installedPlugins = mergeWithBundledReferences(registry.plugins).filter(
      (plugin) =>
        plugin.status === 'available' &&
        (plugin.source === 'local' || (plugin.source === 'bundled-reference' && plugin.enabled))
    );
    const installedIds = new Set(installedPlugins.map((plugin) => plugin.id));
    const installedSourceIds = new Map(
      installedPlugins.flatMap((plugin) =>
        plugin.marketplaceSourceId ? [[plugin.id, plugin.marketplaceSourceId] as const] : []
      )
    );
    const codexEntries = codexBundledMarketplaceEntries();
    const cacheEntries = codexCacheMarketplaceEntries();
    const customEntries = customMarketplaceEntries(registry.marketplaceSources ?? []);
    const byId = new Map<string, MarketplacePluginEntry>();
    const entries = [...codexEntries, ...cacheEntries, ...customEntries];
    for (const entry of entries) {
      byId.set(entry.id, entry);
    }
    for (const [pluginId, sourceId] of installedSourceIds) {
      const installedSourceEntry = entries.find(
        (entry) => entry.id === pluginId && entry.sourceId === sourceId
      );
      if (installedSourceEntry) byId.set(pluginId, installedSourceEntry);
    }
    return Array.from(byId.values()).map((entry) => ({
      ...entry,
      installed: installedIds.has(entry.id),
    }));
  },

  listMarketplaceSources: async (): Promise<MarketplaceSource[]> => {
    const registry = readAndBackfillRegistry();
    const customSources = (registry.marketplaceSources ?? []).map(hydrateMarketplaceSource);
    const codexSources = codexBundledMarketplaceSources();
    const cacheEntries = codexCacheMarketplaceEntries();
    return [
      ...(cacheEntries.length > 0
        ? [
            {
              id: 'codex-plugin-cache',
              name: 'Codex plugin cache',
              source: codexPluginCacheRoot(),
              kind: 'local' as const,
              pluginCount: cacheEntries.length,
              canUpgrade: false,
              canRemove: false,
            },
          ]
        : []),
      ...codexSources,
      ...customSources,
    ];
  },
};

function codexBundledMarketplaceSources(): MarketplaceSource[] {
  const entries = codexBundledMarketplaceEntries();
  return discoverCodexBundledSources()
    .map((source) => {
      const pluginCount = entries.filter((entry) => entry.sourceId === source.id).length;
      return {
        id: source.id,
        name: source.name,
        source: source.source,
        kind: 'codex-bundled' as const,
        localPath: source.pluginsRoot,
        pluginCount,
        canUpgrade: false,
        canRemove: false,
        addedAt: undefined,
      };
    })
    .filter((source) => source.pluginCount > 0);
}
