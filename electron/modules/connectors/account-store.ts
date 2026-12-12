import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fsyncDirectorySync } from '../../shared/durable-fs';
import type { InternalConnectorOwnerId } from './types';
import type { ConnectorProviderAdapter, TrustedProviderDefinition } from './provider-adapter';

const CURRENT_SCHEMA_VERSION = 2;
const MAX_STORE_BYTES = 4 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OWNER_PATTERN = /^owner_[a-f0-9]{64}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[a-z0-9][a-z0-9.-]{0,127}$/;
const SCOPE_ID = /^[a-z0-9][a-z0-9._:-]{0,127}$/;

export interface ConnectorAccountOwner {
  ownerId: InternalConnectorOwnerId;
  packageDigest: string;
  declarationDigest: string;
}

/** Main-only record. Neither this record nor its identifiers may cross connector IPC. */
export interface ConnectorAccountRecord {
  accountId: string;
  providerKey: string;
  resource: string;
  issuer: string;
  grantedScopes: readonly string[];
  credentialRef: string;
  state: 'authorized' | 'expired';
}

export interface ConnectorAccountBinding {
  ownerId: InternalConnectorOwnerId;
  packageDigest: string;
  declarationDigest: string;
  appKey: string;
  providerKey: string;
  accountId: string;
}

export interface ConnectorAccountStoreSnapshot {
  schemaVersion: 2;
  storeVersion: number;
  accounts: readonly ConnectorAccountRecord[];
  bindings: readonly ConnectorAccountBinding[];
}

export interface ConnectorAccountStoreOptions {
  /** Fixed composition-owned persistence root; direct test stores may omit it. */
  trustedRoot?: string;
  /** Test-only fault seam immediately before the atomic rename. */
  beforeCommit?: (next: ConnectorAccountStoreSnapshot) => void;
}

export class ConnectorAccountStoreReadError extends Error {
  constructor() {
    super('Connector account store is unreadable.');
    this.name = 'ConnectorAccountStoreReadError';
  }
}

export class ConnectorAccountReferencedError extends Error {
  constructor() {
    super('Connector account is still referenced.');
    this.name = 'ConnectorAccountReferencedError';
  }
}

export class ConnectorAccountStoreConflictError extends Error {
  constructor() {
    super('Connector account store changed during a protected operation.');
    this.name = 'ConnectorAccountStoreConflictError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const allowed = new Set(keys);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('unknown field');
}

function stableMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function assertSafeDirectory(path: string): BigIntStats {
  const stat = lstatSync(path, { bigint: true });
  const uid = typeof process.getuid === 'function' ? BigInt(process.getuid()) : undefined;
  if (
    stat.isSymbolicLink() ||
    !stat.isDirectory() ||
    (uid !== undefined && stat.uid !== uid) ||
    (process.platform !== 'win32' && (stat.mode & 0o022n) !== 0n)
  ) {
    throw new Error('unsafe directory');
  }
  return stat;
}

function assertSafeFile(stat: BigIntStats): void {
  const uid = typeof process.getuid === 'function' ? BigInt(process.getuid()) : undefined;
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.size > BigInt(MAX_STORE_BYTES) ||
    (uid !== undefined && stat.uid !== uid) ||
    (process.platform !== 'win32' && (stat.mode & 0o777n) !== 0o600n)
  ) {
    throw new Error('unsafe file');
  }
}

function readSafeJson(path: string): unknown {
  const directory = dirname(path);
  const directoryBefore = assertSafeDirectory(directory);
  const canonicalDirectory = realpathSync(directory);
  const before = lstatSync(path, { bigint: true });
  assertSafeFile(before);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(descriptor, { bigint: true });
    assertSafeFile(opened);
    if (!stableMetadata(before, opened)) throw new Error('file changed');
    const bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (count === 0) throw new Error('file changed');
      offset += count;
    }
    const afterHandle = fstatSync(descriptor, { bigint: true });
    const afterPath = lstatSync(path, { bigint: true });
    const directoryAfter = lstatSync(directory, { bigint: true });
    if (
      !stableMetadata(opened, afterHandle) ||
      !stableMetadata(opened, afterPath) ||
      directoryBefore.dev !== directoryAfter.dev ||
      directoryBefore.ino !== directoryAfter.ino ||
      realpathSync(directory) !== canonicalDirectory
    ) {
      throw new Error('file changed');
    }
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function canonicalHttpsUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid URL');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !url.hostname ||
    url.toString() !== value
  ) {
    throw new Error('invalid URL');
  }
  return value;
}

function validateScopes(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((scope) => typeof scope !== 'string' || !SCOPE_ID.test(scope))
  ) {
    throw new Error('invalid scopes');
  }
  const sorted = [...new Set(value as string[])].sort();
  if (sorted.length !== value.length || sorted.some((scope, index) => scope !== value[index])) {
    throw new Error('noncanonical scopes');
  }
  return sorted;
}

function validateAccount(value: unknown): ConnectorAccountRecord {
  if (!isRecord(value)) throw new Error('invalid account');
  exactKeys(value, [
    'accountId',
    'providerKey',
    'resource',
    'issuer',
    'grantedScopes',
    'credentialRef',
    'state',
  ]);
  if (typeof value.accountId !== 'string' || !UUID_PATTERN.test(value.accountId)) {
    throw new Error('invalid account id');
  }
  if (typeof value.credentialRef !== 'string' || !UUID_PATTERN.test(value.credentialRef)) {
    throw new Error('invalid credential ref');
  }
  if (typeof value.providerKey !== 'string' || !SAFE_ID.test(value.providerKey)) {
    throw new Error('invalid provider');
  }
  if (!['authorized', 'expired'].includes(String(value.state))) throw new Error('invalid state');
  return {
    accountId: value.accountId,
    providerKey: value.providerKey,
    resource: canonicalHttpsUrl(value.resource),
    issuer: canonicalHttpsUrl(value.issuer),
    grantedScopes: validateScopes(value.grantedScopes),
    credentialRef: value.credentialRef,
    state: value.state as ConnectorAccountRecord['state'],
  };
}

function validateOwnerFields(value: Record<string, unknown>): void {
  if (typeof value.ownerId !== 'string' || !OWNER_PATTERN.test(value.ownerId)) {
    throw new Error('invalid owner');
  }
  if (
    typeof value.packageDigest !== 'string' ||
    !HASH_PATTERN.test(value.packageDigest) ||
    typeof value.declarationDigest !== 'string' ||
    !HASH_PATTERN.test(value.declarationDigest)
  ) {
    throw new Error('invalid owner digest');
  }
}

function validateBinding(value: unknown): ConnectorAccountBinding {
  if (!isRecord(value)) throw new Error('invalid binding');
  exactKeys(value, [
    'ownerId',
    'packageDigest',
    'declarationDigest',
    'appKey',
    'providerKey',
    'accountId',
  ]);
  validateOwnerFields(value);
  if (
    typeof value.appKey !== 'string' ||
    !SAFE_ID.test(value.appKey) ||
    typeof value.providerKey !== 'string' ||
    !SAFE_ID.test(value.providerKey) ||
    typeof value.accountId !== 'string' ||
    !UUID_PATTERN.test(value.accountId)
  ) {
    throw new Error('invalid binding');
  }
  return value as unknown as ConnectorAccountBinding;
}

function validateCurrent(value: unknown): ConnectorAccountStoreSnapshot {
  if (!isRecord(value)) throw new Error('invalid store');
  exactKeys(value, ['schemaVersion', 'storeVersion', 'accounts', 'bindings']);
  if (value.schemaVersion !== CURRENT_SCHEMA_VERSION) throw new Error('future store');
  if (!Number.isSafeInteger(value.storeVersion) || Number(value.storeVersion) < 0) {
    throw new Error('invalid version');
  }
  if (!Array.isArray(value.accounts) || !Array.isArray(value.bindings)) {
    throw new Error('invalid arrays');
  }
  const accounts = value.accounts
    .map(validateAccount)
    .sort((a, b) => a.accountId.localeCompare(b.accountId));
  const bindings = value.bindings.map(validateBinding).sort(compareBindings);
  if (new Set(accounts.map((account) => account.accountId)).size !== accounts.length) {
    throw new Error('duplicate account');
  }
  const accountMap = new Map(accounts.map((account) => [account.accountId, account]));
  const bindingKeys = bindings.map((binding) => `${binding.ownerId}\0${binding.appKey}`);
  if (new Set(bindingKeys).size !== bindingKeys.length) throw new Error('duplicate binding');
  for (const binding of bindings) {
    const account = accountMap.get(binding.accountId);
    if (!account || account.providerKey !== binding.providerKey) throw new Error('orphan binding');
  }
  return {
    schemaVersion: 2,
    storeVersion: Number(value.storeVersion),
    accounts,
    bindings,
  };
}

/** Read only the validated mutable store version without exposing record contents. */
export function readConnectorAccountStoreVersion(path: string): number {
  if (!existsSync(path)) return 0;
  try {
    return validateCurrent(readSafeJson(path)).storeVersion;
  } catch {
    throw new ConnectorAccountStoreReadError();
  }
}

function migrateLegacy(value: unknown): ConnectorAccountStoreSnapshot | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined;
  exactKeys(value, ['schemaVersion', 'storeVersion', 'accounts', 'bindings']);
  if (!Number.isSafeInteger(value.storeVersion) || !Array.isArray(value.accounts)) {
    throw new Error('invalid legacy store');
  }
  const migrated = {
    schemaVersion: 2,
    storeVersion: Number(value.storeVersion) + 1,
    accounts: value.accounts
      .map((account) => {
        if (!isRecord(account)) throw new Error('invalid legacy account');
        exactKeys(account, [
          'accountId',
          'providerKey',
          'resource',
          'issuer',
          'grantedScopes',
          'credentialRef',
          'authorized',
        ]);
        return {
          ...account,
          state: account.authorized === true ? 'authorized' : 'expired',
          authorized: undefined,
        };
      })
      .map(({ authorized: _authorized, ...account }) => account),
    bindings: value.bindings,
  };
  return validateCurrent(migrated);
}

function compareBindings(left: ConnectorAccountBinding, right: ConnectorAccountBinding): number {
  return left.ownerId.localeCompare(right.ownerId) || left.appKey.localeCompare(right.appKey);
}

export class ConnectorAccountStore {
  private state: ConnectorAccountStoreSnapshot | undefined;
  private readonly canonicalRoot: string;

  constructor(
    readonly filePath: string,
    private readonly options: ConnectorAccountStoreOptions = {}
  ) {
    const parent = dirname(filePath);
    const trustedRoot = options.trustedRoot ?? parent;
    let canonicalParent: string;
    let canonicalTrustedRoot: string;
    try {
      canonicalParent = realpathSync(parent);
      canonicalTrustedRoot = realpathSync(trustedRoot);
    } catch {
      throw new TypeError('Connector account store path is invalid.');
    }
    if (
      basename(filePath) !== 'connector-accounts.json' ||
      resolve(filePath) !== resolve(parent, 'connector-accounts.json') ||
      canonicalParent !== canonicalTrustedRoot
    ) {
      throw new TypeError('Connector account store path is invalid.');
    }
    this.canonicalRoot = canonicalTrustedRoot;
  }

  snapshot(): ConnectorAccountStoreSnapshot {
    this.state ??= this.read();
    return structuredClone(this.state);
  }

  reload(): ConnectorAccountStoreSnapshot {
    this.state = this.read();
    return this.snapshot();
  }

  restore(snapshot: ConnectorAccountStoreSnapshot, expectedCurrentStoreVersion: number): void {
    const validated = validateCurrent(snapshot);
    if (this.durableStoreVersion() !== expectedCurrentStoreVersion) {
      throw new ConnectorAccountStoreConflictError();
    }
    this.persist(
      { ...validated, storeVersion: expectedCurrentStoreVersion + 1 },
      expectedCurrentStoreVersion
    );
  }

  durableStoreVersion(): number {
    return readConnectorAccountStoreVersion(this.filePath);
  }

  createAccount(input: {
    provider: TrustedProviderDefinition;
    credentialRef: string;
    grantedScopes: readonly string[];
    state: 'authorized' | 'expired';
    resource?: string;
    issuer?: string;
  }): ConnectorAccountRecord {
    const current = this.snapshot();
    const account = validateAccount({
      accountId: randomUUID(),
      providerKey: input.provider.providerKey,
      resource: input.resource ?? input.provider.resource,
      issuer: input.issuer ?? input.provider.issuer,
      grantedScopes: [...new Set(input.grantedScopes)].sort(),
      credentialRef: input.credentialRef,
      state: input.state,
    });
    this.persist({
      ...current,
      storeVersion: current.storeVersion + 1,
      accounts: [...current.accounts, account],
    });
    return structuredClone(account);
  }

  getAccount(accountId: string): ConnectorAccountRecord | undefined {
    const account = this.snapshot().accounts.find((candidate) => candidate.accountId === accountId);
    return account ? structuredClone(account) : undefined;
  }

  bindSelectedAccount(input: {
    owner: ConnectorAccountOwner;
    appKey: string;
    accountId: string;
    provider: ConnectorProviderAdapter;
  }): ConnectorAccountBinding {
    const current = this.snapshot();
    const account = current.accounts.find((candidate) => candidate.accountId === input.accountId);
    const definition = input.provider.definition;
    const grantedScopes = new Set(account?.grantedScopes ?? []);
    if (
      !account ||
      account.providerKey !== definition.providerKey ||
      account.resource !== definition.resource ||
      account.issuer !== definition.issuer ||
      definition.requiredScopes.some((scope) => !grantedScopes.has(scope))
    ) {
      throw new Error('Connector account binding is not valid.');
    }
    const binding = validateBinding({
      ownerId: input.owner.ownerId,
      packageDigest: input.owner.packageDigest,
      declarationDigest: input.owner.declarationDigest,
      appKey: input.appKey,
      providerKey: input.provider.definition.providerKey,
      accountId: input.accountId,
    });
    const bindings = [
      ...current.bindings.filter(
        (candidate) =>
          !(candidate.ownerId === input.owner.ownerId && candidate.appKey === input.appKey)
      ),
      binding,
    ].sort(compareBindings);
    this.persist({ ...current, storeVersion: current.storeVersion + 1, bindings });
    return structuredClone(binding);
  }

  lookupBinding(owner: ConnectorAccountOwner, appKey: string): ConnectorAccountBinding | undefined {
    const binding = this.snapshot().bindings.find(
      (candidate) =>
        candidate.ownerId === owner.ownerId &&
        candidate.packageDigest === owner.packageDigest &&
        candidate.declarationDigest === owner.declarationDigest &&
        candidate.appKey === appKey
    );
    return binding ? structuredClone(binding) : undefined;
  }

  removeOwnerBindings(ownerId: InternalConnectorOwnerId): number {
    const current = this.snapshot();
    const bindings = current.bindings.filter((binding) => binding.ownerId !== ownerId);
    const removed = current.bindings.length - bindings.length;
    if (removed > 0) {
      this.persist({ ...current, storeVersion: current.storeVersion + 1, bindings });
    }
    return removed;
  }

  forget(accountId: string): { localDeleted: true; remoteRevoked: false } {
    const current = this.snapshot();
    if (current.bindings.some((binding) => binding.accountId === accountId)) {
      throw new ConnectorAccountReferencedError();
    }
    if (!current.accounts.some((account) => account.accountId === accountId)) {
      throw new Error('Connector account was not found.');
    }
    this.persist({
      ...current,
      storeVersion: current.storeVersion + 1,
      accounts: current.accounts.filter((account) => account.accountId !== accountId),
    });
    return { localDeleted: true, remoteRevoked: false };
  }

  flush(): void {
    if (this.state && existsSync(this.filePath)) fsyncDirectorySync(dirname(this.filePath));
  }

  fileMode(): number {
    return statSync(this.filePath).mode;
  }

  private read(): ConnectorAccountStoreSnapshot {
    if (!existsSync(this.filePath)) {
      return { schemaVersion: 2, storeVersion: 0, accounts: [], bindings: [] };
    }
    try {
      if (realpathSync(dirname(this.filePath)) !== this.canonicalRoot)
        throw new Error('unsafe root');
      const raw = readSafeJson(this.filePath);
      const migrated = migrateLegacy(raw);
      if (migrated) {
        this.persist(migrated);
        return structuredClone(migrated);
      }
      return validateCurrent(raw);
    } catch (error) {
      if (error instanceof ConnectorAccountStoreReadError) throw error;
      throw new ConnectorAccountStoreReadError();
    }
  }

  private persist(next: ConnectorAccountStoreSnapshot, expectedCurrentStoreVersion?: number): void {
    const validated = validateCurrent(next);
    const directory = dirname(this.filePath);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (realpathSync(directory) !== this.canonicalRoot) throw new Error('unsafe directory');
    const directoryBefore = assertSafeDirectory(directory);
    const canonicalDirectory = realpathSync(directory);
    if (existsSync(this.filePath)) assertSafeFile(lstatSync(this.filePath, { bigint: true }));
    const temporary = join(directory, `.connector-accounts.${process.pid}.${randomUUID()}.tmp`);
    let descriptor: number | undefined;
    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      this.options.beforeCommit?.(structuredClone(validated));
      const directoryAfter = assertSafeDirectory(directory);
      if (
        directoryBefore.dev !== directoryAfter.dev ||
        directoryBefore.ino !== directoryAfter.ino ||
        realpathSync(directory) !== canonicalDirectory
      ) {
        throw new Error('unsafe directory');
      }
      if (
        expectedCurrentStoreVersion !== undefined &&
        readConnectorAccountStoreVersion(this.filePath) !== expectedCurrentStoreVersion
      ) {
        throw new ConnectorAccountStoreConflictError();
      }
      renameSync(temporary, this.filePath);
      chmodSync(this.filePath, 0o600);
      fsyncDirectorySync(directory);
      this.state = structuredClone(validated);
    } catch (error) {
      if (descriptor !== undefined) closeSync(descriptor);
      if (existsSync(temporary)) unlinkSync(temporary);
      throw error;
    }
  }
}
