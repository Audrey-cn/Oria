import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  lstatSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import type { ConnectorOwner, InternalConnectorOwnerId, UnsupportedHookDeclaration } from './types';

const SCHEMA_VERSION = 1;
const OWNER_PATTERN = /^owner_[a-f0-9]{64}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ALLOWED_SCOPES = ['connector.status.read', 'ui.notice.write'] as const;

export interface HookConsentRecord {
  ownerId: InternalConnectorOwnerId;
  hookId: string;
  installedVersion: string;
  packageDigest: string;
  declarationDigest: string;
  hookDigest: string;
  requestedScopes: readonly ['connector.status.read', 'ui.notice.write'];
  grantedScopes: readonly ['connector.status.read', 'ui.notice.write'];
  uiContext: 'main-window';
  grantedAt: string;
}

export interface HookConsentSnapshot {
  schemaVersion: 1;
  records: readonly HookConsentRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const set = new Set(allowed);
  if (Object.keys(value).some((key) => !set.has(key))) throw new Error('unknown field');
}

function validateScopes(value: unknown): readonly ['connector.status.read', 'ui.notice.write'] {
  if (
    !Array.isArray(value) ||
    value.length !== ALLOWED_SCOPES.length ||
    value.some((scope, index) => scope !== ALLOWED_SCOPES[index])
  ) {
    throw new Error('invalid scopes');
  }
  return ALLOWED_SCOPES;
}

function validateRecord(value: unknown): HookConsentRecord {
  if (!isRecord(value)) throw new Error('invalid consent');
  exactKeys(value, [
    'ownerId',
    'hookId',
    'installedVersion',
    'packageDigest',
    'declarationDigest',
    'hookDigest',
    'requestedScopes',
    'grantedScopes',
    'uiContext',
    'grantedAt',
  ]);
  if (
    typeof value.ownerId !== 'string' ||
    !OWNER_PATTERN.test(value.ownerId) ||
    typeof value.hookId !== 'string' ||
    !SAFE_ID.test(value.hookId) ||
    typeof value.installedVersion !== 'string' ||
    value.installedVersion.length === 0 ||
    value.installedVersion.length > 128 ||
    typeof value.packageDigest !== 'string' ||
    !HASH_PATTERN.test(value.packageDigest) ||
    typeof value.declarationDigest !== 'string' ||
    !HASH_PATTERN.test(value.declarationDigest) ||
    typeof value.hookDigest !== 'string' ||
    !HASH_PATTERN.test(value.hookDigest) ||
    value.uiContext !== 'main-window' ||
    typeof value.grantedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.grantedAt))
  ) {
    throw new Error('invalid consent');
  }
  return Object.freeze({
    ownerId: value.ownerId as InternalConnectorOwnerId,
    hookId: value.hookId,
    installedVersion: value.installedVersion,
    packageDigest: value.packageDigest,
    declarationDigest: value.declarationDigest,
    hookDigest: value.hookDigest,
    requestedScopes: validateScopes(value.requestedScopes),
    grantedScopes: validateScopes(value.grantedScopes),
    uiContext: 'main-window',
    grantedAt: value.grantedAt,
  });
}

function validateSnapshot(value: unknown): HookConsentSnapshot {
  if (!isRecord(value)) throw new Error('invalid consent store');
  exactKeys(value, ['schemaVersion', 'records']);
  if (value.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.records)) {
    throw new Error('unsupported consent store');
  }
  const records = value.records.map(validateRecord).sort((left, right) => {
    const owner = left.ownerId.localeCompare(right.ownerId);
    return owner || left.hookId.localeCompare(right.hookId);
  });
  if (
    new Set(records.map((record) => `${record.ownerId}\0${record.hookId}`)).size !== records.length
  ) {
    throw new Error('duplicate consent');
  }
  return Object.freeze({ schemaVersion: 1, records: Object.freeze(records) });
}

export function hashHookDeclaration(declaration: UnsupportedHookDeclaration): string {
  return createHash('sha256')
    .update('newcc-plugin-hook-v1\0', 'utf8')
    .update(
      JSON.stringify({
        kind: declaration.kind,
        key: declaration.key,
        event: declaration.event,
        scopes: [...declaration.scopes],
        action: declaration.action,
        support: declaration.support,
      }),
      'utf8'
    )
    .digest('hex');
}

function recordFor(
  owner: ConnectorOwner,
  declaration: UnsupportedHookDeclaration
): HookConsentRecord {
  return {
    ownerId: owner.ownerId,
    hookId: declaration.key,
    installedVersion: owner.inventory.provenance.installedVersion,
    packageDigest: owner.packageDigest,
    declarationDigest: owner.declarationDigest,
    hookDigest: hashHookDeclaration(declaration),
    requestedScopes: ALLOWED_SCOPES,
    grantedScopes: ALLOWED_SCOPES,
    uiContext: 'main-window',
    grantedAt: new Date().toISOString(),
  };
}

function exactConsent(
  record: HookConsentRecord,
  owner: ConnectorOwner,
  declaration: UnsupportedHookDeclaration
): boolean {
  return (
    record.ownerId === owner.ownerId &&
    record.hookId === declaration.key &&
    record.installedVersion === owner.inventory.provenance.installedVersion &&
    record.packageDigest === owner.packageDigest &&
    record.declarationDigest === owner.declarationDigest &&
    record.hookDigest === hashHookDeclaration(declaration) &&
    record.requestedScopes.every((scope, index) => scope === declaration.scopes[index]) &&
    record.grantedScopes.every((scope, index) => scope === ALLOWED_SCOPES[index])
  );
}

/** Digest-bound, main-only consent store. It grants no execution capability by itself. */
export class HookConsentStore {
  private state: HookConsentSnapshot = Object.freeze({
    schemaVersion: 1,
    records: Object.freeze([]),
  });

  constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (existsSync(path)) {
      const stat = lstatSync(path);
      const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
      if (
        stat.isSymbolicLink() ||
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (uid !== undefined && stat.uid !== uid) ||
        (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600)
      ) {
        throw new Error('Connector Hook consent store is unsafe.');
      }
      try {
        this.state = validateSnapshot(JSON.parse(readFileSync(path, 'utf8')));
      } catch {
        throw new Error('Connector Hook consent store is unreadable.');
      }
    }
  }

  snapshot(): HookConsentSnapshot {
    return validateSnapshot(this.state);
  }

  grant(
    owner: ConnectorOwner,
    declaration: UnsupportedHookDeclaration,
    uiContext: 'main-window'
  ): HookConsentRecord {
    if (uiContext !== 'main-window') throw new Error('Main window gesture required.');
    const nextRecord = recordFor(owner, declaration);
    this.commit({
      schemaVersion: 1,
      records: [
        ...this.state.records.filter(
          (record) => record.ownerId !== owner.ownerId || record.hookId !== declaration.key
        ),
        nextRecord,
      ],
    });
    return nextRecord;
  }

  hasExact(owner: ConnectorOwner, declaration: UnsupportedHookDeclaration): boolean {
    const record = this.state.records.find(
      (candidate) => candidate.ownerId === owner.ownerId && candidate.hookId === declaration.key
    );
    return Boolean(record && exactConsent(record, owner, declaration));
  }

  revoke(ownerId: InternalConnectorOwnerId, hookId: string): boolean {
    const records = this.state.records.filter(
      (record) => record.ownerId !== ownerId || record.hookId !== hookId
    );
    if (records.length === this.state.records.length) return false;
    this.commit({ schemaVersion: 1, records });
    return true;
  }

  revokeOwner(ownerId: InternalConnectorOwnerId): number {
    const records = this.state.records.filter((record) => record.ownerId !== ownerId);
    const removed = this.state.records.length - records.length;
    if (removed > 0) this.commit({ schemaVersion: 1, records });
    return removed;
  }

  flush(): void {
    if (existsSync(this.path)) fsyncDirectorySync(dirname(this.path));
  }

  private commit(candidate: HookConsentSnapshot): void {
    const next = validateSnapshot(candidate);
    const directory = dirname(this.path);
    const temporary = join(directory, `.${randomUUID()}.hook-consent.tmp`);
    try {
      writeFileSync(temporary, `${JSON.stringify(next)}\n`, { mode: 0o600, flag: 'wx' });
      chmodSync(temporary, 0o600);
      fsyncFileSync(temporary);
      renameSync(temporary, this.path);
      fsyncDirectorySync(directory);
      this.state = next;
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }
}
