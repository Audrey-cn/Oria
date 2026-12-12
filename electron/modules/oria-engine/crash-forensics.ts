import { type NewCCOriaCoreInstance } from './instance';
/**
 * Structured crash forensics for the bundled Oria Core gateway.
 *
 * A crash is no longer "a message plus a 64KB stderr ring": each unexpected
 * exit (or invalid state) is assembled into a bounded `OriaCoreCrashReport`
 * and appended to `<instance.home>/logs/runtime-forensics.jsonl`,
 * keeping only the most recent records. The latest report also rides on the
 * supervisor status (`lastCrash`) so the repair gate can render evidence
 * without reading disk.
 *
 * Every record is credential-scrubbed and canonicalized on both sides of the
 * boundary: at construction (write side) and again on parse (read side), so
 * legacy unredacted or malformed lines never reach callers or the renderer.
 * Canonicalization validates the complete schema — invalid field types are
 * dropped, never coerced or forwarded — and every retained free-text string
 * is redacted before truncation (a cut secret would keep its readable
 * prefix). Every canonicalized record is additionally shrunk to a serialized
 * byte budget strictly below the reader's per-line skip cap, so the writer
 * can never produce a record its reader silently discards (UTF-8 and JSON
 * escaping make character caps alone insufficient). Reads are bounded: a
 * retention-sized tail window (never the whole file), hostile lines skipped
 * before parse, only the bounded tail kept in memory. Appends go through an
 * exclusively created temp file (fchmod 0600) + rename so a crash mid-write
 * cannot tear the log, and the containing directory is pinned to 0700
 * through an `O_NOFOLLOW` directory handle (fchmod) — never through a
 * path-based chmod that a symlink swapped in after validation could redirect
 * onto an external target. On Linux, when `/proc/self/fd` is available, the
 * temp file is created and renamed through that directory fd so a path swap
 * cannot redirect the write. macOS and Windows have no equivalent, so they
 * keep path-based create/rename with before/after lstat+fstat (dev/ino)
 * checks and refuse only when an anomaly is detected — refusing every write
 * would disable crash forensics on those platforms. Errors carry a stable
 * `code` (`LOGS_DIR_UNSAFE` / `LOGS_DIR_SWAPPED`) and a sanitized message.
 */

import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { type FileHandle, chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { redactSecrets } from '../../shared/secret-redaction';

export interface OriaCoreCrashReport {
  /** `<stamp>-<rand>` — stable per crash. */
  id: string;
  /** ISO timestamp of the failure. */
  at: string;
  /** `crashed` = unexpected process exit; `invalid` = spawn/readiness failure. */
  state: 'crashed' | 'invalid';
  failure: {
    code: string;
    message: string;
    exitCode?: number | null;
    signal?: string | null;
  };
  pid?: number;
  /** Milliseconds between `ready` and the failure; absent when never ready. */
  uptimeMs?: number;
  /** Last lines of the stderr ring. */
  stderrTail: string[];
  /** Last JSON-RPC request issued before the failure, when known. */
  lastRpc?: { method?: string; at?: string } | null;
  /** Automatic restarts already granted before this crash. */
  restartAttempt: number;
  /** Windowed automatic-restart timestamps — the crash-loop evidence. */
  recentRestarts: number[];
}

const STDERR_TAIL_LINES = 20;
const FORENSICS_FILENAME = 'runtime-forensics.jsonl';
/** Reader per-line skip cap: longer lines are torn/hostile — skipped before parse. */
const READER_LINE_CAP = 64 * 1024;
/**
 * Serialized per-record byte budget, strictly below `READER_LINE_CAP`. After
 * redaction and field caps, `fitRecordToByteBudget` shrinks every record to
 * this budget so its JSONL line always passes the reader's line check — even
 * where character caps look generous (2 000 `中` chars serialize to 6 000
 * bytes; 2 000 control chars escape to 12 000).
 */
const MAX_RECORD_BYTES = 48 * 1024;
/**
 * Hard ceiling on retained/requested records — the same cap the IPC service
 * clamps read limits to. It bounds the read window to
 * `(MAX_RETAINED_RECORDS + 1) * (READER_LINE_CAP + 1)` bytes even for hostile
 * callers, while the advertised 20-record retention stays far below it.
 */
const MAX_RETAINED_RECORDS = 100;
/** Free-text caps are applied after redaction (see `boundedText`). */
const MAX_MESSAGE_CHARS = 2_000;
const MAX_STDERR_LINE_CHARS = 2_000;
const MAX_SHORT_FIELD_CHARS = 128;
const MAX_RESTART_HISTORY = 20;

/** Clamp a caller-supplied record count to the retention ceiling. */
function clampRecordCount(value: number): number {
  const count = Number.isFinite(value) ? Math.floor(value) : 1;
  return Math.min(MAX_RETAINED_RECORDS, Math.max(1, count));
}

/**
 * Read window sized for the retention count: one full reader-capped line
 * (`READER_LINE_CAP` content bytes + its newline) per retained record, plus
 * one extra line for the fragment the window cut may tear apart — so `keep`
 * near-cap records always survive the window cut. The alignment lookbehind
 * byte sits just outside this window (see `readTailText`).
 */
function retentionWindowBytes(keep: number): number {
  return (keep + 1) * (READER_LINE_CAP + 1);
}

/** Serialized JSONL byte length of a record as it would be written. */
function recordLineBytes(record: OriaCoreCrashReport): number {
  return Buffer.byteLength(JSON.stringify(record), 'utf8');
}

/**
 * Shrink an already-redacted record until its serialized line fits
 * `MAX_RECORD_BYTES`: oldest stderr lines go first (the newest crash evidence
 * is the most valuable), then `failure.message`. Both were redacted before
 * this point, so every further cut keeps redaction-before-truncation. The
 * canonical field caps bound everything else to a few KiB, so the record
 * always fits without touching identity or failure-code fields.
 */
function fitRecordToByteBudget(record: OriaCoreCrashReport): void {
  while (record.stderrTail.length > 0 && recordLineBytes(record) > MAX_RECORD_BYTES) {
    record.stderrTail.shift();
  }
  if (recordLineBytes(record) <= MAX_RECORD_BYTES) return;
  const message = record.failure.message;
  // Binary-search the longest message prefix that still fits. Each probe
  // re-serializes the real record, so the chosen cut is verified to fit even
  // for pathological strings (surrogate pairs can make the serialized size
  // non-monotonic in prefix length).
  let low = 0;
  let high = message.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    record.failure.message = message.slice(0, mid);
    if (recordLineBytes(record) <= MAX_RECORD_BYTES) low = mid;
    else high = mid - 1;
  }
  record.failure.message = message.slice(0, low);
}

function formatStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function resolveCrashForensicsPath(input: { instance: NewCCOriaCoreInstance }): string {
  return join(input.instance.logDir, FORENSICS_FILENAME);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Redact, then truncate — a cut secret would keep its readable prefix. */
function boundedText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  return redactSecrets(value).slice(0, maxChars);
}

function boundedNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Keep only `{method, at}` from a last-RPC snapshot — never request params. */
function limitLastRpc(value: unknown): { method?: string; at?: string } | null {
  if (!isRecord(value)) return null;
  const limited: { method?: string; at?: string } = {};
  if (typeof value.method === 'string') {
    limited.method = boundedText(value.method, MAX_SHORT_FIELD_CHARS);
  }
  if (typeof value.at === 'string') {
    limited.at = boundedText(value.at, MAX_SHORT_FIELD_CHARS);
  }
  return limited.method === undefined && limited.at === undefined ? null : limited;
}

/** Parse one JSONL line into a sanitized record; `null` for torn/junk lines. */
function parseRecordLine(line: string): OriaCoreCrashReport | null {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed)) return null;
    // The state discriminator is the one field that cannot be neutralized: a
    // record that is not a known crash shape is dropped, not guessed at.
    if (parsed.state !== 'crashed' && parsed.state !== 'invalid') return null;
    return sanitizeReport(parsed);
  } catch {
    return null;
  }
}

/**
 * Rebuild a parsed record into the canonical shape: every field is
 * type-checked (invalid types are dropped, never coerced or forwarded), and
 * every retained free-text string is redacted before truncation. Applied on
 * write (build) and again on read so legacy unredacted or malformed records
 * cannot reach callers. The finished record is then shrunk to the serialized
 * byte budget (see `fitRecordToByteBudget`) — here, so write, read, and
 * rewrite all agree and every produced line passes the reader.
 */
function sanitizeReport(input: unknown): OriaCoreCrashReport {
  const record = isRecord(input) ? input : {};
  const failure = isRecord(record.failure) ? record.failure : {};
  const pid = boundedNumber(record.pid);
  const uptimeMs = boundedNumber(record.uptimeMs);
  const restartAttempt = boundedNumber(record.restartAttempt);
  const exitCode = boundedNumber(failure.exitCode);
  const signalText =
    typeof failure.signal === 'string'
      ? boundedText(failure.signal, MAX_SHORT_FIELD_CHARS)
      : undefined;
  const report: OriaCoreCrashReport = {
    id: boundedText(record.id, MAX_SHORT_FIELD_CHARS),
    at: boundedText(record.at, MAX_SHORT_FIELD_CHARS),
    state: record.state === 'invalid' ? 'invalid' : 'crashed',
    failure: {
      code: boundedText(failure.code, MAX_SHORT_FIELD_CHARS),
      message: boundedText(failure.message, MAX_MESSAGE_CHARS),
      ...(exitCode !== undefined
        ? { exitCode }
        : failure.exitCode === null
          ? { exitCode: null }
          : {}),
      ...(signalText !== undefined
        ? { signal: signalText }
        : failure.signal === null
          ? { signal: null }
          : {}),
    },
    ...(pid !== undefined ? { pid } : {}),
    ...(uptimeMs !== undefined ? { uptimeMs: Math.max(0, uptimeMs) } : {}),
    stderrTail: Array.isArray(record.stderrTail)
      ? record.stderrTail
          .filter((line): line is string => typeof line === 'string')
          .map((line) => boundedText(line, MAX_STDERR_LINE_CHARS))
          .slice(-STDERR_TAIL_LINES)
      : [],
    lastRpc: limitLastRpc(record.lastRpc),
    restartAttempt: restartAttempt !== undefined ? Math.max(0, Math.floor(restartAttempt)) : 0,
    recentRestarts: Array.isArray(record.recentRestarts)
      ? record.recentRestarts
          .filter((entry): entry is number => boundedNumber(entry) !== undefined)
          .slice(-MAX_RESTART_HISTORY)
      : [],
  };
  fitRecordToByteBudget(report);
  return report;
}

/**
 * Parse a log excerpt into sanitized records, newest last. Lines over the
 * reader line cap are skipped before `JSON.parse` (a hostile legacy line must
 * not drive unbounded parse/redact work) and only the newest `maxRecords`
 * valid records are retained while reading.
 */
function parseRecordTail(text: string, maxRecords: number): OriaCoreCrashReport[] {
  const keep = clampRecordCount(maxRecords);
  const records: OriaCoreCrashReport[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    if (Buffer.byteLength(line, 'utf8') > READER_LINE_CAP) continue;
    const record = parseRecordLine(line);
    if (!record) continue;
    records.push(record);
    if (records.length > keep) records.shift();
  }
  return records;
}

/**
 * Read at most the last `maxBytes` of a file. When the window starts
 * mid-record — the byte preceding the window is not a newline — the first
 * (torn) fragment is dropped; a complete first record at an aligned window
 * boundary is kept.
 */
async function readTailText(filePath: string, maxBytes: number): Promise<string> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(buffer, read, length - read, start + read);
      if (bytesRead <= 0) break;
      read += bytesRead;
    }
    let text = buffer.toString('utf8', 0, read);
    if (start > 0) {
      // One lookbehind byte decides alignment: when the window begins exactly
      // at a record boundary (the preceding byte is a newline) its first line
      // is complete and must be kept.
      const lookbehind = Buffer.alloc(1);
      const { bytesRead } = await handle.read(lookbehind, 0, 1, start - 1);
      const aligned = bytesRead === 1 && lookbehind[0] === 0x0a; /* '\n' */
      if (!aligned) {
        const newline = text.indexOf('\n');
        text = newline === -1 ? '' : text.slice(newline + 1);
      }
    }
    return text;
  } finally {
    await handle.close();
  }
}

export function buildCrashReport(input: {
  state: 'crashed' | 'invalid';
  failure: OriaCoreCrashReport['failure'];
  now: Date;
  stderrTail?: string;
  pid?: number;
  readyAt?: number | null;
  lastRpc?: { method?: string; at?: string } | null;
  restartAttempt?: number;
  recentRestarts?: number[];
}): OriaCoreCrashReport {
  const stderrTail = (input.stderrTail ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  return sanitizeReport({
    id: `${formatStamp(input.now)}-${randomBytes(4).toString('hex')}`,
    at: input.now.toISOString(),
    state: input.state,
    failure: { ...input.failure },
    ...(input.pid !== undefined ? { pid: input.pid } : {}),
    ...(input.readyAt ? { uptimeMs: Math.max(0, input.now.getTime() - input.readyAt) } : {}),
    stderrTail,
    lastRpc: input.lastRpc ?? null,
    restartAttempt: input.restartAttempt ?? 0,
    recentRestarts: [...(input.recentRestarts ?? [])],
  });
}

/**
 * Sanitized failures — never OS error text or paths, which could echo a
 * secret-bearing home directory. Callers treat forensics as best-effort.
 */
const LOGS_DIR_ERROR = 'crash forensics: logs directory must be a real directory';
const LOGS_DIR_SWAPPED_ERROR = 'crash forensics: logs directory changed during write';

export type CrashForensicsErrorCode = 'LOGS_DIR_UNSAFE' | 'LOGS_DIR_SWAPPED';

/** Sanitized forensics write failure with a stable, observable code. */
export class CrashForensicsError extends Error {
  constructor(
    message: string,
    readonly code: CrashForensicsErrorCode
  ) {
    super(message);
    this.name = 'CrashForensicsError';
  }
}

function logsDirUnsafe(): CrashForensicsError {
  return new CrashForensicsError(LOGS_DIR_ERROR, 'LOGS_DIR_UNSAFE');
}

function logsDirSwapped(): CrashForensicsError {
  return new CrashForensicsError(LOGS_DIR_SWAPPED_ERROR, 'LOGS_DIR_SWAPPED');
}

/**
 * No-follow directory anchoring needs both `O_NOFOLLOW` and `O_DIRECTORY`
 * (POSIX). Windows has neither usable on a directory handle, so it keeps the
 * lstat-based rejection below.
 */
const CAN_ANCHOR_DIRECTORY_HANDLE =
  process.platform !== 'win32' &&
  typeof fsConstants.O_NOFOLLOW === 'number' &&
  typeof fsConstants.O_DIRECTORY === 'number';

/** Identity of the one validated logs directory an append is pinned to. */
interface LogsDirectoryAnchor {
  /** `stat` identity captured at validation — re-verified around the write. */
  dev: number;
  ino: number;
  /** POSIX: the O_NOFOLLOW handle the 0700 pin was applied through. */
  handle: FileHandle | null;
}

/**
 * Linux-only: `/proc/self/fd/<dirfd>` is a usable directory for openat-like
 * create/rename. Returns null on other platforms or when /proc is missing
 * (then we fall back to path-based writes plus identity checks, rather than
 * disabling forensics).
 */
async function linuxProcFdRoot(fd: number, anchor: LogsDirectoryAnchor): Promise<string | null> {
  if (process.platform !== 'linux') return null;
  const root = `/proc/self/fd/${fd}`;
  try {
    const probe = await open(`${root}/.`, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
    try {
      const stats = await probe.stat();
      if (stats.dev !== anchor.dev || stats.ino !== anchor.ino) return null;
      return root;
    } finally {
      await probe.close().catch(() => undefined);
    }
  } catch {
    return null;
  }
}

/**
 * Prepare and anchor the logs directory: create it if missing, then bind the
 * append to one validated real directory. A symlinked logs dir must not
 * receive mode changes or temp files on behalf of its external target, so
 * such layouts fail fast with a sanitized error (no paths, no secrets).
 *
 * POSIX: open the directory with `O_RDONLY|O_DIRECTORY|O_NOFOLLOW` — a
 * symlink fails the open (ELOOP), a non-directory fails `O_DIRECTORY`
 * (ENOTDIR) — then pin 0700 ONLY through the open handle (`fchmod`). The
 * handle cannot be redirected by a path swap, so there is no lstat-to-chmod
 * gap left to exploit, and the path-based chmod is gone entirely. The
 * handle's `stat()` dev+ino is the anchor identity for the re-checks in
 * `appendCrashReport`.
 */
async function anchorLogsDirectory(directory: string): Promise<LogsDirectoryAnchor> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (CAN_ANCHOR_DIRECTORY_HANDLE) {
    let handle: FileHandle;
    try {
      handle = await open(
        directory,
        fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW
      );
    } catch {
      // Symlink (ELOOP), non-directory (ENOTDIR), or any other open failure:
      // fail safely with a sanitized error instead of following the link.
      throw logsDirUnsafe();
    }
    try {
      // mkdir's mode is umask-filtered and never touches an existing
      // directory: pin the exact owner-only mode through the handle (fchmod),
      // or a pre-existing 0755 dir stays open.
      await handle.chmod(0o700);
      const stats = await handle.stat();
      return { dev: stats.dev, ino: stats.ino, handle };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }
  // Windows / no O_NOFOLLOW+O_DIRECTORY: no no-follow directory handle
  // exists, so the symlink rejection stays lstat-based (lstat sees a symlink
  // as itself; chmod/stat would follow it) and the 0700 pin stays path-based.
  // Residual race: `chmod` and the temp-file write + rename resolve the path
  // again after the lstat below, so a directory swapped in between can still
  // receive the mode change or the report. The dev+ino re-checks around the
  // write narrow that window and the fail-safe removes the just-written file
  // when it can prove it is ours, but a mode change cannot be un-applied —
  // POSIX closes the gap with the O_NOFOLLOW handle above. Symlink creation
  // on Windows normally requires developer mode or privileges, which keeps
  // this window practically narrow.
  const stats = await lstat(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw logsDirUnsafe();
  }
  await chmod(directory, 0o700);
  return { dev: stats.dev, ino: stats.ino, handle: null };
}

/**
 * True when the path no longer names the anchored directory: a symlink, a
 * non-directory, a vanished path, or any other dev+ino all count as swapped.
 * A `tempDev` (the temp file's fstat dev) additionally reports a temp file
 * that landed on another filesystem than the anchored directory. Never
 * throws — a failing check must count as "changed".
 */
async function directoryChanged(
  directory: string,
  anchor: LogsDirectoryAnchor,
  tempDev?: number
): Promise<boolean> {
  try {
    const stats = await lstat(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) return true;
    if (stats.dev !== anchor.dev || stats.ino !== anchor.ino) return true;
    return tempDev !== undefined && tempDev !== anchor.dev;
  } catch {
    return true;
  }
}

/**
 * Best-effort removal of exactly one file this module created: unlink `path`
 * only when its current dev+ino equals the identity captured from our own
 * handle, so a swapped path can never make this delete anything else. A
 * missing path is a no-op. The lstat-to-unlink gap cannot be closed without
 * `unlinkat`; the identity guard is the strongest check Node allows.
 */
async function unlinkIfOwnFile(
  path: string,
  identity: { dev: number; ino: number }
): Promise<void> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.dev !== identity.dev || stats.ino !== identity.ino) return;
  } catch {
    return;
  }
  await unlink(path).catch(() => undefined);
}

export async function appendCrashReport(
  filePath: string,
  report: OriaCoreCrashReport,
  maxRecords = 20
): Promise<void> {
  const directory = dirname(filePath);
  const anchor = await anchorLogsDirectory(directory);
  try {
    const keep = clampRecordCount(maxRecords);
    const procRoot = anchor.handle ? await linuxProcFdRoot(anchor.handle.fd, anchor) : null;
    const lexicalTempName = `.${FORENSICS_FILENAME}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
    const lexicalFilePath = join(directory, FORENSICS_FILENAME);
    const writeRoot = procRoot ?? directory;
    const tempPath = join(writeRoot, lexicalTempName);
    const finalPath = join(writeRoot, FORENSICS_FILENAME);
    let records: OriaCoreCrashReport[] = [];
    try {
      // Bounded tail read sized for the retention count: the rewrite must never
      // process unbounded legacy bytes, and no retained record may fall outside
      // the window. Prefer the fd-anchored path so a swapped lexical path
      // cannot feed us an external file.
      const existing = await readTailText(
        procRoot ? finalPath : filePath,
        retentionWindowBytes(keep)
      );
      // Re-sanitize on rewrite so legacy unredacted lines are scrubbed at rest.
      // Torn, oversized, or corrupt lines are skipped; best-effort evidence.
      records = parseRecordTail(existing, keep);
    } catch {
      // Missing file = first crash.
    }
    records.push(sanitizeReport(report));
    if (records.length > keep) records = records.slice(-keep);
    const serialized = records.map((record) => JSON.stringify(record)).join('\n');
    // Identity check 1 of 2 (before any file is created through a path):
    // the lexical path must still name the anchored directory. Linux writes
    // below go through `/proc/self/fd` when available, so a later swap
    // cannot redirect the create/rename.
    if (await directoryChanged(directory, anchor)) {
      throw logsDirSwapped();
    }
    // Atomic replace: a crash mid-write must never tear the forensics log. The
    // temp file is exclusively created and fchmod'd to 0600 before the rename
    // so the exact mode holds even under a restrictive umask.
    const handle = await open(tempPath, 'wx', 0o600);
    let tempIdentity: { dev: number; ino: number } | undefined;
    let renamed = false;
    try {
      const stats = await handle.stat();
      tempIdentity = { dev: stats.dev, ino: stats.ino };
      await handle.chmod(0o600);
      await handle.writeFile(`${serialized}\n`, 'utf8');
      await handle.close();
      await rename(tempPath, finalPath);
      renamed = true;
      if (tempIdentity.dev !== anchor.dev) {
        throw logsDirSwapped();
      }
      if (procRoot) {
        // Write stayed on the anchored inode. A lexical path change is
        // reported, but the anchored file is not deleted.
        if (await directoryChanged(directory, anchor)) {
          throw logsDirSwapped();
        }
      } else if (await directoryChanged(directory, anchor)) {
        // Path-based fallback (macOS/Windows, or Linux without /proc):
        // only refuse when the identity check detects an anomaly.
        throw logsDirSwapped();
      }
    } catch (error) {
      await handle.close().catch(() => undefined);
      if (tempIdentity) {
        if (procRoot && renamed) {
          // Successful fd-anchored rename: leave the file on the anchor.
          // Still remove a leftover temp name if rename did not consume it.
          await unlinkIfOwnFile(tempPath, tempIdentity);
        } else {
          await unlinkIfOwnFile(tempPath, tempIdentity);
          await unlinkIfOwnFile(finalPath, tempIdentity);
          if (finalPath !== lexicalFilePath) {
            await unlinkIfOwnFile(lexicalFilePath, tempIdentity);
          }
        }
      }
      throw error;
    }
  } finally {
    await anchor.handle?.close().catch(() => undefined);
  }
}

/** Read the persisted reports, newest last; `limit` returns only the tail. */
export async function readCrashReports(
  filePath: string,
  limit = 20
): Promise<OriaCoreCrashReport[]> {
  const keep = clampRecordCount(limit);
  let text: string;
  try {
    // Bounded tail read sized for the retention count: only the newest bytes
    // can hold the newest records, and the whole file must never drive
    // parse/redact work.
    text = await readTailText(filePath, retentionWindowBytes(keep));
  } catch {
    return [];
  }
  // Re-sanitize every record on read: legacy unredacted or malformed evidence
  // must never reach callers or the renderer.
  return parseRecordTail(text, keep);
}
