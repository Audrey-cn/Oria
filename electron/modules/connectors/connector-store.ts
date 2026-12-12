import {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import type { ConnectorOwner, DeclarationKind, InternalConnectorOwnerId } from './types';
import { readConnectorAccountStoreVersion } from './account-store';

const STORE_SCHEMA_VERSION = 1;
const JOURNAL_SCHEMA = 'connector-transaction-v1';
const HASH_PATTERN = /^(?:absent|[a-f0-9]{64})$/;
const OWNER_PATTERN = /^owner_[a-f0-9]{64}$/;
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_PERSISTED_BYTES = 8 * 1024 * 1024;

export const CONNECTOR_TRANSACTION_STATES = [
  'prepared',
  'package-swapped',
  'registry-written',
  'broker-written',
  'bindings-written',
  'committed',
  'cleanup-complete',
] as const;

export const CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY = '.connector-transaction-v1';

export type ConnectorTransactionState = (typeof CONNECTOR_TRANSACTION_STATES)[number];

export interface PersistedConnectorEntry {
  entryId: string;
  key: string;
  kind: DeclarationKind;
  requiredComponents: readonly string[];
}

export interface PersistedConnectorOwner {
  ownerId: InternalConnectorOwnerId;
  pluginId: string;
  enabled: boolean;
  recordHash: string;
  ownerGeneration: number;
  entries: readonly PersistedConnectorEntry[];
}

export interface ConnectorStoreSnapshot {
  schemaVersion: 1;
  storeVersion: number;
  owners: readonly PersistedConnectorOwner[];
}

export interface ConnectorStoreMutationPlan {
  readonly operation: 'upsert' | 'replace' | 'remove';
  readonly ownerId?: InternalConnectorOwnerId;
  readonly previousOwnerId?: InternalConnectorOwnerId;
  readonly preSnapshot: ConnectorStoreSnapshot;
  readonly postSnapshot: ConnectorStoreSnapshot;
  readonly persistedOwner?: PersistedConnectorOwner;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export class ConnectorStoreReadError extends Error {
  constructor(
    readonly filePath: string,
    detail: string
  ) {
    super(`Connector store is unreadable: ${detail}`);
    this.name = 'ConnectorStoreReadError';
  }
}

export class ConnectorTransactionReadError extends Error {
  constructor(
    readonly filePath: string,
    detail: string
  ) {
    super(`Connector transaction journal is unreadable: ${detail}`);
    this.name = 'ConnectorTransactionReadError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sameStableMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function readSafePersistedJson(path: string): unknown {
  const before = lstatSync(path, { bigint: true });
  if (
    before.isSymbolicLink() ||
    !before.isFile() ||
    before.size > BigInt(MAX_PERSISTED_BYTES) ||
    (process.platform !== 'win32' && (before.mode & 0o077n) !== 0n)
  ) {
    throw new Error('unsafe persisted file');
  }
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(descriptor, { bigint: true });
    if (!opened.isFile() || !sameStableMetadata(before, opened)) {
      throw new Error('persisted file changed');
    }
    const bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (count === 0) throw new Error('persisted file changed');
      offset += count;
    }
    const afterRead = fstatSync(descriptor, { bigint: true });
    const afterPath = lstatSync(path, { bigint: true });
    if (!sameStableMetadata(opened, afterRead) || !sameStableMetadata(opened, afterPath)) {
      throw new Error('persisted file changed');
    }
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function fsyncTree(path: string): void {
  if (!existsSync(path)) return;
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
    throw new Error('Cannot fsync unsafe transaction evidence.');
  }
  if (stat.isDirectory()) {
    for (const child of readdirSync(path)) fsyncTree(join(path, child));
    fsyncDirectorySync(path);
    return;
  }
  fsyncFileSync(path);
}

function atomicWriteJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, path);
    chmodSync(path, 0o600);
    fsyncDirectorySync(dirname(path));
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
}

function ownerRecordHash(owner: ConnectorOwner): string {
  return createHash('sha256')
    .update('newcc-connector-owner-record-v1\0', 'utf8')
    .update(
      JSON.stringify({
        ownerId: owner.ownerId,
        pluginId: owner.pluginId,
        packageDigest: owner.packageDigest,
        declarationDigest: owner.declarationDigest,
        inventory: owner.inventory,
      }),
      'utf8'
    )
    .digest('hex');
}

export function hashConnectorOwner(owner: ConnectorOwner): string {
  return ownerRecordHash(owner);
}

function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = new Set(allowed);
  if (Object.keys(value).some((key) => !keys.has(key))) throw new Error('unknown field');
}

function validateStore(value: unknown): ConnectorStoreSnapshot {
  if (!isRecord(value)) throw new Error('expected object');
  assertExactKeys(value, ['schemaVersion', 'storeVersion', 'owners']);
  if (value.schemaVersion !== STORE_SCHEMA_VERSION) throw new Error('unsupported schema version');
  if (!Number.isSafeInteger(value.storeVersion) || Number(value.storeVersion) < 0) {
    throw new Error('invalid store version');
  }
  if (!Array.isArray(value.owners)) throw new Error('invalid owners');
  const seenOwners = new Set<string>();
  const seenEntries = new Set<string>();
  const seenGenerations = new Set<number>();
  for (const rawOwner of value.owners) {
    if (!isRecord(rawOwner)) throw new Error('invalid owner');
    assertExactKeys(rawOwner, [
      'ownerId',
      'pluginId',
      'enabled',
      'recordHash',
      'ownerGeneration',
      'entries',
    ]);
    if (typeof rawOwner.ownerId !== 'string' || !OWNER_PATTERN.test(rawOwner.ownerId)) {
      throw new Error('invalid owner id');
    }
    if (seenOwners.has(rawOwner.ownerId)) throw new Error('duplicate owner');
    seenOwners.add(rawOwner.ownerId);
    if (typeof rawOwner.pluginId !== 'string' || !SAFE_ID.test(rawOwner.pluginId)) {
      throw new Error('invalid plugin id');
    }
    if (typeof rawOwner.enabled !== 'boolean' || !HASH_PATTERN.test(String(rawOwner.recordHash))) {
      throw new Error('invalid owner record');
    }
    if (!Number.isSafeInteger(rawOwner.ownerGeneration) || Number(rawOwner.ownerGeneration) <= 0) {
      throw new Error('invalid owner generation');
    }
    if (seenGenerations.has(Number(rawOwner.ownerGeneration))) {
      throw new Error('duplicate owner generation');
    }
    seenGenerations.add(Number(rawOwner.ownerGeneration));
    if (!Array.isArray(rawOwner.entries)) throw new Error('invalid owner entries');
    for (const rawEntry of rawOwner.entries) {
      if (!isRecord(rawEntry)) throw new Error('invalid entry');
      assertExactKeys(rawEntry, ['entryId', 'key', 'kind', 'requiredComponents']);
      if (typeof rawEntry.entryId !== 'string' || !/^[0-9a-f-]{36}$/i.test(rawEntry.entryId)) {
        throw new Error('invalid entry id');
      }
      if (seenEntries.has(rawEntry.entryId)) throw new Error('duplicate entry id');
      seenEntries.add(rawEntry.entryId);
      if (typeof rawEntry.key !== 'string' || !SAFE_ID.test(rawEntry.key)) {
        throw new Error('invalid declaration key');
      }
      if (!['mcp', 'app', 'hook'].includes(String(rawEntry.kind))) {
        throw new Error('invalid declaration kind');
      }
      if (
        !Array.isArray(rawEntry.requiredComponents) ||
        rawEntry.requiredComponents.some(
          (component) => typeof component !== 'string' || !SAFE_ID.test(component)
        )
      ) {
        throw new Error('invalid required components');
      }
    }
  }
  return structuredClone(value) as unknown as ConnectorStoreSnapshot;
}

export class ConnectorStore {
  private state: ConnectorStoreSnapshot | undefined;
  private readonly issuedPlans = new WeakMap<object, ConnectorStoreMutationPlan>();

  constructor(readonly filePath: string) {}

  snapshot(): ConnectorStoreSnapshot {
    this.state ??= this.read();
    return structuredClone(this.state);
  }

  reload(): ConnectorStoreSnapshot {
    this.state = this.read();
    return this.snapshot();
  }

  upsert(
    owner: ConnectorOwner,
    options: { forceNewGeneration?: boolean; plan?: ConnectorStoreMutationPlan } = {}
  ): PersistedConnectorOwner {
    const plan = options.plan ?? this.planUpsert(owner, options);
    const issued = this.consumePlan(plan);
    if (
      issued.operation !== 'upsert' ||
      issued.ownerId !== owner.ownerId ||
      !issued.persistedOwner ||
      issued.persistedOwner.recordHash !== ownerRecordHash(owner)
    ) {
      throw new Error('Connector store mutation plan is invalid.');
    }
    this.applyPlan(issued);
    return structuredClone(issued.persistedOwner);
  }

  planUpsert(
    owner: ConnectorOwner,
    options: { forceNewGeneration?: boolean } = {}
  ): ConnectorStoreMutationPlan {
    const state = this.snapshot();
    const previous = state.owners.find((candidate) => candidate.ownerId === owner.ownerId);
    const maxGeneration = state.owners.reduce(
      (maximum, candidate) => Math.max(maximum, candidate.ownerGeneration),
      state.storeVersion
    );
    const previousEntries = new Map(
      previous?.entries.map((entry) => [`${entry.kind}:${entry.key}`, entry])
    );
    const persisted: PersistedConnectorOwner = {
      ownerId: owner.ownerId,
      pluginId: owner.pluginId,
      enabled: owner.enabled,
      recordHash: ownerRecordHash(owner),
      ownerGeneration:
        previous && !options.forceNewGeneration && (previous.enabled || !owner.enabled)
          ? previous.ownerGeneration
          : maxGeneration + 1,
      entries: owner.inventory.declarations.map((declaration) => {
        const prior = previousEntries.get(`${declaration.kind}:${declaration.key}`);
        return {
          entryId: prior?.entryId ?? randomUUID(),
          key: declaration.key,
          kind: declaration.kind,
          requiredComponents: declaration.kind === 'mcp' ? [...declaration.requiredComponents] : [],
        };
      }),
    };
    return this.issuePlan({
      operation: 'upsert' as const,
      ownerId: owner.ownerId,
      preSnapshot: structuredClone(state),
      postSnapshot: {
        schemaVersion: 1,
        storeVersion: state.storeVersion + 1,
        owners: [
          persisted,
          ...state.owners.filter((candidate) => candidate.ownerId !== owner.ownerId),
        ],
      },
      persistedOwner: structuredClone(persisted),
    });
  }

  replace(
    previousOwnerId: InternalConnectorOwnerId,
    owner: ConnectorOwner,
    plan = this.planReplace(previousOwnerId, owner)
  ): PersistedConnectorOwner {
    const issued = this.consumePlan(plan);
    if (
      issued.operation !== 'replace' ||
      issued.ownerId !== owner.ownerId ||
      issued.previousOwnerId !== previousOwnerId ||
      !issued.persistedOwner ||
      issued.persistedOwner.recordHash !== ownerRecordHash(owner)
    ) {
      throw new Error('Connector store mutation plan is invalid.');
    }
    this.applyPlan(issued);
    return structuredClone(issued.persistedOwner);
  }

  planReplace(
    previousOwnerId: InternalConnectorOwnerId,
    owner: ConnectorOwner
  ): ConnectorStoreMutationPlan {
    const state = this.snapshot();
    const nextGeneration =
      state.owners.reduce(
        (maximum, candidate) => Math.max(maximum, candidate.ownerGeneration),
        state.storeVersion
      ) + 2;
    const persisted: PersistedConnectorOwner = {
      ownerId: owner.ownerId,
      pluginId: owner.pluginId,
      enabled: owner.enabled,
      recordHash: ownerRecordHash(owner),
      ownerGeneration: nextGeneration,
      entries: owner.inventory.declarations.map((declaration) => ({
        entryId: randomUUID(),
        key: declaration.key,
        kind: declaration.kind,
        requiredComponents: declaration.kind === 'mcp' ? [...declaration.requiredComponents] : [],
      })),
    };
    return this.issuePlan({
      operation: 'replace' as const,
      ownerId: owner.ownerId,
      previousOwnerId,
      preSnapshot: structuredClone(state),
      postSnapshot: {
        schemaVersion: 1,
        storeVersion: state.storeVersion + 1,
        owners: [
          persisted,
          ...state.owners.filter(
            (candidate) =>
              candidate.ownerId !== previousOwnerId && candidate.ownerId !== persisted.ownerId
          ),
        ],
      },
      persistedOwner: structuredClone(persisted),
    });
  }

  setEnabled(ownerId: InternalConnectorOwnerId, enabled: boolean): void {
    const state = this.snapshot();
    if (!state.owners.some((owner) => owner.ownerId === ownerId)) return;
    this.persist({
      schemaVersion: 1,
      storeVersion: state.storeVersion + 1,
      owners: state.owners.map((owner) =>
        owner.ownerId === ownerId ? { ...owner, enabled } : owner
      ),
    });
  }

  remove(ownerId: InternalConnectorOwnerId, plan?: ConnectorStoreMutationPlan): void {
    if (plan) {
      const issued = this.consumePlan(plan);
      if (issued.operation !== 'remove' || issued.previousOwnerId !== ownerId) {
        throw new Error('Connector store mutation plan is invalid.');
      }
      this.applyPlan(issued);
      return;
    }
    const planned = this.planRemove(ownerId);
    if (planned) this.applyPlan(this.consumePlan(planned));
  }

  planRemove(ownerId: InternalConnectorOwnerId): ConnectorStoreMutationPlan | undefined {
    const state = this.snapshot();
    if (!state.owners.some((owner) => owner.ownerId === ownerId)) return undefined;
    return this.issuePlan({
      operation: 'remove' as const,
      previousOwnerId: ownerId,
      preSnapshot: structuredClone(state),
      postSnapshot: {
        schemaVersion: 1,
        storeVersion: state.storeVersion + 1,
        owners: state.owners.filter((owner) => owner.ownerId !== ownerId),
      },
    });
  }

  restore(snapshot: ConnectorStoreSnapshot): void {
    this.persist(validateStore(snapshot));
  }

  flush(): void {
    if (this.state && existsSync(this.filePath)) fsyncDirectorySync(dirname(this.filePath));
  }

  private read(): ConnectorStoreSnapshot {
    if (!existsSync(this.filePath)) return { schemaVersion: 1, storeVersion: 0, owners: [] };
    try {
      return validateStore(readSafePersistedJson(this.filePath));
    } catch (error) {
      throw new ConnectorStoreReadError(
        this.filePath,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  private applyPlan(plan: ConnectorStoreMutationPlan): void {
    const durable = this.read();
    if (JSON.stringify(durable) !== JSON.stringify(plan.preSnapshot)) {
      this.state = structuredClone(durable);
      throw new Error('Connector store changed before planned mutation.');
    }
    this.persist(validateStore(plan.postSnapshot));
  }

  private issuePlan(plan: ConnectorStoreMutationPlan): ConnectorStoreMutationPlan {
    const canonical = structuredClone(plan);
    const handle = deepFreeze(structuredClone(canonical));
    this.issuedPlans.set(handle, canonical);
    return handle;
  }

  private consumePlan(plan: ConnectorStoreMutationPlan): ConnectorStoreMutationPlan {
    const issued = this.issuedPlans.get(plan);
    if (!issued) throw new Error('Connector store mutation plan is invalid.');
    this.issuedPlans.delete(plan);
    return issued;
  }

  private persist(next: ConnectorStoreSnapshot): void {
    const validated = validateStore(next);
    atomicWriteJson(this.filePath, validated);
    this.state = structuredClone(validated);
  }
}

type TupleHashes = Readonly<{
  package: string;
  registry: string;
  broker: string;
  bindings: string;
}>;

export interface ConnectorTransactionPaths {
  packageTarget: string;
  packageBackup: string;
  registryTarget: string;
  registryBackup: string;
  brokerTarget: string;
  brokerBackup: string;
  bindingsTarget?: string;
  bindingsBackup?: string;
}

export interface ConnectorRecoveryContext {
  userDataDir: string;
  pluginsRoot: string;
  registryTarget: string;
  brokerTarget: string;
  bindingsTarget?: string;
  transactionArtifactsRoot: string;
}

interface ConnectorTransactionRecord {
  schema: typeof JOURNAL_SCHEMA;
  state: ConnectorTransactionState;
  transactionId: string;
  paths: ConnectorTransactionPaths;
  preRecordHashes: TupleHashes;
  postRecordHashes: TupleHashes;
  ownerGenerations: { previous?: number; next?: number };
  expectedStoreVersions: { registry: number; broker: number; bindings: number };
  workingStoreVersions: { registry: number; broker: number; bindings: number };
  brokerMutationIntent?: ConnectorBrokerMutationIntent;
}

interface ConnectorBrokerMutationOwnerIntent {
  ownerId: InternalConnectorOwnerId;
  ownerGeneration: number;
  recordHash: string;
}

export interface ConnectorBrokerMutationIntent {
  schema: 'connector-broker-mutation-v1';
  previous?: ConnectorBrokerMutationOwnerIntent;
  next?: ConnectorBrokerMutationOwnerIntent;
  expectedPostStoreVersions: { broker: number; bindings: number };
  expectedPostRecordHashes: { broker: string; bindings: string };
  expectedCompensatedBinding: { storeVersion: number; recordHash: string };
}

export interface ConnectorTransactionPrepareInput {
  transactionId: string;
  paths: ConnectorTransactionPaths;
  preRecordHashes: TupleHashes;
  postRecordHashes: TupleHashes;
  ownerGenerations: { previous?: number; next?: number };
  expectedStoreVersions: { registry: number; broker: number; bindings: number };
  workingStoreVersions?: { registry: number; broker: number; bindings: number };
  brokerMutationIntent?: ConnectorBrokerMutationIntent;
}

function assertManagedJournalPath(root: string, path: string): void {
  if (!isAbsolute(path)) throw new Error('transaction path must be absolute');
  const rel = relative(root, resolve(path));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('transaction path is outside its managed root');
  }
}

function validateJournal(value: unknown, filePath: string): ConnectorTransactionRecord {
  if (!isRecord(value)) throw new ConnectorTransactionReadError(filePath, 'expected object');
  assertExactKeys(value, [
    'schema',
    'state',
    'transactionId',
    'paths',
    'preRecordHashes',
    'postRecordHashes',
    'ownerGenerations',
    'expectedStoreVersions',
    'workingStoreVersions',
    'brokerMutationIntent',
  ]);
  if (value.schema !== JOURNAL_SCHEMA) {
    throw new ConnectorTransactionReadError(filePath, 'unsupported schema');
  }
  if (!CONNECTOR_TRANSACTION_STATES.includes(value.state as ConnectorTransactionState)) {
    throw new ConnectorTransactionReadError(filePath, 'unknown state');
  }
  if (typeof value.transactionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.transactionId)) {
    throw new ConnectorTransactionReadError(filePath, 'invalid transaction id');
  }
  if (!isRecord(value.paths)) throw new ConnectorTransactionReadError(filePath, 'invalid paths');
  assertExactKeys(value.paths, [
    'packageTarget',
    'packageBackup',
    'registryTarget',
    'registryBackup',
    'brokerTarget',
    'brokerBackup',
    'bindingsTarget',
    'bindingsBackup',
  ]);
  for (const key of [
    'packageTarget',
    'packageBackup',
    'registryTarget',
    'registryBackup',
    'brokerTarget',
    'brokerBackup',
  ] as const) {
    if (typeof value.paths[key] !== 'string') {
      throw new ConnectorTransactionReadError(filePath, `missing ${key}`);
    }
  }
  if ((value.paths.bindingsTarget === undefined) !== (value.paths.bindingsBackup === undefined)) {
    throw new ConnectorTransactionReadError(filePath, 'incomplete bindings paths');
  }
  const root = dirname(filePath);
  for (const [key, path] of Object.entries(value.paths)) {
    if (typeof path !== 'string') throw new ConnectorTransactionReadError(filePath, 'invalid path');
    try {
      assertManagedJournalPath(root, path);
    } catch {
      throw new ConnectorTransactionReadError(filePath, `unsafe ${key}`);
    }
  }
  for (const field of ['preRecordHashes', 'postRecordHashes'] as const) {
    const hashes = value[field];
    if (!isRecord(hashes)) throw new ConnectorTransactionReadError(filePath, 'invalid hashes');
    assertExactKeys(
      hashes,
      hashes.bindings === undefined
        ? ['package', 'registry', 'broker']
        : ['package', 'registry', 'broker', 'bindings']
    );
    if (
      Object.values(hashes).some((hash) => typeof hash !== 'string' || !HASH_PATTERN.test(hash))
    ) {
      throw new ConnectorTransactionReadError(filePath, 'invalid hash');
    }
  }
  if (!isRecord(value.ownerGenerations) || !isRecord(value.expectedStoreVersions)) {
    throw new ConnectorTransactionReadError(filePath, 'invalid generation metadata');
  }
  const bindingEvidencePresence = [
    value.preRecordHashes,
    value.postRecordHashes,
    value.expectedStoreVersions,
  ].map((record) => isRecord(record) && Object.prototype.hasOwnProperty.call(record, 'bindings'));
  if (bindingEvidencePresence.some(Boolean) && !bindingEvidencePresence.every(Boolean)) {
    throw new ConnectorTransactionReadError(filePath, 'inconsistent bindings evidence');
  }
  assertExactKeys(value.ownerGenerations, ['previous', 'next']);
  for (const generation of Object.values(value.ownerGenerations)) {
    if (
      generation !== undefined &&
      (!Number.isSafeInteger(generation) || Number(generation) <= 0)
    ) {
      throw new ConnectorTransactionReadError(filePath, 'invalid owner generation');
    }
  }
  assertExactKeys(
    value.expectedStoreVersions,
    value.expectedStoreVersions.bindings === undefined
      ? ['registry', 'broker']
      : ['registry', 'broker', 'bindings']
  );
  for (const key of ['registry', 'broker'] as const) {
    if (
      !Number.isSafeInteger(value.expectedStoreVersions[key]) ||
      Number(value.expectedStoreVersions[key]) < 0
    ) {
      throw new ConnectorTransactionReadError(filePath, 'invalid store version');
    }
  }
  if (
    value.paths.bindingsTarget !== undefined &&
    (
      [value.preRecordHashes, value.postRecordHashes, value.expectedStoreVersions] as Array<
        Record<string, unknown>
      >
    ).some((record) => record.bindings === undefined)
  ) {
    throw new ConnectorTransactionReadError(filePath, 'incomplete bindings evidence');
  }
  if (
    value.expectedStoreVersions.bindings !== undefined &&
    (!Number.isSafeInteger(value.expectedStoreVersions.bindings) ||
      Number(value.expectedStoreVersions.bindings) < 0)
  ) {
    throw new ConnectorTransactionReadError(filePath, 'invalid store version');
  }
  const normalized = structuredClone(value) as Record<string, unknown>;
  if (value.workingStoreVersions === undefined) {
    if (value.paths.bindingsTarget !== undefined) {
      throw new ConnectorTransactionReadError(filePath, 'missing working store versions');
    }
    normalized.workingStoreVersions = structuredClone(value.expectedStoreVersions);
  } else {
    if (!isRecord(value.workingStoreVersions)) {
      throw new ConnectorTransactionReadError(filePath, 'invalid working store versions');
    }
    assertExactKeys(
      value.workingStoreVersions,
      value.workingStoreVersions.bindings === undefined
        ? ['registry', 'broker']
        : ['registry', 'broker', 'bindings']
    );
    for (const version of Object.values(value.workingStoreVersions)) {
      if (!Number.isSafeInteger(version) || Number(version) < 0) {
        throw new ConnectorTransactionReadError(filePath, 'invalid working store version');
      }
    }
    if (
      value.paths.bindingsTarget !== undefined &&
      value.workingStoreVersions.bindings === undefined
    ) {
      throw new ConnectorTransactionReadError(filePath, 'incomplete working store versions');
    }
  }
  if (value.brokerMutationIntent !== undefined) {
    const intent = value.brokerMutationIntent;
    if (!isRecord(intent)) {
      throw new ConnectorTransactionReadError(filePath, 'invalid broker mutation intent');
    }
    assertExactKeys(intent, [
      'schema',
      'previous',
      'next',
      'expectedPostStoreVersions',
      'expectedPostRecordHashes',
      'expectedCompensatedBinding',
    ]);
    if (intent.schema !== 'connector-broker-mutation-v1') {
      throw new ConnectorTransactionReadError(filePath, 'invalid broker mutation intent');
    }
    for (const key of ['previous', 'next'] as const) {
      const candidate = intent[key];
      if (candidate === undefined) continue;
      if (!isRecord(candidate)) {
        throw new ConnectorTransactionReadError(filePath, 'invalid broker owner intent');
      }
      assertExactKeys(candidate, ['ownerId', 'ownerGeneration', 'recordHash']);
      if (
        typeof candidate.ownerId !== 'string' ||
        !OWNER_PATTERN.test(candidate.ownerId) ||
        !Number.isSafeInteger(candidate.ownerGeneration) ||
        Number(candidate.ownerGeneration) <= 0 ||
        typeof candidate.recordHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(candidate.recordHash)
      ) {
        throw new ConnectorTransactionReadError(filePath, 'invalid broker owner intent');
      }
    }
    for (const field of [
      'expectedPostStoreVersions',
      'expectedPostRecordHashes',
      'expectedCompensatedBinding',
    ] as const) {
      if (!isRecord(intent[field])) {
        throw new ConnectorTransactionReadError(filePath, 'invalid broker mutation evidence');
      }
    }
    const expectedPostStoreVersions = intent.expectedPostStoreVersions as Record<string, unknown>;
    const expectedPostRecordHashes = intent.expectedPostRecordHashes as Record<string, unknown>;
    const expectedCompensatedBinding = intent.expectedCompensatedBinding as Record<string, unknown>;
    assertExactKeys(expectedPostStoreVersions, ['broker', 'bindings']);
    assertExactKeys(expectedPostRecordHashes, ['broker', 'bindings']);
    assertExactKeys(expectedCompensatedBinding, ['storeVersion', 'recordHash']);
    if (
      Object.values(expectedPostStoreVersions).some(
        (version) => !Number.isSafeInteger(version) || Number(version) < 0
      ) ||
      !Number.isSafeInteger(expectedCompensatedBinding.storeVersion) ||
      Number(expectedCompensatedBinding.storeVersion) < 0 ||
      Object.values(expectedPostRecordHashes).some(
        (hash) => typeof hash !== 'string' || !HASH_PATTERN.test(hash)
      ) ||
      typeof expectedCompensatedBinding.recordHash !== 'string' ||
      !HASH_PATTERN.test(expectedCompensatedBinding.recordHash)
    ) {
      throw new ConnectorTransactionReadError(filePath, 'invalid broker mutation evidence');
    }
    const typedIntent = intent as unknown as ConnectorBrokerMutationIntent;
    for (const key of ['previous', 'next'] as const) {
      const ownerIntent = typedIntent[key];
      const ownerGeneration = value.ownerGenerations[key];
      if (
        (ownerIntent === undefined) !== (ownerGeneration === undefined) ||
        (ownerIntent !== undefined && ownerIntent.ownerGeneration !== ownerGeneration)
      ) {
        throw new ConnectorTransactionReadError(filePath, 'inconsistent broker owner intent');
      }
    }
  }
  (normalized.preRecordHashes as Record<string, unknown>).bindings ??= 'absent';
  (normalized.postRecordHashes as Record<string, unknown>).bindings ??= 'absent';
  (normalized.expectedStoreVersions as Record<string, unknown>).bindings ??= 0;
  (normalized.workingStoreVersions as Record<string, unknown>).bindings ??= 0;
  return normalized as unknown as ConnectorTransactionRecord;
}

export class ConnectorTransactionJournal {
  constructor(
    readonly filePath: string,
    private readonly configuredRecoveryContext?: ConnectorRecoveryContext
  ) {}

  hashPath(path: string): string {
    if (!existsSync(path)) return 'absent';
    const digest = createHash('sha256').update('newcc-connector-transaction-path-v1\0');
    const visit = (current: string, relativePath: string): void => {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        throw new Error('Transaction evidence contains a link or special file.');
      }
      if (stat.isDirectory()) {
        digest.update(`d\0${relativePath}\0`);
        for (const child of readdirSync(current).sort()) {
          visit(join(current, child), relativePath ? `${relativePath}/${child}` : child);
        }
      } else {
        const bytes = readFileSync(current);
        digest.update(`f\0${relativePath}\0${bytes.length}\0`);
        digest.update(bytes);
      }
    };
    visit(path, '');
    return digest.digest('hex');
  }

  hashJsonValue(value: unknown): string {
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    return createHash('sha256')
      .update('newcc-connector-transaction-path-v1\0')
      .update(`f\0\0${bytes.length}\0`)
      .update(bytes)
      .digest('hex');
  }

  prepare(input: ConnectorTransactionPrepareInput): void {
    if (existsSync(this.filePath)) {
      throw new ConnectorTransactionReadError(this.filePath, 'unfinished transaction exists');
    }
    const record: ConnectorTransactionRecord = {
      schema: JOURNAL_SCHEMA,
      state: 'prepared',
      ...structuredClone(input),
      workingStoreVersions: structuredClone(
        input.workingStoreVersions ?? input.expectedStoreVersions
      ),
    };
    validateJournal(record, this.filePath);
    atomicWriteJson(this.filePath, record);
  }

  transition(
    state: Exclude<ConnectorTransactionState, 'prepared'>,
    update: {
      postRecordHashes?: TupleHashes;
      ownerGenerations?: { previous?: number; next?: number };
      expectedStoreVersions?: { registry: number; broker: number; bindings: number };
      workingStoreVersions?: { registry: number; broker: number; bindings: number };
    } = {}
  ): void {
    const current = this.read();
    const currentIndex = CONNECTOR_TRANSACTION_STATES.indexOf(current.state);
    const nextIndex = CONNECTOR_TRANSACTION_STATES.indexOf(state);
    if (nextIndex !== currentIndex + 1) {
      throw new Error('Connector transaction transition is out of order.');
    }
    atomicWriteJson(this.filePath, {
      ...current,
      state,
      ...(update.postRecordHashes ? { postRecordHashes: update.postRecordHashes } : {}),
      ...(update.ownerGenerations ? { ownerGenerations: update.ownerGenerations } : {}),
      ...(update.expectedStoreVersions
        ? { expectedStoreVersions: update.expectedStoreVersions }
        : {}),
      ...(update.workingStoreVersions ? { workingStoreVersions: update.workingStoreVersions } : {}),
    });
  }

  clearCompleted(): void {
    const record = this.read();
    if (record.state !== 'cleanup-complete') {
      throw new Error('Connector transaction cleanup is incomplete.');
    }
    unlinkSync(this.filePath);
    fsyncDirectorySync(dirname(this.filePath));
  }

  recover(options: {
    revokeOwner(ownerGeneration: number): void;
    trustedContext?: ConnectorRecoveryContext;
    reloadBrokerStore?: () => unknown;
    reloadBindingStore?: () => unknown;
  }): 'none' | 'rolled-back' | 'committed' {
    if (!existsSync(this.filePath)) {
      this.cleanupOrphanArtifacts(options.trustedContext ?? this.configuredRecoveryContext);
      return 'none';
    }
    const record = this.read();
    const paths = this.resolveTrustedPaths(
      record.paths,
      options.trustedContext ?? this.configuredRecoveryContext
    );
    const committed =
      CONNECTOR_TRANSACTION_STATES.indexOf(record.state) >=
      CONNECTOR_TRANSACTION_STATES.indexOf('committed');
    if (record.ownerGenerations.previous) {
      options.revokeOwner(record.ownerGenerations.previous);
    }
    const nextGenerationCouldBeLive =
      !record.brokerMutationIntent ||
      committed ||
      this.matchesStoreEvidence(
        paths.brokerTarget,
        'broker',
        record.brokerMutationIntent.expectedPostStoreVersions.broker,
        record.brokerMutationIntent.expectedPostRecordHashes.broker
      );
    if (record.ownerGenerations.next && nextGenerationCouldBeLive) {
      options.revokeOwner(record.ownerGenerations.next);
    }
    if (committed) {
      this.assertStoreVersions(paths, record.expectedStoreVersions, false);
      this.assertTuple(paths, record.postRecordHashes, false);
      this.cleanupBackups(paths);
      this.cleanupArtifactsRoot(paths);
      if (record.state !== 'cleanup-complete') {
        atomicWriteJson(this.filePath, { ...record, state: 'cleanup-complete' });
      }
      unlinkSync(this.filePath);
      fsyncDirectorySync(dirname(this.filePath));
      return 'committed';
    }

    if (record.state === 'prepared') {
      try {
        this.assertStoreVersions(paths, record.expectedStoreVersions, false);
        this.assertTuple(paths, record.preRecordHashes, false);
      } catch {
        this.assertStoreVersions(paths, record.expectedStoreVersions, true);
        this.assertTuple(paths, record.preRecordHashes, true);
        if (record.brokerMutationIntent) this.assertBrokerMutationTargets(paths, record);
        else this.assertStoreVersions(paths, record.workingStoreVersions, false);
        this.restorePath(paths.packageTarget, paths.packageBackup, record.preRecordHashes.package);
        this.restorePath(
          paths.registryTarget,
          paths.registryBackup,
          record.preRecordHashes.registry
        );
        this.restorePath(paths.brokerTarget, paths.brokerBackup, record.preRecordHashes.broker);
        if (paths.bindingsTarget && paths.bindingsBackup) {
          this.restorePath(
            paths.bindingsTarget,
            paths.bindingsBackup,
            record.preRecordHashes.bindings
          );
        }
        options.reloadBrokerStore?.();
        options.reloadBindingStore?.();
      }
      this.cleanupBackups(paths);
      this.cleanupArtifactsRoot(paths);
      unlinkSync(this.filePath);
      fsyncDirectorySync(dirname(this.filePath));
      return 'rolled-back';
    }

    this.assertStoreVersions(paths, record.expectedStoreVersions, true);
    this.assertTuple(paths, record.preRecordHashes, true);
    const bindingCompensated = record.brokerMutationIntent
      ? this.assertBrokerMutationTargets(paths, record)
      : false;
    if (!record.brokerMutationIntent) {
      this.assertStoreVersions(paths, record.workingStoreVersions, false);
    }
    this.restorePath(paths.packageTarget, paths.packageBackup, record.preRecordHashes.package);
    this.restorePath(paths.registryTarget, paths.registryBackup, record.preRecordHashes.registry);
    this.restorePath(paths.brokerTarget, paths.brokerBackup, record.preRecordHashes.broker);
    if (!bindingCompensated && paths.bindingsTarget && paths.bindingsBackup) {
      this.restorePath(paths.bindingsTarget, paths.bindingsBackup, record.preRecordHashes.bindings);
    }
    options.reloadBrokerStore?.();
    options.reloadBindingStore?.();
    this.assertStoreVersions(paths, record.expectedStoreVersions, false, bindingCompensated);
    this.assertTuple(paths, record.preRecordHashes, false, bindingCompensated);
    this.cleanupBackups(paths);
    this.cleanupArtifactsRoot(paths);
    unlinkSync(this.filePath);
    fsyncDirectorySync(dirname(this.filePath));
    return 'rolled-back';
  }

  private read(): ConnectorTransactionRecord {
    try {
      return validateJournal(readSafePersistedJson(this.filePath), this.filePath);
    } catch (error) {
      if (error instanceof ConnectorTransactionReadError) throw error;
      throw new ConnectorTransactionReadError(
        this.filePath,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  private resolveTrustedPaths(
    untrusted: ConnectorTransactionPaths,
    context: ConnectorRecoveryContext | undefined
  ): ConnectorTransactionPaths {
    if (!context) {
      throw new ConnectorTransactionReadError(this.filePath, 'trusted recovery context missing');
    }
    const userDataDir = resolve(context.userDataDir);
    const pluginsRoot = resolve(context.pluginsRoot);
    const registryTarget = resolve(context.registryTarget);
    const brokerTarget = resolve(context.brokerTarget);
    const bindingsTarget = context.bindingsTarget ? resolve(context.bindingsTarget) : undefined;
    if (
      resolve(dirname(this.filePath)) !== userDataDir ||
      resolve(dirname(pluginsRoot)) !== userDataDir ||
      registryTarget !== join(userDataDir, 'plugins.json') ||
      brokerTarget !== join(userDataDir, 'connector-broker.json') ||
      (bindingsTarget !== undefined &&
        bindingsTarget !== join(userDataDir, 'connector-accounts.json'))
    ) {
      throw new ConnectorTransactionReadError(this.filePath, 'invalid trusted recovery context');
    }
    const transactionArtifactsRoot = resolve(context.transactionArtifactsRoot);
    if (transactionArtifactsRoot !== join(pluginsRoot, CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY)) {
      throw new ConnectorTransactionReadError(this.filePath, 'invalid transaction artifacts root');
    }
    const pluginId = basename(untrusted.packageTarget);
    if (!SAFE_ID.test(pluginId)) {
      throw new ConnectorTransactionReadError(this.filePath, 'invalid managed package target');
    }
    const packageTarget = join(pluginsRoot, pluginId);
    const packageBackupName = basename(untrusted.packageBackup);
    if (
      !['previous', 'package'].includes(packageBackupName) ||
      resolve(untrusted.packageTarget) !== packageTarget
    ) {
      throw new ConnectorTransactionReadError(this.filePath, 'invalid transaction root');
    }
    const expected: ConnectorTransactionPaths = {
      packageTarget,
      packageBackup: join(transactionArtifactsRoot, packageBackupName),
      registryTarget,
      registryBackup: join(transactionArtifactsRoot, 'plugins.previous.json'),
      brokerTarget,
      brokerBackup: join(transactionArtifactsRoot, 'broker.previous.json'),
      ...(untrusted.bindingsTarget !== undefined && bindingsTarget
        ? {
            bindingsTarget,
            bindingsBackup: join(transactionArtifactsRoot, 'accounts.previous.json'),
          }
        : {}),
    };
    if (
      ((untrusted.bindingsTarget !== undefined || untrusted.bindingsBackup !== undefined) &&
        bindingsTarget === undefined) ||
      Object.entries(expected).some(
        ([key, value]) =>
          resolve(untrusted[key as keyof ConnectorTransactionPaths]!) !== resolve(value)
      )
    ) {
      throw new ConnectorTransactionReadError(this.filePath, 'transaction path alias detected');
    }
    const distinct = new Set(Object.values(expected).map((path) => resolve(path)));
    if (distinct.size !== Object.keys(expected).length) {
      throw new ConnectorTransactionReadError(this.filePath, 'overlapping transaction paths');
    }
    if (existsSync(pluginsRoot)) {
      const rootStat = lstatSync(pluginsRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new ConnectorTransactionReadError(this.filePath, 'unsafe managed plugins root');
      }
    }
    if (existsSync(transactionArtifactsRoot)) {
      const transactionStat = lstatSync(transactionArtifactsRoot);
      if (
        transactionStat.isSymbolicLink() ||
        !transactionStat.isDirectory() ||
        dirname(realpathSync(transactionArtifactsRoot)) !== realpathSync(pluginsRoot)
      ) {
        throw new ConnectorTransactionReadError(this.filePath, 'unsafe transaction directory');
      }
    }
    return expected;
  }

  private assertBrokerMutationTargets(
    paths: ConnectorTransactionPaths,
    record: ConnectorTransactionRecord
  ): boolean {
    const intent = record.brokerMutationIntent!;
    const brokerPre = this.matchesStoreEvidence(
      paths.brokerTarget,
      'broker',
      record.expectedStoreVersions.broker,
      record.preRecordHashes.broker
    );
    const brokerPost = this.matchesStoreEvidence(
      paths.brokerTarget,
      'broker',
      intent.expectedPostStoreVersions.broker,
      intent.expectedPostRecordHashes.broker
    );
    const bindingPre = this.matchesStoreEvidence(
      paths.bindingsTarget,
      'bindings',
      record.expectedStoreVersions.bindings,
      record.preRecordHashes.bindings
    );
    const bindingPost = this.matchesStoreEvidence(
      paths.bindingsTarget,
      'bindings',
      intent.expectedPostStoreVersions.bindings,
      intent.expectedPostRecordHashes.bindings
    );
    const bindingCompensated = this.matchesStoreEvidence(
      paths.bindingsTarget,
      'bindings',
      intent.expectedCompensatedBinding.storeVersion,
      intent.expectedCompensatedBinding.recordHash
    );
    const stateIndex = CONNECTOR_TRANSACTION_STATES.indexOf(record.state);
    const registryWrittenIndex = CONNECTOR_TRANSACTION_STATES.indexOf('registry-written');
    const brokerWrittenIndex = CONNECTOR_TRANSACTION_STATES.indexOf('broker-written');
    const accepted =
      stateIndex < registryWrittenIndex
        ? brokerPre && bindingPre
        : stateIndex === registryWrittenIndex
          ? (brokerPre && bindingPre) ||
            (brokerPre && bindingPost) ||
            (brokerPost && bindingPost) ||
            (brokerPre && bindingCompensated)
          : stateIndex >= brokerWrittenIndex && brokerPost && bindingPost;
    if (!accepted) {
      throw new ConnectorTransactionReadError(this.filePath, 'broker mutation evidence mismatch');
    }
    this.assertBrokerOwnerIntent(paths, intent, brokerPost);
    return brokerPre && bindingCompensated && !bindingPre;
  }

  private assertBrokerOwnerIntent(
    paths: ConnectorTransactionPaths,
    intent: ConnectorBrokerMutationIntent,
    brokerPost: boolean
  ): void {
    try {
      const pre = existsSync(paths.brokerBackup)
        ? validateStore(readSafePersistedJson(paths.brokerBackup))
        : { schemaVersion: 1 as const, storeVersion: 0, owners: [] };
      if (intent.previous) {
        const previous = pre.owners.find((owner) => owner.ownerId === intent.previous!.ownerId);
        if (
          !previous ||
          previous.ownerGeneration !== intent.previous.ownerGeneration ||
          previous.recordHash !== intent.previous.recordHash
        ) {
          throw new Error('previous owner mismatch');
        }
      }
      if (brokerPost && intent.next) {
        const post = existsSync(paths.brokerTarget)
          ? validateStore(readSafePersistedJson(paths.brokerTarget))
          : { schemaVersion: 1 as const, storeVersion: 0, owners: [] };
        const next = post.owners.find((owner) => owner.ownerId === intent.next!.ownerId);
        if (
          !next ||
          next.ownerGeneration !== intent.next.ownerGeneration ||
          next.recordHash !== intent.next.recordHash
        ) {
          throw new Error('next owner mismatch');
        }
      }
    } catch {
      throw new ConnectorTransactionReadError(this.filePath, 'broker owner intent mismatch');
    }
  }

  private matchesStoreEvidence(
    path: string | undefined,
    kind: 'broker' | 'bindings',
    expectedVersion: number,
    expectedHash: string
  ): boolean {
    try {
      let actualVersion = 0;
      if (path && existsSync(path)) {
        actualVersion =
          kind === 'bindings'
            ? readConnectorAccountStoreVersion(path)
            : Number(
                (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>).storeVersion
              );
      }
      return (
        Number.isSafeInteger(actualVersion) &&
        actualVersion === expectedVersion &&
        (path ? this.hashPath(path) : 'absent') === expectedHash
      );
    } catch {
      return false;
    }
  }

  private cleanupOrphanArtifacts(context: ConnectorRecoveryContext | undefined): void {
    if (!context || !existsSync(context.transactionArtifactsRoot)) return;
    const userDataDir = resolve(context.userDataDir);
    const pluginsRoot = resolve(context.pluginsRoot);
    const transactionRoot = resolve(context.transactionArtifactsRoot);
    const bindingsTarget = context.bindingsTarget ? resolve(context.bindingsTarget) : undefined;
    if (
      resolve(dirname(this.filePath)) !== userDataDir ||
      resolve(dirname(pluginsRoot)) !== userDataDir ||
      resolve(context.registryTarget) !== join(userDataDir, 'plugins.json') ||
      resolve(context.brokerTarget) !== join(userDataDir, 'connector-broker.json') ||
      (bindingsTarget !== undefined &&
        bindingsTarget !== join(userDataDir, 'connector-accounts.json')) ||
      transactionRoot !== join(pluginsRoot, CONNECTOR_TRANSACTION_ARTIFACTS_DIRECTORY)
    ) {
      throw new ConnectorTransactionReadError(this.filePath, 'invalid trusted recovery context');
    }
    try {
      const pluginsStat = lstatSync(pluginsRoot);
      const transactionStat = lstatSync(transactionRoot);
      const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
      if (
        pluginsStat.isSymbolicLink() ||
        !pluginsStat.isDirectory() ||
        transactionStat.isSymbolicLink() ||
        !transactionStat.isDirectory() ||
        (uid !== undefined && (pluginsStat.uid !== uid || transactionStat.uid !== uid)) ||
        (process.platform !== 'win32' &&
          ((pluginsStat.mode & 0o022) !== 0 || (transactionStat.mode & 0o022) !== 0)) ||
        dirname(realpathSync(transactionRoot)) !== realpathSync(pluginsRoot)
      ) {
        throw new Error('unsafe root');
      }
      const allowedTopLevel = new Set([
        'package',
        'previous',
        'plugins.previous.json',
        'broker.previous.json',
        'accounts.previous.json',
      ]);
      const entries = readdirSync(transactionRoot);
      if (entries.some((entry) => !allowedTopLevel.has(entry))) {
        throw new Error('unknown artifact');
      }
      let count = 0;
      let bytes = 0;
      const inspect = (path: string): void => {
        const stat = lstatSync(path);
        count += 1;
        bytes += stat.isFile() ? stat.size : 0;
        if (
          count > 100_000 ||
          bytes > 512 * 1024 * 1024 ||
          stat.isSymbolicLink() ||
          (!stat.isDirectory() && !stat.isFile()) ||
          (uid !== undefined && stat.uid !== uid) ||
          (process.platform !== 'win32' && (stat.mode & 0o022) !== 0)
        ) {
          throw new Error('unsafe artifact');
        }
        if (stat.isDirectory()) {
          for (const child of readdirSync(path)) inspect(join(path, child));
        }
      };
      for (const entry of entries) inspect(join(transactionRoot, entry));
      for (const backup of [
        'plugins.previous.json',
        'broker.previous.json',
        'accounts.previous.json',
      ]) {
        const path = join(transactionRoot, backup);
        if (existsSync(path) && !lstatSync(path).isFile()) throw new Error('unsafe backup');
      }
      rmSync(transactionRoot, { recursive: true, force: false });
      fsyncDirectorySync(pluginsRoot);
    } catch (error) {
      if (error instanceof ConnectorTransactionReadError) throw error;
      throw new ConnectorTransactionReadError(this.filePath, 'unsafe orphan artifacts');
    }
  }

  private assertTuple(
    paths: ConnectorTransactionPaths,
    hashes: TupleHashes,
    backups: boolean,
    skipBindings = false
  ): void {
    const candidates = backups
      ? [paths.packageBackup, paths.registryBackup, paths.brokerBackup, paths.bindingsBackup]
      : [paths.packageTarget, paths.registryTarget, paths.brokerTarget, paths.bindingsTarget];
    const expected = [hashes.package, hashes.registry, hashes.broker, hashes.bindings];
    for (let index = 0; index < candidates.length; index += 1) {
      if (skipBindings && index === 3) continue;
      const candidate = candidates[index];
      if (!candidate) {
        if (expected[index] !== 'absent') throw new Error('Transaction evidence is missing.');
        continue;
      }
      if (this.hashPath(candidate) !== expected[index]) {
        throw new Error('Connector transaction tuple hash mismatch.');
      }
    }
  }

  private assertStoreVersions(
    paths: ConnectorTransactionPaths,
    expected: { registry: number; broker: number; bindings: number },
    backups: boolean,
    skipBindings = false
  ): void {
    const candidates = backups
      ? [paths.registryBackup, paths.brokerBackup, paths.bindingsBackup]
      : [paths.registryTarget, paths.brokerTarget, paths.bindingsTarget];
    const keys = ['registry', 'broker', 'bindings'] as const;
    for (let index = 0; index < candidates.length; index += 1) {
      if (skipBindings && index === 2) continue;
      const path = candidates[index];
      const expectedVersion = expected[keys[index]!];
      let actualVersion = 0;
      if (path && existsSync(path)) {
        try {
          const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
          actualVersion =
            keys[index] === 'bindings'
              ? readConnectorAccountStoreVersion(path)
              : Number(keys[index] === 'broker' ? value.storeVersion : value.schemaVersion);
        } catch {
          throw new ConnectorTransactionReadError(this.filePath, 'invalid store version evidence');
        }
      }
      if (!Number.isSafeInteger(actualVersion) || actualVersion !== expectedVersion) {
        throw new ConnectorTransactionReadError(this.filePath, 'store version mismatch');
      }
    }
  }

  private restorePath(target: string, backup: string, expectedHash: string): void {
    if (existsSync(target)) rmSync(target, { recursive: true, force: false });
    if (expectedHash === 'absent') return;
    cpSync(backup, target, { recursive: true, errorOnExist: true, force: false });
    fsyncTree(target);
    fsyncDirectorySync(dirname(target));
  }

  private cleanupBackups(paths: ConnectorTransactionPaths): void {
    for (const path of [
      paths.packageBackup,
      paths.registryBackup,
      paths.brokerBackup,
      paths.bindingsBackup,
    ]) {
      if (path && existsSync(path)) {
        const parent = dirname(path);
        rmSync(path, { recursive: true, force: false });
        fsyncDirectorySync(parent);
      }
    }
  }

  private cleanupArtifactsRoot(paths: ConnectorTransactionPaths): void {
    const root = dirname(paths.registryBackup);
    if (!existsSync(root) || readdirSync(root).length > 0) return;
    rmdirSync(root);
    fsyncDirectorySync(dirname(root));
  }
}
