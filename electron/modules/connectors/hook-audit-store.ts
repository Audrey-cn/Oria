import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  lstatSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import {
  serializeConnectorHookAuditPage,
  type ConnectorHookAuditDecision,
  type ConnectorHookAuditPage,
  type ConnectorHookAuditRecord,
  type ConnectorHookAuditResult,
  type ConnectorHookAuditStage,
} from '../../shared/connector-hook';

const RECORD_VERSION = 1;
const MAX_RECORDS = 10_000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const MAX_LOG_BYTES = 16 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const STAGE_SET = new Set(['decision', 'dispatch', 'result']);
const DECISION_SET = new Set(['allowed', 'denied']);
const RESULT_SET = new Set(['pending', 'denied', 'dispatched', 'failed']);

interface StoredHookAuditRecord extends ConnectorHookAuditRecord {
  version: 1;
  integrityDigest: string;
}

interface StoredSequenceCheckpoint {
  version: 1;
  recordType: 'sequence-checkpoint';
  sequenceHighWater: number;
  integrityDigest: string;
}

export interface HookAuditAppendInput {
  correlationId: string;
  stage: ConnectorHookAuditStage;
  durationMs: number;
  decision: ConnectorHookAuditDecision;
  result: ConnectorHookAuditResult;
}

export class HookAuditStoreReadError extends Error {
  constructor() {
    super('Connector Hook audit store is unreadable.');
    this.name = 'HookAuditStoreReadError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const set = new Set(keys);
  if (Object.keys(value).some((key) => !set.has(key))) throw new Error('unknown audit field');
}

function assertOwnerOnlyFile(path: string): void {
  const stat = lstatSync(path);
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.nlink !== 1 ||
    (uid !== undefined && stat.uid !== uid) ||
    stat.size > MAX_LOG_BYTES ||
    (process.platform !== 'win32' && (stat.mode & 0o777) !== 0o600)
  ) {
    throw new Error('unsafe audit file');
  }
}

function digestPayload(record: Omit<StoredHookAuditRecord, 'integrityDigest'>): string {
  return JSON.stringify(record);
}

function validateStored(value: unknown, key: Buffer): StoredHookAuditRecord {
  if (!isRecord(value)) throw new Error('invalid audit record');
  exactKeys(value, [
    'version',
    'sequence',
    'cursor',
    'correlationId',
    'timestamp',
    'stage',
    'durationMs',
    'decision',
    'result',
    'integrityDigest',
  ]);
  if (
    value.version !== RECORD_VERSION ||
    !Number.isSafeInteger(value.sequence) ||
    Number(value.sequence) <= 0 ||
    typeof value.cursor !== 'string' ||
    !UUID_PATTERN.test(value.cursor) ||
    typeof value.correlationId !== 'string' ||
    !UUID_PATTERN.test(value.correlationId) ||
    typeof value.timestamp !== 'string' ||
    !Number.isFinite(Date.parse(value.timestamp)) ||
    typeof value.stage !== 'string' ||
    !STAGE_SET.has(value.stage) ||
    !Number.isSafeInteger(value.durationMs) ||
    Number(value.durationMs) < 0 ||
    Number(value.durationMs) > 60_000 ||
    typeof value.decision !== 'string' ||
    !DECISION_SET.has(value.decision) ||
    typeof value.result !== 'string' ||
    !RESULT_SET.has(value.result) ||
    typeof value.integrityDigest !== 'string' ||
    !DIGEST_PATTERN.test(value.integrityDigest)
  ) {
    throw new Error('invalid audit record');
  }
  const withoutDigest: Omit<StoredHookAuditRecord, 'integrityDigest'> = {
    version: 1,
    sequence: Number(value.sequence),
    cursor: value.cursor,
    correlationId: value.correlationId,
    timestamp: value.timestamp,
    stage: value.stage as ConnectorHookAuditStage,
    durationMs: Number(value.durationMs),
    decision: value.decision as ConnectorHookAuditDecision,
    result: value.result as ConnectorHookAuditResult,
  };
  const expected = createHmac('sha256', key).update(digestPayload(withoutDigest)).digest();
  const actual = Buffer.from(value.integrityDigest, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error('audit integrity mismatch');
  }
  return Object.freeze({ ...withoutDigest, integrityDigest: value.integrityDigest });
}

function sequenceCheckpoint(sequenceHighWater: number, key: Buffer): StoredSequenceCheckpoint {
  const payload = {
    version: 1 as const,
    recordType: 'sequence-checkpoint' as const,
    sequenceHighWater,
  };
  return {
    ...payload,
    integrityDigest: createHmac('sha256', key).update(JSON.stringify(payload)).digest('hex'),
  };
}

function validateSequenceCheckpoint(value: unknown, key: Buffer): StoredSequenceCheckpoint {
  if (!isRecord(value)) throw new Error('invalid sequence checkpoint');
  exactKeys(value, ['version', 'recordType', 'sequenceHighWater', 'integrityDigest']);
  if (
    value.version !== 1 ||
    value.recordType !== 'sequence-checkpoint' ||
    !Number.isSafeInteger(value.sequenceHighWater) ||
    Number(value.sequenceHighWater) < 0 ||
    typeof value.integrityDigest !== 'string' ||
    !DIGEST_PATTERN.test(value.integrityDigest)
  ) {
    throw new Error('invalid sequence checkpoint');
  }
  const checkpoint = sequenceCheckpoint(Number(value.sequenceHighWater), key);
  const expected = Buffer.from(checkpoint.integrityDigest, 'hex');
  const actual = Buffer.from(value.integrityDigest, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error('sequence checkpoint integrity mismatch');
  }
  return checkpoint;
}

function publicRecord(record: StoredHookAuditRecord): ConnectorHookAuditRecord {
  const { sequence, cursor, correlationId, timestamp, stage, durationMs, decision, result } =
    record;
  return { sequence, cursor, correlationId, timestamp, stage, durationMs, decision, result };
}

export class HookAuditStore {
  private readonly keyPath: string;
  private readonly journalPath: string;
  private readonly key: Buffer;
  private records: StoredHookAuditRecord[] = [];
  private sequenceHighWater = 0;

  constructor(private readonly path: string) {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.keyPath = `${path}.key`;
    this.journalPath = `${path}.compact`;
    this.key = this.loadOrCreateKey();
    try {
      const restored = this.readRecords();
      this.records = restored.records;
      this.sequenceHighWater = restored.sequenceHighWater;
      if (existsSync(this.journalPath)) this.compact(true);
      else this.compact(false);
    } catch {
      throw new HookAuditStoreReadError();
    }
  }

  append(input: HookAuditAppendInput): ConnectorHookAuditRecord {
    if (
      !UUID_PATTERN.test(input.correlationId) ||
      !STAGE_SET.has(input.stage) ||
      !DECISION_SET.has(input.decision) ||
      !RESULT_SET.has(input.result) ||
      !Number.isSafeInteger(input.durationMs) ||
      input.durationMs < 0 ||
      input.durationMs > 60_000
    ) {
      throw new TypeError('Connector Hook audit input is invalid.');
    }
    const withoutDigest: Omit<StoredHookAuditRecord, 'integrityDigest'> = {
      version: 1,
      sequence: this.sequenceHighWater + 1,
      cursor: randomUUID(),
      correlationId: input.correlationId,
      timestamp: new Date().toISOString(),
      stage: input.stage,
      durationMs: input.durationMs,
      decision: input.decision,
      result: input.result,
    };
    const record: StoredHookAuditRecord = Object.freeze({
      ...withoutDigest,
      integrityDigest: createHmac('sha256', this.key)
        .update(digestPayload(withoutDigest))
        .digest('hex'),
    });
    const descriptor = openSync(
      this.path,
      constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
      0o600
    );
    try {
      chmodSync(this.path, 0o600);
      writeSync(descriptor, `${JSON.stringify(record)}\n`, undefined, 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    this.records.push(record);
    this.sequenceHighWater = record.sequence;
    this.compact(false);
    return publicRecord(record);
  }

  page(input: { cursor?: string; limit: number }): ConnectorHookAuditPage {
    if (
      (input.cursor !== undefined && !UUID_PATTERN.test(input.cursor)) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100
    ) {
      throw new TypeError('Connector Hook audit request is invalid.');
    }
    let start = 0;
    if (input.cursor) {
      const index = this.records.findIndex((record) => record.cursor === input.cursor);
      if (index < 0) throw new TypeError('Connector Hook audit cursor is invalid.');
      start = index + 1;
    }
    const selected = this.records.slice(start, start + input.limit).map(publicRecord);
    return serializeConnectorHookAuditPage({
      records: selected,
      ...(start + selected.length < this.records.length && selected.length > 0
        ? { nextCursor: selected.at(-1)!.cursor }
        : {}),
    });
  }

  flush(): void {
    if (!existsSync(this.path)) return;
    fsyncFileSync(this.path);
    fsyncDirectorySync(dirname(this.path));
  }

  private loadOrCreateKey(): Buffer {
    if (existsSync(this.keyPath)) {
      assertOwnerOnlyFile(this.keyPath);
      const key = readFileSync(this.keyPath);
      if (key.length !== 32) throw new HookAuditStoreReadError();
      return key;
    }
    const key = randomBytes(32);
    const descriptor = openSync(this.keyPath, 'wx', 0o600);
    try {
      writeSync(descriptor, key);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    chmodSync(this.keyPath, 0o600);
    fsyncDirectorySync(dirname(this.path));
    return key;
  }

  private readRecords(): {
    records: StoredHookAuditRecord[];
    sequenceHighWater: number;
  } {
    if (!existsSync(this.path)) return { records: [], sequenceHighWater: 0 };
    assertOwnerOnlyFile(this.path);
    const source = readFileSync(this.path, 'utf8');
    if (Buffer.byteLength(source, 'utf8') > MAX_LOG_BYTES) throw new Error('audit too large');
    const lines = source.split('\n');
    const hasFinalNewline = lines.at(-1) === '';
    if (hasFinalNewline) lines.pop();
    const records: StoredHookAuditRecord[] = [];
    let sequenceHighWater = 0;
    let validBytes = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (isRecord(parsed) && parsed.recordType === 'sequence-checkpoint') {
          if (index !== 0 || sequenceHighWater !== 0) throw new Error('misplaced checkpoint');
          sequenceHighWater = validateSequenceCheckpoint(parsed, this.key).sequenceHighWater;
          validBytes += Buffer.byteLength(`${line}\n`, 'utf8');
          continue;
        }
        const record = validateStored(parsed, this.key);
        if (
          (records.length > 0 && record.sequence !== records.at(-1)!.sequence + 1) ||
          records.some((candidate) => candidate.cursor === record.cursor)
        ) {
          throw new Error('non-monotonic audit');
        }
        records.push(record);
        sequenceHighWater = Math.max(sequenceHighWater, record.sequence);
        validBytes += Buffer.byteLength(`${line}\n`, 'utf8');
      } catch {
        const tornFinal = index === lines.length - 1 && !hasFinalNewline;
        if (!tornFinal) throw new Error('malformed audit');
        truncateSync(this.path, validBytes);
        this.flush();
      }
    }
    return { records, sequenceHighWater };
  }

  private compact(recovering: boolean): void {
    const cutoff = Date.now() - RETENTION_MS;
    const retained = this.records
      .filter((record) => Date.parse(record.timestamp) >= cutoff)
      .slice(-MAX_RECORDS);
    const changed = recovering || retained.length !== this.records.length;
    if (!changed) return;
    const marker = JSON.stringify({
      version: 1,
      retainedFrom: retained[0]?.sequence ?? null,
      sequenceHighWater: this.sequenceHighWater,
    });
    writeFileSync(this.journalPath, `${marker}\n`, { mode: 0o600 });
    chmodSync(this.journalPath, 0o600);
    this.fsyncFile(this.journalPath);
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(
        temporary,
        `${[
          JSON.stringify(sequenceCheckpoint(this.sequenceHighWater, this.key)),
          ...retained.map((record) => JSON.stringify(record)),
        ].join('\n')}\n`,
        { mode: 0o600, flag: 'wx' }
      );
      chmodSync(temporary, 0o600);
      this.fsyncFile(temporary);
      renameSync(temporary, this.path);
      fsyncDirectorySync(dirname(this.path));
      unlinkSync(this.journalPath);
      fsyncDirectorySync(dirname(this.path));
      this.records = retained;
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }

  private fsyncFile(path: string): void {
    fsyncFileSync(path);
  }
}
