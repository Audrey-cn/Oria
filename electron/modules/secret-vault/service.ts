import { readVaultFile, secureVaultStorage, writeVaultFile } from './storage';
import { join } from 'node:path';
import { app } from 'electron';
import { assertVaultReceiptCurrent, vaultMaskedHint } from '../../shared/secret-vault';
import type {
  SecretVaultAuthorize,
  SecretVaultContext,
  SecretVaultEntrySummary,
  SecretVaultLookup,
  SecretVaultLookupResult,
  SecretVaultStore,
  SecretVaultTarget,
} from '../../shared/secret-vault';
import {
  VaultRedactionFeed,
  type VaultRedactionSnapshot,
  type VaultStreamRedactor,
} from './redactor';
import {
  authorizeSchema,
  contextSchema,
  diskSchema,
  lookupSchema,
  storeSchema,
  targetSchema,
  validate,
} from './schema';

export interface SecretVaultCrypto {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

export interface SecretVaultDependencies {
  path?: string;
  crypto?: SecretVaultCrypto;
  platform?: NodeJS.Platform;
}

type VaultRecord = { summary: SecretVaultEntrySummary; encryptedValue: string };

const unavailable = () => new Error('Secure credential storage is unavailable.');

function summaryCopy({ summary }: VaultRecord): SecretVaultEntrySummary {
  return { ...summary, trustedBots: [...summary.trustedBots] };
}

function storageKey({ envVar, scope, projectPath }: SecretVaultEntrySummary): string {
  return JSON.stringify([envVar, scope, projectPath ?? null]);
}

function authorized(summary: SecretVaultEntrySummary, profile?: string | null): boolean {
  return (
    summary.trustedBots.includes(profile ?? 'default') ||
    (summary.scope === 'global' && summary.autoTrustAllBots)
  );
}

function relevantRecords(
  records: Iterable<VaultRecord>,
  projectPath?: string | null
): VaultRecord[] {
  const priority = { session: 0, project: 1, global: 2 };
  return Array.from(records)
    .filter(({ summary }) => summary.scope !== 'project' || summary.projectPath === projectPath)
    .sort((a, b) => priority[a.summary.scope] - priority[b.summary.scope]);
}

export class SecretVaultService {
  private disk?: Map<string, VaultRecord>;
  private readonly session = new Map<string, VaultRecord>();
  private snapshot?: VaultRedactionSnapshot;
  private lastUpdateMs = 0;
  private readonly redactionFeed = new VaultRedactionFeed();

  constructor(private readonly options: SecretVaultDependencies = {}) {}

  private get path(): string {
    return this.options.path ?? join(app.getPath('userData'), 'secret-vault.json');
  }

  private secureStorage(): SecretVaultCrypto {
    return secureVaultStorage(this.options);
  }

  private diskRecords(): Map<string, VaultRecord> {
    if (this.disk) return this.disk;
    const records = new Map<string, VaultRecord>();
    try {
      const contents = readVaultFile(this.path);
      if (contents === undefined) return (this.disk = records);
      const stored = diskSchema.parse(JSON.parse(contents));
      for (const record of stored.entries) {
        const key = storageKey(record.summary);
        if (records.has(key)) throw new Error('Duplicate vault entry.');
        records.set(key, record);
        this.lastUpdateMs = Math.max(this.lastUpdateMs, Date.parse(record.summary.updatedAt));
      }
    } catch {
      throw new Error('Unable to read the credential vault.');
    }
    return (this.disk = records);
  }

  private persist(records: Map<string, VaultRecord>): void {
    writeVaultFile(this.path, JSON.stringify({ version: 1, entries: [...records.values()] }));
    this.disk = records;
  }

  private allRecords(): VaultRecord[] {
    return [...this.session.values(), ...this.diskRecords().values()];
  }

  private select(target: SecretVaultTarget): VaultRecord | undefined {
    return relevantRecords(this.allRecords(), target.projectPath).find(
      ({ summary }) =>
        summary.envVar === target.envVar && (!target.scope || summary.scope === target.scope)
    );
  }

  private nextTimestamp(scope: SecretVaultEntrySummary['scope']): string {
    if (scope !== 'session') this.diskRecords();
    this.lastUpdateMs = Math.max(Date.now(), this.lastUpdateMs + 1);
    return new Date(this.lastUpdateMs).toISOString();
  }

  private replace(record: VaultRecord): SecretVaultEntrySummary {
    const key = storageKey(record.summary);
    if (record.summary.scope === 'session') this.session.set(key, record);
    else this.persist(new Map(this.diskRecords()).set(key, record));
    this.snapshot = undefined;
    return summaryCopy(record);
  }

  private decrypt(encryptedValue: string): string {
    try {
      return this.secureStorage().decryptString(Buffer.from(encryptedValue, 'base64'));
    } catch {
      throw unavailable();
    }
  }

  private encrypt(value: string): string {
    try {
      const encrypted = this.secureStorage().encryptString(value).toString('base64');
      if (!encrypted) throw unavailable();
      return encrypted;
    } catch {
      throw unavailable();
    }
  }

  lookupSecret(input: SecretVaultLookup): SecretVaultLookupResult {
    const target = validate(lookupSchema, input);
    const record = this.select(target);
    if (record) this.secureStorage();
    return record
      ? {
          found: true,
          summary: summaryCopy(record),
          alreadyAuthorized: authorized(record.summary, target.profile),
        }
      : { found: false, summary: null, alreadyAuthorized: false };
  }

  storeSecret(input: SecretVaultStore): SecretVaultEntrySummary {
    const {
      envVar,
      scope,
      value,
      profile,
      projectPath,
      autoTrustAllBots = false,
    } = validate(storeSchema, input);
    if (scope === 'project' && !projectPath)
      throw new Error('Project scope requires a project path.');
    if (autoTrustAllBots && scope !== 'global')
      throw new Error('Automatic bot trust requires global scope.');
    const summary = {
      envVar,
      scope,
      projectPath: scope === 'project' ? projectPath : null,
      maskedHint: vaultMaskedHint(value),
      trustedBots: autoTrustAllBots ? [profile ?? 'default', '*'] : [profile ?? 'default'],
      autoTrustAllBots,
      updatedAt: this.nextTimestamp(scope),
    };
    const encryptedValue = this.encrypt(value);
    const receipt = this.replace({ summary, encryptedValue });
    this.redactionFeed.added({ envVar, encryptedValue });
    return receipt;
  }

  authorizeBot(input: SecretVaultAuthorize): SecretVaultEntrySummary {
    const target = validate(authorizeSchema, input);
    const record = this.select(target);
    if (!record) throw new Error('Vault secret not found.');
    assertVaultReceiptCurrent(record.summary, target);
    this.secureStorage();
    if (target.autoTrustAllBots && record.summary.scope !== 'global')
      throw new Error('Automatic bot trust requires global scope.');
    const trustedBots = new Set(record.summary.trustedBots);
    trustedBots.add(target.profile ?? 'default');
    if (target.autoTrustAllBots === true) trustedBots.add('*');
    if (target.autoTrustAllBots === false) trustedBots.delete('*');
    if (
      trustedBots.size === record.summary.trustedBots.length &&
      record.summary.trustedBots.every((bot) => trustedBots.has(bot))
    )
      return summaryCopy(record);
    const grant = {
      trustedBots: [...trustedBots],
      autoTrustAllBots: trustedBots.has('*'),
      updatedAt: this.nextTimestamp(record.summary.scope),
    };
    return this.replace({ ...record, summary: { ...record.summary, ...grant } });
  }

  revokeSecret(input: SecretVaultTarget): void {
    const target = validate(targetSchema, input);
    const candidates =
      target.scope || target.projectPath !== undefined
        ? relevantRecords(this.allRecords(), target.projectPath)
        : this.allRecords();
    const matches = candidates.filter(
      ({ summary }) =>
        summary.envVar === target.envVar && (!target.scope || summary.scope === target.scope)
    );
    for (const record of matches) assertVaultReceiptCurrent(record.summary, target);
    const next = new Map(this.diskRecords());
    for (const record of matches) next.delete(storageKey(record.summary));
    if (next.size !== this.diskRecords().size) this.persist(next);
    for (const record of matches) this.session.delete(storageKey(record.summary));
    this.snapshot = undefined;
  }

  listSecrets(): SecretVaultEntrySummary[] {
    return this.allRecords().map(summaryCopy);
  }

  resolveAuthorizedSecretsForExecution(input: SecretVaultContext): Record<string, string> {
    const { profile, projectPath } = validate(contextSchema, input);
    const entries = new Map<string, VaultRecord>();
    for (const record of relevantRecords(this.allRecords(), projectPath)) {
      if (!entries.has(record.summary.envVar)) entries.set(record.summary.envVar, record);
    }
    const secrets: Record<string, string> = {};
    for (const [envVar, record] of entries) {
      if (authorized(record.summary, profile))
        secrets[envVar] = this.decrypt(record.encryptedValue);
    }
    return secrets;
  }

  private readonly profileRedactions = new Map<string, string>();

  registerProfileRedaction(envVar: string, encryptedValue: string): void {
    if (this.profileRedactions.has(encryptedValue)) return;
    this.profileRedactions.set(encryptedValue, envVar);
    this.redactionFeed.added({ envVar, encryptedValue, redactShort: true });
  }

  private redactionSnapshot(): VaultRedactionSnapshot {
    return (this.snapshot ??= this.redactionFeed.snapshot(
      [
        ...Array.from(this.profileRedactions, ([encryptedValue, envVar]) => ({
          redactShort: true,
          envVar,
          encryptedValue,
        })),
        ...this.allRecords().map(({ summary, encryptedValue }) => ({
          envVar: summary.envVar,
          encryptedValue,
        })),
      ],
      { decrypt: (ciphertext) => this.decrypt(ciphertext), encrypt: (text) => this.encrypt(text) }
    ));
  }

  captureExecutionRedactors(): () => VaultStreamRedactor {
    const snapshot = this.redactionSnapshot();
    return () => snapshot.stream();
  }

  createStreamRedactor(): VaultStreamRedactor {
    return this.redactionSnapshot().stream();
  }

  withOutputRedactor<T>(scan: (mask: (text: string) => string) => T): T {
    return this.redactionSnapshot().withOutputRedactor(scan);
  }

  redactVaultSecrets(text: string): string {
    return this.redactionSnapshot().redact(text);
  }

  clearSessionSecrets(): void {
    this.session.clear();
    this.snapshot = undefined;
  }
}

export function createSecretVaultService(deps: SecretVaultDependencies = {}): SecretVaultService {
  return new SecretVaultService(deps);
}
