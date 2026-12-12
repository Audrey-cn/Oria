/**
 * Plugin lifecycle: install, update, uninstall, marketplace source CRUD,
 * and builtin plugin management.
 *
 * Extracted from service.ts to keep the file under the 500-line target.
 */

import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'fs';
import { execFileSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import { safeExtractZip } from '../../shared/safe-zip-extract';
import {
  assertManagedPluginStoragePath,
  assertSafePluginPackageEntry,
  assertSafePluginPackageTree,
  createManagedPluginStorageDirectory,
  createPluginPackageValidationState,
  prepareManagedPluginStorageRoot,
  preflightPluginArchive,
  removeManagedPluginStorageEntry,
  renameManagedPluginStorageEntry,
  validatePluginArchiveEntry,
  type ManagedPluginStorageRoot,
} from './plugin-package-security';
import {
  assertValidPluginId,
  discoverCodexBundledSources,
  findCodexCachedPluginRoot,
  findLocalMarketplacePluginRoot,
  findPluginManifestPath,
  gitClonePathForSource,
  hydrateMarketplaceSource,
  isGitMarketplaceSource,
  localPluginsRoot,
  marketplaceCacheRoot,
  marketplaceSourceKind,
  marketplaceSourceName,
  normalizeGitSourceUrl,
  normalizeId,
  now,
  readLocalPluginMetadata,
  readMarketplacePolicies,
  readPluginCompatibility,
  readPluginManifest,
  readRegistry,
  registryPath,
  createPersistedPluginRecordV2,
  createUnverifiedPluginRecordV2,
  writeRegistry,
  pluginRegistryService,
} from './plugin-registry';
import type {
  AddLocalPluginRequest,
  AddMarketplaceSourceRequest,
  InstallLocalPluginPackageRequest,
  MainPluginRegistry,
  MarketplaceSource,
  PluginItem,
  PluginRegistry,
  PersistedPluginRecordV2,
} from './types';
import { inspectPluginPackageDeclarations } from './plugin-declaration-parser';
import type { ConnectorOwner, VerifiedPluginDeclaration } from '../connectors/types';
import {
  CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY,
  ConnectorProcessStopError,
  getConfiguredConnectorBroker,
  getConfiguredConnectorAccountStore,
  getConfiguredConnectorJournal,
  getConfiguredConnectorStore,
  notifyConnectorTransactionBoundary,
} from '../connectors';
import {
  CONNECTOR_TRANSACTION_STATES,
  type ConnectorStoreMutationPlan,
  type ConnectorTransactionJournal,
  type ConnectorTransactionPaths,
  type ConnectorTransactionState,
} from '../connectors/connector-store';

// ─── Git Helpers ───

function runGit(args: string[], cwd?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  }).trim();
}

function gitHead(cwd: string, ref = 'HEAD'): string | undefined {
  try {
    return runGit(['rev-parse', ref], cwd);
  } catch {
    return undefined;
  }
}

function gitRemoteRef(source: MarketplaceSource): string {
  return source.refName?.trim() ? `origin/${source.refName.trim()}` : 'origin/HEAD';
}

function canonicalGitSource(source: string): string {
  const normalized = normalizeGitSourceUrl(source).trim();
  if (normalized.startsWith('file://')) {
    try {
      const localPath = fileURLToPath(normalized);
      const canonicalPath = existsSync(localPath) ? realpathSync(localPath) : resolve(localPath);
      return pathToFileURL(canonicalPath).href;
    } catch {
      return normalized.replace(/\/+$/, '');
    }
  }
  try {
    const url = new URL(normalized);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      url.hash = '';
      url.hostname = url.hostname.toLowerCase();
      url.pathname = url.pathname.replace(/\.git\/?$/i, '').replace(/\/+$/, '');
      return url.toString().replace(/\/$/, '');
    }
  } catch {
    // SCP-style Git URLs are normalized below without URL parsing.
  }
  return normalized.replace(/\.git$/i, '').replace(/\/+$/, '');
}

function marketplaceClonePath(source: MarketplaceSource): string {
  // Stored marketplace metadata is user-editable. Never trust localPath as a
  // recursive replace/delete target; Git sources live under this managed root.
  return gitClonePathForSource(source.id);
}

function managedMarketplaceRoot(): ManagedPluginStorageRoot {
  return prepareManagedPluginStorageRoot(marketplaceCacheRoot());
}

function assertManagedDirectChild(
  root: ManagedPluginStorageRoot,
  candidatePath: string,
  options: {
    allowMissing?: boolean;
    allowLeafSymbolicLink?: boolean;
    requireDirectory?: boolean;
    namePrefix?: string;
    exactName?: string;
  } = {}
) {
  const candidate = resolve(candidatePath);
  if (dirname(candidate) !== root.logicalPath) {
    throw new Error(`Managed plugin path is not a direct storage child: ${candidatePath}`);
  }
  if (options.namePrefix && !basename(candidate).startsWith(options.namePrefix)) {
    throw new Error(`Managed plugin path has an unexpected name: ${candidatePath}`);
  }
  if (options.exactName && basename(candidate) !== options.exactName) {
    throw new Error(`Managed plugin path has an unexpected name: ${candidatePath}`);
  }
  return assertManagedPluginStoragePath(root, candidate, options);
}

function assertManagedClonePath(
  root: ManagedPluginStorageRoot,
  source: MarketplaceSource,
  options: { allowMissing?: boolean } = {}
) {
  const clonePath = marketplaceClonePath(source);
  assertManagedDirectChild(root, clonePath, {
    allowMissing: options.allowMissing,
    requireDirectory: !options.allowMissing,
  });
  return clonePath;
}

function sparseCheckoutPaths(value?: string): string[] {
  if (!value?.trim()) return [];
  const paths = value
    .split(/[\n,]/)
    .map((item) => item.trim().replace(/\\/g, '/').replace(/\/$/, ''))
    .filter(Boolean);
  for (const path of paths) {
    if (
      path === '.' ||
      path.startsWith('-') ||
      isAbsolute(path) ||
      path.split('/').some((segment) => segment === '..') ||
      path.includes('\0')
    ) {
      throw new Error(`Invalid sparse marketplace path: ${path}`);
    }
  }
  return Array.from(new Set(paths));
}

function marketplaceSourceId(request: AddMarketplaceSourceRequest): string {
  const kind = marketplaceSourceKind(request.source);
  const localPath = kind === 'local' ? request.source.trim() : null;
  const canonicalSource = localPath
    ? existsSync(localPath)
      ? realpathSync(localPath)
      : resolve(localPath)
    : canonicalGitSource(request.source);
  const identity = JSON.stringify({
    kind,
    source: canonicalSource,
    refName: request.refName?.trim() || '',
    sparsePaths: sparseCheckoutPaths(request.sparsePaths).sort(),
  });
  const digest = createHash('sha256').update(identity).digest('hex').slice(0, 16);
  const label = normalizeId(marketplaceSourceName(request.source)).slice(0, 48) || 'source';
  return `custom-${label}-${digest}`;
}

function assertGitMarketplaceOrigin(source: MarketplaceSource, clonePath: string): void {
  const actualOrigin = runGit(['remote', 'get-url', 'origin'], clonePath);
  if (canonicalGitSource(actualOrigin) !== canonicalGitSource(source.source)) {
    throw new Error(
      `Marketplace clone origin mismatch for "${source.name}"; refusing to change or fetch this clone.`
    );
  }
}

function applySparseCheckout(
  source: MarketplaceSource,
  clonePath: string,
  root: ManagedPluginStorageRoot
): void {
  const paths = sparseCheckoutPaths(source.sparsePaths);
  if (paths.length === 0) return;
  assertManagedClonePath(root, source);
  runGit(['sparse-checkout', 'set', '--cone', '.agents', ...paths], clonePath);
  assertManagedClonePath(root, source);
}

function ensureGitMarketplaceClone(
  source: MarketplaceSource,
  root = managedMarketplaceRoot()
): MarketplaceSource {
  const clonePath = assertManagedClonePath(root, source, { allowMissing: true });
  const cloneEntry = assertManagedPluginStoragePath(root, clonePath, {
    allowMissing: true,
    requireDirectory: true,
  });
  if (cloneEntry && existsSync(join(clonePath, '.git'))) {
    assertManagedClonePath(root, source);
    assertGitMarketplaceOrigin(source, clonePath);
    applySparseCheckout(source, clonePath, root);
    return { ...source, kind: 'git', localPath: clonePath };
  }

  if (cloneEntry) {
    throw new Error(
      `Marketplace clone path already exists and is not a Git repository: ${clonePath}`
    );
  }
  const sparsePaths = sparseCheckoutPaths(source.sparsePaths);
  const args = ['clone', '--depth', '1'];
  if (sparsePaths.length > 0) args.push('--filter=blob:none', '--sparse');
  if (source.refName?.trim()) {
    args.push('--branch', source.refName.trim());
  }
  args.push(normalizeGitSourceUrl(source.source), clonePath);
  try {
    assertManagedClonePath(root, source, { allowMissing: true });
    runGit(args);
    assertManagedClonePath(root, source);
    assertGitMarketplaceOrigin(source, clonePath);
    applySparseCheckout(source, clonePath, root);
  } catch (error) {
    removeManagedPluginStorageEntry(root, clonePath);
    throw error;
  }

  return {
    ...source,
    kind: 'git',
    localPath: clonePath,
    lastCommit: gitHead(clonePath),
    lastRefreshAt: now(),
    error: undefined,
  };
}

function refreshGitMarketplaceSource(
  source: MarketplaceSource,
  root = managedMarketplaceRoot()
): MarketplaceSource {
  const cloned = ensureGitMarketplaceClone(source, root);
  const clonePath = assertManagedClonePath(root, cloned);
  try {
    const before = gitHead(clonePath);
    assertManagedClonePath(root, cloned);
    runGit(['fetch', 'origin'], clonePath);
    assertManagedClonePath(root, cloned);
    const remoteRef = gitRemoteRef(cloned);
    let remoteCommit = gitHead(clonePath, remoteRef);
    if (!remoteCommit && !cloned.refName?.trim()) {
      remoteCommit = gitHead(clonePath, 'FETCH_HEAD');
    }
    if (remoteCommit && before && remoteCommit !== before) {
      try {
        assertManagedClonePath(root, cloned);
        // Git's diffstat opens unrelated blobs outside the sparse checkout.
        // A silent refresh only needs the fast-forward and the selected files.
        runGit(['merge', '--ff-only', '--no-stat', remoteCommit], clonePath);
        assertManagedClonePath(root, cloned);
      } catch (error) {
        return {
          ...cloned,
          remoteCommit,
          canUpgrade: true,
          lastRefreshAt: now(),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return {
      ...cloned,
      remoteCommit,
      lastCommit: gitHead(clonePath),
      lastRefreshAt: now(),
      canUpgrade: false,
      error: undefined,
    };
  } catch (error) {
    return {
      ...cloned,
      lastRefreshAt: now(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ─── Plugin Package Helpers ───

function findPluginPackageRoot(rootPath: string): string {
  const stat = assertSafePluginPackageEntry(rootPath);
  if (stat.isFile()) {
    if (basename(rootPath) !== 'plugin.json') {
      throw new Error('Selected file must be plugin.json or a .zip plugin package.');
    }
    const parentDir = dirname(rootPath);
    return basename(parentDir) === '.codex-plugin' ? dirname(parentDir) : parentDir;
  }

  if (findPluginManifestPath(rootPath)) return rootPath;

  const childRoots = readdirSync(rootPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(rootPath, entry.name))
    .filter((candidate) => Boolean(findPluginManifestPath(candidate)));

  if (childRoots.length === 1) return childRoots[0];
  if (childRoots.length > 1) {
    throw new Error('Selected folder contains multiple plugins. Add it as a marketplace source.');
  }
  throw new Error('Selected plugin package does not contain .codex-plugin/plugin.json.');
}

function copyPluginPackage(sourceRoot: string, targetRoot: string): void {
  cpSync(sourceRoot, targetRoot, {
    recursive: true,
    dereference: false,
    errorOnExist: true,
    force: false,
    verbatimSymlinks: true,
    filter: (source) => {
      const name = basename(source);
      if (name === '.git') return false;
      assertSafePluginPackageEntry(source);
      return true;
    },
  });
  assertSafePluginPackageTree(targetRoot);
  fsyncPathTree(targetRoot);
}

function assertManagedPackageTarget(
  root: ManagedPluginStorageRoot,
  targetPath: string,
  options: { allowMissing?: boolean } = {}
) {
  const entry = assertManagedDirectChild(root, targetPath, {
    allowMissing: options.allowMissing,
    allowLeafSymbolicLink: true,
  });
  if (entry && !entry.isDirectory() && !entry.isSymbolicLink()) {
    throw new Error(`Managed plugin target must be a directory or removable link: ${targetPath}`);
  }
  return entry;
}

function assertManagedTransactionRoot(
  root: ManagedPluginStorageRoot,
  transactionRoot: string
): void {
  assertManagedDirectChild(root, transactionRoot, {
    exactName: CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY,
    requireDirectory: true,
  });
}

function assertManagedTransactionChild(
  root: ManagedPluginStorageRoot,
  transactionRoot: string,
  childPath: string,
  childName: string,
  options: {
    allowMissing?: boolean;
    allowLeafSymbolicLink?: boolean;
    requireDirectory?: boolean;
  } = {}
) {
  if (basename(transactionRoot) !== CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY) {
    throw new Error(`Managed plugin transaction root is invalid: ${transactionRoot}`);
  }
  assertManagedDirectChild(root, transactionRoot, { requireDirectory: true });
  if (
    dirname(resolve(childPath)) !== resolve(transactionRoot) ||
    basename(childPath) !== childName
  ) {
    throw new Error(`Managed plugin transaction child is invalid: ${childPath}`);
  }
  return assertManagedPluginStoragePath(root, childPath, options);
}

function rollbackPluginPackage(
  root: ManagedPluginStorageRoot,
  transactionRoot: string,
  targetDir: string,
  backupDir: string,
  previousRegistry: MainPluginRegistry,
  originalError: unknown
): never {
  const rollbackErrors: unknown[] = [];
  try {
    assertManagedTransactionRoot(root, transactionRoot);
    const targetEntry = assertManagedPackageTarget(root, targetDir, { allowMissing: true });
    if (targetEntry) removeManagedPluginStorageEntry(root, targetDir);
    const backupEntry = assertManagedTransactionChild(
      root,
      transactionRoot,
      backupDir,
      'previous',
      { allowMissing: true, allowLeafSymbolicLink: true }
    );
    if (backupEntry) {
      assertManagedPackageTarget(root, targetDir, { allowMissing: true });
      renameManagedPluginStorageEntry(root, backupDir, targetDir);
      assertManagedPackageTarget(root, targetDir);
    }
  } catch (error) {
    rollbackErrors.push(error);
  }
  try {
    writeRegistry(previousRegistry);
  } catch (error) {
    rollbackErrors.push(error);
  }

  if (rollbackErrors.length > 0) {
    throw new AggregateError(
      [originalError, ...rollbackErrors],
      `${originalError instanceof Error ? originalError.message : String(originalError)} Plugin rollback also failed.`
    );
  }
  throw originalError;
}

interface ActiveConnectorTransaction {
  journal: ConnectorTransactionJournal;
  paths: ConnectorTransactionPaths;
  previousOwnerGeneration?: number;
  nextOwnerGeneration?: number;
  preBindingStoreVersion: number;
  postBindingStoreVersion: number;
  brokerPlan?: ConnectorStoreMutationPlan;
}

function fsyncPathTree(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    for (const child of readdirSync(path)) fsyncPathTree(join(path, child));
    fsyncDirectorySync(path);
    return;
  }
  if (!stat.isFile()) throw new Error('Transaction evidence contains an unsafe entry.');
  fsyncFileSync(path);
}

function copyTransactionEvidence(source: string, destination: string): void {
  if (!existsSync(source)) return;
  cpSync(source, destination, { recursive: true, errorOnExist: true, force: false });
  fsyncPathTree(destination);
  fsyncDirectorySync(dirname(destination));
}

function beginConnectorTransaction(options: {
  transactionRoot: string;
  packageTarget: string;
  packageBackup: string;
  previousOwner?: ConnectorOwner;
  nextOwner?: ConnectorOwner;
}): ActiveConnectorTransaction | undefined {
  const journal = getConfiguredConnectorJournal();
  const store = getConfiguredConnectorStore();
  const accountStore = getConfiguredConnectorAccountStore();
  if (!journal || !store || !accountStore) return undefined;
  const accountSnapshot = accountStore.snapshot();
  const bindingsTarget = accountStore.filePath;
  const bindingsBackup = join(options.transactionRoot, 'accounts.previous.json');
  const paths: ConnectorTransactionPaths = {
    packageTarget: options.packageTarget,
    packageBackup: options.packageBackup,
    registryTarget: registryPath(),
    registryBackup: join(options.transactionRoot, 'plugins.previous.json'),
    brokerTarget: store.filePath,
    brokerBackup: join(options.transactionRoot, 'broker.previous.json'),
    bindingsTarget,
    bindingsBackup,
  };
  copyTransactionEvidence(paths.registryTarget, paths.registryBackup);
  copyTransactionEvidence(paths.brokerTarget, paths.brokerBackup);
  copyTransactionEvidence(bindingsTarget, bindingsBackup);
  const storeSnapshot = store.snapshot();
  const previousPersistedOwner = options.previousOwner
    ? storeSnapshot.owners.find((owner) => owner.ownerId === options.previousOwner!.ownerId)
    : undefined;
  const previousOwnerGeneration = previousPersistedOwner?.ownerGeneration;
  const brokerWillMutate = Boolean(getConfiguredConnectorBroker());
  const brokerPlan = !brokerWillMutate
    ? undefined
    : options.previousOwner && options.nextOwner
      ? store.planReplace(options.previousOwner.ownerId, options.nextOwner)
      : options.previousOwner
        ? store.planRemove(options.previousOwner.ownerId)
        : options.nextOwner
          ? store.planUpsert(options.nextOwner)
          : undefined;
  const bindingWillBeRemoved =
    brokerWillMutate &&
    options.previousOwner !== undefined &&
    accountSnapshot.bindings.some((binding) => binding.ownerId === options.previousOwner!.ownerId);
  const postAccountSnapshot = {
    ...accountSnapshot,
    storeVersion: accountSnapshot.storeVersion + (bindingWillBeRemoved ? 1 : 0),
    bindings:
      brokerWillMutate && options.previousOwner
        ? accountSnapshot.bindings.filter(
            (binding) => binding.ownerId !== options.previousOwner!.ownerId
          )
        : accountSnapshot.bindings,
  };
  const compensatedAccountSnapshot =
    brokerWillMutate && options.previousOwner
      ? { ...accountSnapshot, storeVersion: postAccountSnapshot.storeVersion + 1 }
      : accountSnapshot;
  const brokerPostSnapshot = brokerPlan?.postSnapshot ?? storeSnapshot;
  const nextPersistedOwner = brokerPlan?.persistedOwner;
  journal.prepare({
    transactionId: randomUUID(),
    paths,
    preRecordHashes: {
      package: journal.hashPath(paths.packageTarget),
      registry: journal.hashPath(paths.registryTarget),
      broker: journal.hashPath(paths.brokerTarget),
      bindings: journal.hashPath(bindingsTarget),
    },
    postRecordHashes: {
      package: 'absent',
      registry: 'absent',
      broker: 'absent',
      bindings: 'absent',
    },
    ownerGenerations: {
      previous: previousOwnerGeneration,
      next: nextPersistedOwner?.ownerGeneration,
    },
    expectedStoreVersions: {
      registry: existsSync(paths.registryTarget) ? 2 : 0,
      broker: storeSnapshot.storeVersion,
      bindings: accountSnapshot.storeVersion,
    },
    workingStoreVersions: {
      registry: existsSync(paths.registryTarget) ? 2 : 0,
      broker: storeSnapshot.storeVersion,
      bindings: accountSnapshot.storeVersion,
    },
    brokerMutationIntent: {
      schema: 'connector-broker-mutation-v1',
      ...(previousPersistedOwner
        ? {
            previous: {
              ownerId: previousPersistedOwner.ownerId,
              ownerGeneration: previousPersistedOwner.ownerGeneration,
              recordHash: previousPersistedOwner.recordHash,
            },
          }
        : {}),
      ...(nextPersistedOwner
        ? {
            next: {
              ownerId: nextPersistedOwner.ownerId,
              ownerGeneration: nextPersistedOwner.ownerGeneration,
              recordHash: nextPersistedOwner.recordHash,
            },
          }
        : {}),
      expectedPostStoreVersions: {
        broker: brokerPostSnapshot.storeVersion,
        bindings: postAccountSnapshot.storeVersion,
      },
      expectedPostRecordHashes: {
        broker: journal.hashJsonValue(brokerPostSnapshot),
        bindings:
          existsSync(bindingsTarget) || bindingWillBeRemoved
            ? journal.hashJsonValue(postAccountSnapshot)
            : 'absent',
      },
      expectedCompensatedBinding: {
        storeVersion: compensatedAccountSnapshot.storeVersion,
        recordHash:
          brokerWillMutate && options.previousOwner
            ? journal.hashJsonValue(compensatedAccountSnapshot)
            : journal.hashPath(bindingsTarget),
      },
    },
  });
  notifyConnectorTransactionBoundary('prepared');
  return {
    journal,
    paths,
    previousOwnerGeneration,
    nextOwnerGeneration: nextPersistedOwner?.ownerGeneration,
    preBindingStoreVersion: accountSnapshot.storeVersion,
    postBindingStoreVersion: postAccountSnapshot.storeVersion,
    brokerPlan,
  };
}

function transitionConnectorTransaction(
  transaction: ActiveConnectorTransaction | undefined,
  state: Exclude<ConnectorTransactionState, 'prepared'>
): void {
  if (!transaction) return;
  const ownerGenerations = {
    previous: transaction.previousOwnerGeneration,
    next: transaction.nextOwnerGeneration,
  };
  const bindingVersion =
    CONNECTOR_TRANSACTION_STATES.indexOf(state) >=
    CONNECTOR_TRANSACTION_STATES.indexOf('broker-written')
      ? transaction.postBindingStoreVersion
      : transaction.preBindingStoreVersion;
  const accountStore = getConfiguredConnectorAccountStore();
  if (!accountStore || accountStore.durableStoreVersion() !== bindingVersion) {
    throw new Error('Connector account store changed during plugin transaction.');
  }
  const workingStoreVersions = {
    registry: existsSync(transaction.paths.registryTarget) ? 2 : 0,
    broker: getConfiguredConnectorStore()?.snapshot().storeVersion ?? 0,
    bindings: bindingVersion,
  };
  if (state === 'committed') {
    transaction.journal.transition(state, {
      ownerGenerations,
      postRecordHashes: {
        package: transaction.journal.hashPath(transaction.paths.packageTarget),
        registry: transaction.journal.hashPath(transaction.paths.registryTarget),
        broker: transaction.journal.hashPath(transaction.paths.brokerTarget),
        bindings: transaction.journal.hashPath(transaction.paths.bindingsTarget!),
      },
      expectedStoreVersions: {
        registry: 2,
        broker: workingStoreVersions.broker,
        bindings: bindingVersion,
      },
      workingStoreVersions,
    });
  } else {
    transaction.journal.transition(state, { ownerGenerations, workingStoreVersions });
  }
  notifyConnectorTransactionBoundary(state);
}

async function recoverConnectorTransaction(
  transaction: ActiveConnectorTransaction,
  originalError: unknown
): Promise<never> {
  const { mcpHostService } = await import('../mcp');
  const recoveryErrors: unknown[] = [];
  try {
    const broker = getConfiguredConnectorBroker();
    transaction.journal.recover({
      revokeOwner: (generation) =>
        broker
          ? broker.revokeRecoveredOwnerGeneration(generation)
          : mcpHostService.getRuntimeRegistry().revokeOwner(generation),
      reloadBrokerStore: () => getConfiguredConnectorStore()?.reload(),
      reloadBindingStore: () => getConfiguredConnectorAccountStore()?.reload(),
    });
  } catch (error) {
    recoveryErrors.push(error);
  }
  try {
    await getConfiguredConnectorBroker()?.rehydrate();
  } catch (error) {
    recoveryErrors.push(error);
  }
  if (recoveryErrors.length > 0) {
    throw new AggregateError(
      [originalError, ...recoveryErrors],
      'Plugin connector transaction recovery also failed.'
    );
  }
  throw originalError;
}

function connectorOwnerFromRecord(record: PersistedPluginRecordV2): ConnectorOwner | undefined {
  if (record.integrity !== 'verified' || !record.plugin.path) return undefined;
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

// ─── Install Local Package ───

function uncoveredCompatibilityCapabilities(
  unsupportedCapabilities: readonly string[],
  declarations: readonly VerifiedPluginDeclaration[]
): string[] {
  const declarationKinds = new Set(declarations.map((declaration) => declaration.kind));
  const requiredDeclarationKind: Partial<Record<string, VerifiedPluginDeclaration['kind']>> = {
    apps: 'app',
    hooks: 'hook',
    mcpServers: 'mcp',
  };
  return unsupportedCapabilities.filter((capability) => {
    const requiredKind = requiredDeclarationKind[capability];
    return !requiredKind || !declarationKinds.has(requiredKind);
  });
}

async function installLocalPackageImpl(
  request: InstallLocalPluginPackageRequest,
  marketplaceSourceId?: string,
  preserveEnabled = false,
  sourceRevision?: string
): Promise<PluginRegistry> {
  const sourcePath = request.path.trim();
  if (!sourcePath) throw new Error('Plugin package path is required.');
  if (!existsSync(sourcePath)) throw new Error(`Plugin package path does not exist: ${sourcePath}`);

  let extractedDir: string | null = null;
  let transactionRoot: string | null = null;
  let pluginsStorageRoot: ManagedPluginStorageRoot | null = null;
  let activeConnectorTransaction: ActiveConnectorTransaction | undefined;
  let packageRoot = sourcePath;

  try {
    const sourceStat = assertSafePluginPackageEntry(sourcePath);
    if (sourceStat.isFile() && extname(sourcePath).toLowerCase() === '.zip') {
      await preflightPluginArchive(sourcePath);
      extractedDir = mkdtempSync(join(tmpdir(), 'new-cc-plugin-install-'));
      const archiveState = createPluginPackageValidationState();
      await safeExtractZip(sourcePath, {
        dir: extractedDir,
        onEntry: (entry) => validatePluginArchiveEntry(entry, archiveState),
      });
      assertSafePluginPackageTree(extractedDir);
      packageRoot = extractedDir;
    }

    const rootDir = findPluginPackageRoot(packageRoot);
    assertSafePluginPackageTree(rootDir);
    const metadata = readLocalPluginMetadata(rootDir);
    if (!metadata.id) throw new Error('Unable to derive a valid plugin id.');
    const { BUILTIN_DEFINITIONS } = await import('./builtin-plugins');
    if (BUILTIN_DEFINITIONS.some((definition) => definition.id === metadata.id)) {
      throw new Error(
        `Plugin id "${metadata.id}" is reserved for a built-in Oria capability and cannot be installed from a package.`
      );
    }
    const bundledSource = discoverCodexBundledSources().find((source) =>
      rootDir.startsWith(source.pluginsRoot)
    );
    const bundledPolicy = bundledSource?.bundledRoot
      ? readMarketplacePolicies(bundledSource.bundledRoot).get(metadata.id)
      : undefined;

    pluginsStorageRoot = prepareManagedPluginStorageRoot(localPluginsRoot());
    const pluginsRoot = pluginsStorageRoot.logicalPath;
    transactionRoot = createManagedPluginStorageDirectory(
      pluginsStorageRoot,
      CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY
    );
    assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
    const stagedDir = join(transactionRoot, 'package');
    const backupDir = join(transactionRoot, 'previous');
    const targetDir = join(pluginsRoot, metadata.id);
    assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, stagedDir, 'package', {
      allowMissing: true,
    });
    assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, backupDir, 'previous', {
      allowMissing: true,
    });
    assertManagedPackageTarget(pluginsStorageRoot, targetDir, { allowMissing: true });
    copyPluginPackage(rootDir, stagedDir);
    if (
      sourceRevision &&
      (gitHead(rootDir) !== sourceRevision ||
        runGit(['status', '--porcelain', '--untracked-files=all'], rootDir) !== '')
    ) {
      throw new Error('Marketplace Git source changed during plugin installation.');
    }
    assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, stagedDir, 'package', {
      requireDirectory: true,
    });
    const managedStagingRoot = prepareManagedPluginStorageRoot(transactionRoot);
    const inspectedDeclarations = inspectPluginPackageDeclarations(managedStagingRoot, stagedDir);

    const manifestDetails = readPluginManifest(stagedDir);
    if (!manifestDetails.manifest) {
      removeManagedPluginStorageEntry(pluginsStorageRoot, transactionRoot);
      transactionRoot = null;
      throw new Error(
        manifestDetails.manifestError || 'Installed plugin package has no readable manifest.'
      );
    }
    const compatibility = readPluginCompatibility(stagedDir);
    const uncoveredCapabilities = uncoveredCompatibilityCapabilities(
      compatibility.unsupportedCapabilities,
      inspectedDeclarations.declarations
    );
    if (compatibility.compatibility === 'needs-adapter' && uncoveredCapabilities.length > 0) {
      throw new Error(
        `Plugin "${metadata.id}" requires Oria adapters for: ${uncoveredCapabilities.join(', ')}.`
      );
    }
    const registry = readRegistry();
    const previousPlugin = registry.plugins.find((plugin) => plugin.id === metadata.id);
    const installedPlugin: PluginItem = {
      id: metadata.id,
      name: metadata.name,
      description: metadata.description,
      source: 'local',
      enabled: preserveEnabled ? (previousPlugin?.enabled ?? true) : true,
      status: 'available',
      path: targetDir,
      version: metadata.version,
      marketplaceSourceId,
      updatedAt: now(),
      policy: bundledPolicy,
      ...manifestDetails,
    };
    const installedRecord: PersistedPluginRecordV2 =
      inspectedDeclarations.declarations.length > 0
        ? createPersistedPluginRecordV2({
            managedRoot: managedStagingRoot,
            packageRoot: stagedDir,
            plugin: installedPlugin,
            sourceKind: marketplaceSourceId ? 'marketplace' : 'local',
            marketplaceSourceId,
            sourceRevision,
          })
        : createUnverifiedPluginRecordV2(installedPlugin);
    const previousRecord = registry.persistedRecords.find(
      (record) => record.plugin.id === installedPlugin.id
    );
    const previousOwner = previousRecord ? connectorOwnerFromRecord(previousRecord) : undefined;
    const nextOwner = connectorOwnerFromRecord(installedRecord);
    try {
      activeConnectorTransaction = beginConnectorTransaction({
        transactionRoot,
        packageTarget: targetDir,
        packageBackup: backupDir,
        previousOwner,
        nextOwner,
      });
      const targetEntry = assertManagedPackageTarget(pluginsStorageRoot, targetDir, {
        allowMissing: true,
      });
      if (targetEntry) {
        assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, backupDir, 'previous', {
          allowMissing: true,
        });
        renameManagedPluginStorageEntry(pluginsStorageRoot, targetDir, backupDir);
      }
      assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, stagedDir, 'package', {
        requireDirectory: true,
      });
      assertManagedPackageTarget(pluginsStorageRoot, targetDir, { allowMissing: true });
      renameManagedPluginStorageEntry(pluginsStorageRoot, stagedDir, targetDir);
      assertManagedPackageTarget(pluginsStorageRoot, targetDir);
      fsyncDirectorySync(pluginsRoot);
      transitionConnectorTransaction(activeConnectorTransaction, 'package-swapped');
      writeRegistry({
        ...registry,
        plugins: [
          installedPlugin,
          ...registry.plugins.filter((plugin) => plugin.id !== installedPlugin.id),
        ],
        persistedRecords: [
          installedRecord,
          ...registry.persistedRecords.filter((record) => record.plugin.id !== installedPlugin.id),
        ],
      });
      transitionConnectorTransaction(activeConnectorTransaction, 'registry-written');
      const broker = getConfiguredConnectorBroker();
      if (broker) {
        if (previousOwner && nextOwner) {
          await broker.replace(
            previousOwner.ownerId,
            nextOwner,
            false,
            activeConnectorTransaction?.brokerPlan
          );
        } else {
          if (previousOwner) {
            await broker.deactivate(
              previousOwner.ownerId,
              'update',
              activeConnectorTransaction?.brokerPlan
            );
          }
          if (nextOwner) await broker.stage(nextOwner, activeConnectorTransaction?.brokerPlan);
        }
        if (nextOwner) {
          activeConnectorTransaction!.nextOwnerGeneration = getConfiguredConnectorStore()
            ?.snapshot()
            .owners.find((owner) => owner.ownerId === nextOwner.ownerId)?.ownerGeneration;
        }
      }
      notifyConnectorTransactionBoundary('broker-mutation-applied');
      transitionConnectorTransaction(activeConnectorTransaction, 'broker-written');
      transitionConnectorTransaction(activeConnectorTransaction, 'bindings-written');
      transitionConnectorTransaction(activeConnectorTransaction, 'committed');
      if (broker && nextOwner?.enabled) {
        void broker.activate(nextOwner.ownerId).catch(() => undefined);
      }
      const result = await pluginRegistryService.list();
      assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
      removeManagedPluginStorageEntry(pluginsStorageRoot, transactionRoot);
      transactionRoot = null;
      transitionConnectorTransaction(activeConnectorTransaction, 'cleanup-complete');
      activeConnectorTransaction?.journal.clearCompleted();
      activeConnectorTransaction = undefined;
      return result;
    } catch (error) {
      if (error instanceof ConnectorProcessStopError) {
        transactionRoot = null;
        throw error;
      }
      if (activeConnectorTransaction) {
        return await recoverConnectorTransaction(activeConnectorTransaction, error);
      }
      if (!transactionRoot) throw error;
      rollbackPluginPackage(
        pluginsStorageRoot,
        transactionRoot,
        targetDir,
        backupDir,
        registry,
        error
      );
    }
  } finally {
    if (transactionRoot && pluginsStorageRoot && existsSync(transactionRoot)) {
      assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
      removeManagedPluginStorageEntry(pluginsStorageRoot, transactionRoot);
    }
    if (extractedDir && existsSync(extractedDir)) {
      rmSync(extractedDir, { recursive: true, force: true });
    }
  }
  throw new Error('Plugin installation did not complete.');
}

function resolveMarketplacePackage(
  pluginId: string,
  sources: MarketplaceSource[],
  preferredSourceId?: string
): { path: string; sourceId: string; sourceRevision?: string } | null {
  const customSources = preferredSourceId
    ? sources.filter((source) => source.id === preferredSourceId)
    : [...sources].reverse();
  for (const source of customSources) {
    const path = findLocalMarketplacePluginRoot(pluginId, [source]);
    if (path) {
      let sourceRevision: string | undefined;
      if (source.kind === 'git') {
        const clonePath = marketplaceClonePath(source);
        const managedRoot = managedMarketplaceRoot();
        assertManagedClonePath(managedRoot, source);
        sourceRevision = gitHead(clonePath);
        if (!sourceRevision || (source.lastCommit && sourceRevision !== source.lastCommit)) {
          throw new Error('Marketplace Git source revision could not be validated.');
        }
      }
      return { path, sourceId: source.id, sourceRevision };
    }
  }

  if (!preferredSourceId || preferredSourceId === 'codex-plugin-cache') {
    const cachedPath = findCodexCachedPluginRoot(pluginId);
    if (cachedPath) return { path: cachedPath, sourceId: 'codex-plugin-cache' };
  }

  const bundledSources = preferredSourceId
    ? discoverCodexBundledSources().filter((source) => source.id === preferredSourceId)
    : discoverCodexBundledSources();
  for (const source of bundledSources) {
    const path = findLocalMarketplacePluginRoot(pluginId, [
      {
        id: source.id,
        name: source.name,
        source: source.pluginsRoot,
        kind: 'local',
        localPath: source.pluginsRoot,
        pluginCount: 0,
        canUpgrade: false,
        canRemove: false,
      },
    ]);
    if (path) return { path, sourceId: source.id };
  }

  return null;
}

// ─── Helper: detect bundled marketplace source IDs ───

function codexBundledMarketplaceSourceIds(): string[] {
  return discoverCodexBundledSources()
    .filter((source) => {
      try {
        return readdirSync(source.pluginsRoot, { withFileTypes: true }).some((entry) =>
          entry.isDirectory()
        );
      } catch {
        return false;
      }
    })
    .map((source) => source.id);
}

// ─── Lifecycle methods to be mixed into pluginRegistryService ───

export type LifecycleMethods = typeof lifecycleMethods;
export const lifecycleMethods = {
  addLocal: async (request: AddLocalPluginRequest): Promise<PluginRegistry> => {
    const sourcePath = request.path?.trim();
    if (!sourcePath) {
      throw new Error('Select a local plugin package containing .codex-plugin/plugin.json.');
    }
    return installLocalPackageImpl({ path: sourcePath });
  },

  installLocalPackage: async (
    request: InstallLocalPluginPackageRequest
  ): Promise<PluginRegistry> => {
    return installLocalPackageImpl(request);
  },

  remove: async (pluginId: string): Promise<PluginRegistry> => {
    const id = assertValidPluginId(pluginId);
    const registry = readRegistry();
    const plugin = registry.plugins.find((item) => item.id === id && item.source === 'local');
    if (!plugin) return pluginRegistryService.list();

    const pluginsStorageRoot = prepareManagedPluginStorageRoot(localPluginsRoot());
    const pluginsRoot = pluginsStorageRoot.logicalPath;
    const transactionRoot = createManagedPluginStorageDirectory(
      pluginsStorageRoot,
      CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY
    );
    assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
    const backupDir = join(transactionRoot, 'package');
    assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, backupDir, 'package', {
      allowMissing: true,
    });
    const expectedManagedPath = join(pluginsRoot, id);
    const managedPath =
      plugin.path && resolve(plugin.path) === resolve(expectedManagedPath)
        ? assertManagedPackageTarget(pluginsStorageRoot, expectedManagedPath, {
            allowMissing: true,
          })
          ? expectedManagedPath
          : undefined
        : undefined;
    const previousRecord = registry.persistedRecords.find(
      (record) => record.plugin.id === id && record.plugin.source === 'local'
    );
    const previousOwner = previousRecord ? connectorOwnerFromRecord(previousRecord) : undefined;
    let activeConnectorTransaction: ActiveConnectorTransaction | undefined;
    try {
      activeConnectorTransaction = beginConnectorTransaction({
        transactionRoot,
        packageTarget: expectedManagedPath,
        packageBackup: backupDir,
        previousOwner,
      });
      if (managedPath) {
        renameManagedPluginStorageEntry(pluginsStorageRoot, managedPath, backupDir);
        assertManagedTransactionChild(pluginsStorageRoot, transactionRoot, backupDir, 'package', {
          allowLeafSymbolicLink: true,
        });
      }
      fsyncDirectorySync(pluginsRoot);
      transitionConnectorTransaction(activeConnectorTransaction, 'package-swapped');
      writeRegistry({
        ...registry,
        plugins: registry.plugins.filter(
          (candidate) => !(candidate.id === id && candidate.source === 'local')
        ),
      });
      transitionConnectorTransaction(activeConnectorTransaction, 'registry-written');
      const broker = getConfiguredConnectorBroker();
      if (broker && previousOwner) {
        await broker.deactivate(
          previousOwner.ownerId,
          'remove',
          activeConnectorTransaction?.brokerPlan
        );
      }
      notifyConnectorTransactionBoundary('broker-mutation-applied');
      transitionConnectorTransaction(activeConnectorTransaction, 'broker-written');
      transitionConnectorTransaction(activeConnectorTransaction, 'bindings-written');
      transitionConnectorTransaction(activeConnectorTransaction, 'committed');
      const result = await pluginRegistryService.list();
      assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
      removeManagedPluginStorageEntry(pluginsStorageRoot, transactionRoot);
      transitionConnectorTransaction(activeConnectorTransaction, 'cleanup-complete');
      activeConnectorTransaction?.journal.clearCompleted();
      return result;
    } catch (error) {
      if (error instanceof ConnectorProcessStopError) throw error;
      if (activeConnectorTransaction) {
        try {
          return await recoverConnectorTransaction(activeConnectorTransaction, error);
        } finally {
          if (existsSync(transactionRoot)) {
            assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
            removeManagedPluginStorageEntry(pluginsStorageRoot, transactionRoot);
          }
        }
      }
      const rollbackErrors: unknown[] = [];
      try {
        writeRegistry(registry);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        const backupEntry = assertManagedTransactionChild(
          pluginsStorageRoot,
          transactionRoot,
          backupDir,
          'package',
          { allowMissing: true, allowLeafSymbolicLink: true }
        );
        if (managedPath && backupEntry) {
          assertManagedPackageTarget(pluginsStorageRoot, managedPath, { allowMissing: true });
          renameManagedPluginStorageEntry(pluginsStorageRoot, backupDir, managedPath);
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        assertManagedTransactionRoot(pluginsStorageRoot, transactionRoot);
        removeManagedPluginStorageEntry(pluginsStorageRoot, transactionRoot);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [error, ...rollbackErrors],
          `${error instanceof Error ? error.message : String(error)} Plugin removal rollback also failed.`
        );
      }
      throw error;
    }
  },

  addMarketplaceSource: async (
    request: AddMarketplaceSourceRequest
  ): Promise<MarketplaceSource[]> => {
    const source = request.source.trim();
    if (!source) {
      throw new Error('Marketplace source is required.');
    }

    const registry = readRegistry();
    const id = marketplaceSourceId(request);
    const kind = marketplaceSourceKind(source);
    const nextSourceBase: MarketplaceSource = {
      id,
      name: marketplaceSourceName(source),
      source,
      kind,
      refName: request.refName?.trim() || undefined,
      sparsePaths: request.sparsePaths?.trim() || undefined,
      localPath: kind === 'git' ? gitClonePathForSource(id) : undefined,
      pluginCount: 0,
      canUpgrade: false,
      canRemove: true,
      addedAt: now(),
    };
    const marketplaceRoot = kind === 'git' ? managedMarketplaceRoot() : null;
    const managedClonePath =
      marketplaceRoot && kind === 'git'
        ? assertManagedClonePath(marketplaceRoot, nextSourceBase, { allowMissing: true })
        : null;
    const cloneExisted = Boolean(
      marketplaceRoot &&
      managedClonePath &&
      assertManagedPluginStoragePath(marketplaceRoot, managedClonePath, {
        allowMissing: true,
        requireDirectory: true,
      })
    );
    try {
      const nextSource =
        kind === 'git' && marketplaceRoot
          ? ensureGitMarketplaceClone(nextSourceBase, marketplaceRoot)
          : nextSourceBase;
      const hydratedSource = hydrateMarketplaceSource(nextSource);

      writeRegistry({
        ...registry,
        marketplaceSources: [
          ...(registry.marketplaceSources ?? []).filter((item) => item.id !== id),
          hydratedSource,
        ],
      });
      return pluginRegistryService.listMarketplaceSources();
    } catch (error) {
      if (marketplaceRoot && managedClonePath && !cloneExisted) {
        removeManagedPluginStorageEntry(marketplaceRoot, managedClonePath);
      }
      throw error;
    }
  },

  refreshMarketplaceSource: async (sourceId: string): Promise<MarketplaceSource[]> => {
    const id = assertValidPluginId(sourceId, 'Marketplace source id');
    const registry = readRegistry();
    if (!(registry.marketplaceSources ?? []).some((source) => source.id === id)) {
      throw new Error(`Marketplace source "${sourceId}" was not found.`);
    }
    const nextSources = (registry.marketplaceSources ?? []).map((source) => {
      if (source.id !== id) return source;
      if (source.kind === 'git' || isGitMarketplaceSource(source.source)) {
        const marketplaceRoot = managedMarketplaceRoot();
        return hydrateMarketplaceSource(refreshGitMarketplaceSource(source, marketplaceRoot));
      }
      return hydrateMarketplaceSource({
        ...source,
        lastRefreshAt: now(),
        canUpgrade: false,
        error: undefined,
      });
    });
    writeRegistry({ ...registry, marketplaceSources: nextSources });
    return pluginRegistryService.listMarketplaceSources();
  },

  removeMarketplaceSource: async (sourceId: string): Promise<MarketplaceSource[]> => {
    const id = assertValidPluginId(sourceId, 'Marketplace source id');
    if (id === 'openai-bundled' || codexBundledMarketplaceSourceIds().some((s) => s === id)) {
      throw new Error('The bundled marketplace cannot be removed.');
    }

    const registry = readRegistry();
    const removed = (registry.marketplaceSources ?? []).find((item) => item.id === id);
    if (!removed) throw new Error(`Marketplace source "${sourceId}" was not found.`);

    const marketplaceRoot = removed.kind === 'git' ? managedMarketplaceRoot() : null;
    const managedClonePath = marketplaceRoot
      ? assertManagedClonePath(marketplaceRoot, removed, { allowMissing: true })
      : null;
    const storedPathMatchesManaged =
      managedClonePath !== null &&
      (!removed.localPath || resolve(removed.localPath) === resolve(managedClonePath));
    const quarantinePath = managedClonePath
      ? `${managedClonePath}.remove-${Date.now()}-${Math.random().toString(36).slice(2)}`
      : null;
    if (marketplaceRoot && quarantinePath) {
      assertManagedDirectChild(marketplaceRoot, quarantinePath, {
        allowMissing: true,
        namePrefix: `${removed.id}.remove-`,
      });
    }
    let quarantined = false;
    try {
      const cloneEntry =
        marketplaceRoot && managedClonePath
          ? assertManagedPluginStoragePath(marketplaceRoot, managedClonePath, {
              allowMissing: true,
              requireDirectory: true,
            })
          : null;
      if (
        storedPathMatchesManaged &&
        marketplaceRoot &&
        managedClonePath &&
        quarantinePath &&
        cloneEntry
      ) {
        renameManagedPluginStorageEntry(marketplaceRoot, managedClonePath, quarantinePath);
        quarantined = true;
      }
      writeRegistry({
        ...registry,
        marketplaceSources: (registry.marketplaceSources ?? []).filter((item) => item.id !== id),
      });
      const result = await pluginRegistryService.listMarketplaceSources();
      if (quarantined && marketplaceRoot && quarantinePath) {
        assertManagedDirectChild(marketplaceRoot, quarantinePath, {
          namePrefix: `${removed.id}.remove-`,
          requireDirectory: true,
        });
        removeManagedPluginStorageEntry(marketplaceRoot, quarantinePath);
      }
      return result;
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      try {
        writeRegistry(registry);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        if (quarantined && marketplaceRoot && managedClonePath && quarantinePath) {
          const quarantineEntry = assertManagedPluginStoragePath(marketplaceRoot, quarantinePath, {
            allowMissing: true,
            requireDirectory: true,
          });
          if (quarantineEntry) {
            assertManagedClonePath(marketplaceRoot, removed, { allowMissing: true });
            renameManagedPluginStorageEntry(marketplaceRoot, quarantinePath, managedClonePath);
            assertManagedClonePath(marketplaceRoot, removed);
          }
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [error, ...rollbackErrors],
          `${error instanceof Error ? error.message : String(error)} Marketplace removal rollback also failed.`
        );
      }
      throw error;
    }
  },

  installFromMarketplace: async (pluginId: string): Promise<PluginRegistry> => {
    const id = assertValidPluginId(pluginId);
    const registry = readRegistry();
    const resolved = resolveMarketplacePackage(id, registry.marketplaceSources ?? []);
    if (resolved) {
      return installLocalPackageImpl(
        { path: resolved.path },
        resolved.sourceId,
        false,
        resolved.sourceRevision
      );
    }

    throw new Error(
      `Plugin "${pluginId}" not found in marketplace. Add a marketplace source containing .codex-plugin/plugin.json, or install it from a local path.`
    );
  },

  updateFromMarketplace: async (pluginId: string): Promise<PluginRegistry> => {
    const id = assertValidPluginId(pluginId);
    const registry = readRegistry();
    const installed = registry.plugins.find(
      (plugin) => plugin.id === id && plugin.source === 'local'
    );
    if (!installed) throw new Error(`Plugin "${pluginId}" is not installed.`);
    if (!installed.marketplaceSourceId) {
      throw new Error(
        `Plugin "${pluginId}" was installed from a local package. Select a newer local package to update it.`
      );
    }
    const resolved = resolveMarketplacePackage(
      id,
      registry.marketplaceSources ?? [],
      installed.marketplaceSourceId
    );
    if (!resolved) {
      throw new Error(
        `The recorded marketplace source for plugin "${pluginId}" is no longer available.`
      );
    }
    return installLocalPackageImpl(
      { path: resolved.path },
      resolved.sourceId,
      true,
      resolved.sourceRevision
    );
  },

  // ── Built-in plugins ──

  listBuiltin: async () => {
    const { configuredCuaDriverRuntime, listBuiltinPlugins } = await import('./builtin-plugins');
    const builtins = listBuiltinPlugins();
    const { mcpHostService } = await import('../mcp');
    const { buildCuaDriverHealth, getCuaDriverPermissionStatus } =
      await import('../computer-use/cua-driver-runtime');
    return builtins.map((bp) => {
      if (bp.id === 'cua-driver') {
        const runtime = configuredCuaDriverRuntime();
        const connection = mcpHostService.getTrustedCuaConnection();
        const externalConnection = connection
          ? undefined
          : mcpHostService.getConnection('cua-driver');
        return {
          ...bp,
          runtimeHealth: buildCuaDriverHealth({
            runtime,
            enabled: bp.enabled,
            connection: connection
              ? {
                  status: connection.status,
                  toolCount: connection.server.tools?.length ?? 0,
                  error: connection.server.error,
                }
              : undefined,
            externalConnection: externalConnection
              ? {
                  status: externalConnection.status,
                  toolCount: externalConnection.server.tools?.length ?? 0,
                  error: externalConnection.server.error,
                }
              : undefined,
            permissions: getCuaDriverPermissionStatus(runtime),
          }),
        };
      }
      if (!bp.installed || bp.status !== 'available' || !bp.path) return bp;
      const manifestDetails = readPluginManifest(bp.path);
      return {
        ...bp,
        skills: manifestDetails.manifest?.skills ?? [],
      };
    });
  },

  setBuiltinEnabled: async (id: string, enabled: boolean) => {
    const pluginId = assertValidPluginId(id);
    if (typeof enabled !== 'boolean') {
      throw new TypeError('Plugin enabled must be a boolean.');
    }
    const { setBuiltinPluginEnabled } = await import('./builtin-plugins');
    setBuiltinPluginEnabled(pluginId, enabled);
    return pluginRegistryService.list();
  },

  installOrUpdateBuiltin: async (id: string) => {
    const pluginId = assertValidPluginId(id);
    const { installOrUpdateBuiltinPlugin } = await import('./builtin-plugins');
    await installOrUpdateBuiltinPlugin(pluginId);
    return pluginRegistryService.list();
  },

  repairBuiltin: async (id: string) => {
    const pluginId = assertValidPluginId(id);
    const { repairBuiltinPlugin } = await import('./builtin-plugins');
    await repairBuiltinPlugin(pluginId);
    return pluginRegistryService.list();
  },

  repairBuiltinIntegration: async (id: string) => {
    const pluginId = assertValidPluginId(id);
    const { repairBuiltinIntegration } = await import('./builtin-plugins');
    repairBuiltinIntegration(pluginId);
    return pluginRegistryService.list();
  },

  uninstallBuiltin: async (id: string) => {
    const pluginId = assertValidPluginId(id);
    const { uninstallBuiltinPlugin } = await import('./builtin-plugins');
    uninstallBuiltinPlugin(pluginId);
    return pluginRegistryService.list();
  },

  requestBuiltinPermissions: async (id: string) => {
    const pluginId = assertValidPluginId(id);
    if (pluginId !== 'cua-driver') {
      throw new Error(
        `Built-in plugin "${pluginId}" does not expose a permission onboarding flow.`
      );
    }
    const { configuredCuaDriverRuntime, listBuiltinPlugins } = await import('./builtin-plugins');
    const { requestCuaDriverPermissions } = await import('../computer-use/cua-driver-runtime');
    const runtime = configuredCuaDriverRuntime();
    await requestCuaDriverPermissions(runtime);
    return listBuiltinPlugins();
  },
};
