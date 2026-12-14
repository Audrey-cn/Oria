import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  statfs,
  unlink,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseDocument, stringify } from 'yaml';
import type {
  OriaCoreImportDiagnostic,
  OriaCoreImportDiagnosticStage,
  OriaCoreImportSkippedEntry,
  OriaCoreImportProgress,
} from '../../shared/oria-initialization';
import {
  importHistory,
  type HistoryImportOptions,
  type HistoryImportReport,
} from './history-import';
import { runImportCopy, ImportCopyError, type ImportCopyResult } from './import-copy';
import { resolveOriaCoreInstance, type OriaCoreInstance } from './instance';

import {
  coreLayout,
  coreMarkers,
  existingMarker,
  markerCandidates,
  previousLayout,
  recoveredId,
} from './instance-layout';

export interface InstanceImportSelection {
  config?: boolean;
  memories?: boolean;
  cron?: boolean;
  deferred?: boolean;
  credentials?: boolean;
  extensions?: boolean;
  history?: boolean;
  sourceHome?: string;
  /** Explicit offline settings action; ordinary repeated initialization stays idempotent. */
  reimport?: boolean;
}
export interface InstanceImportReport {
  formatVersion: 1;
  deferred?: boolean;
  transactionId: string;
  mode: 'fresh' | 'import';
  copiedFiles: number;
  keptConflicts: number;
  snapshotStartedAt: number;
  snapshotCompletedAt: number;
  archivedFiles: number;
  /** Advisory warnings for files at or above 2 GiB; entries are import-root-relative. */
  largeFiles?: Array<{ entry: string; bytes: number }>;
  /** True count of at-or-above-2-GiB files; set when the largeFiles list is truncated. */
  largeFilesTotal?: number;
  history?: HistoryImportReport;
  omittedCategories: string[];
  /**
   * Source entries deliberately not copied (outside/broken/loop symlinks and
   * special files). Capped at 100 entries; `skippedTotal` is the true
   * count. Paths are POSIX-relative to the import root; link targets never
   * appear anywhere.
   */
  skipped?: OriaCoreImportSkippedEntry[];
  skippedTotal: number;
}
interface Journal {
  version: 1;
  homeName?: string;
  id: string;
  phase: 'copying' | 'ready' | 'activated';
  report: InstanceImportReport;
}
/** Per-run controls for initialize(); optional so older callers keep working. */
export interface InstanceImportInitializeOptions {
  signal?: AbortSignal;
  onProgress?: (progress: OriaCoreImportProgress) => void;
}
/** Shared per-run state threaded through the copy loops. */
interface CopyRun {
  signal?: AbortSignal;
  /** Account one completed file for progress. */
  file(): void;
  /** Account copied bytes (per chunk for streams, whole buffer for transformed). */
  bytes(delta: number): void;
}
/** Free-space probe seam for tests; defaults to fs.statfs on the user-data volume. */
export type SpaceProbe = (target: string) => Promise<{ bavail: number; bsize: number }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Small control-file reads (locks, journals, markers) keep a 1 MiB cap. */
const MARKER_LIMIT = 1024 * 1024;
/** Path-component depth bomb guard (not a content-size cap). */
const MAX_PATH_DEPTH = 64;
/** Space headroom floor: max(10% of required bytes, 512 MiB). */
const SPACE_HEADROOM_FLOOR = 512 * 1024 ** 2;
/** Streaming copy chunk size (progress byte throttle uses 16 chunks). */
const CHUNK = 1024 * 1024;
const active = new Set<string>();
const API_KEYS = new Set([
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'XAI_API_KEY',
  'MISTRAL_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'CEREBRAS_API_KEY',
  'PERPLEXITY_API_KEY',
  'TAVILY_API_KEY',
  'BRAVE_API_KEY',
  'EXA_API_KEY',
]);
const STATIC_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'openrouter',
  'google',
  'gemini',
  'groq',
  'deepseek',
  'xai',
  'mistral',
  'together',
  'fireworks',
  'cerebras',
  'perplexity',
]);
/** Partial, possibly hostile failure context; normalized before it crosses IPC. */
export interface ImportDiagnosticDraft {
  stage?: OriaCoreImportDiagnosticStage;
  reason?: string;
  errno?: string;
  syscall?: string;
  entry?: string;
  helperExit?: { code: number | null; signal: string | null };
  report?: { copiedFiles: number; archivedFiles: number; keptConflicts: number };
  space?: { neededBytes: number; availableBytes: number; headroomBytes: number };
}
const DIAGNOSTIC_STAGES = new Set<OriaCoreImportDiagnosticStage>([
  'stop',
  'validate',
  'lock',
  'recover',
  'space',
  'copy',
  'history',
  'commit',
  'rollback',
  'upgrade',
  'unknown',
]);
const DIAGNOSTIC_REASONS = new Set([
  'UNSAFE_PATH',
  'SOURCE_MISSING',
  'SOURCE_BUSY',
  'SOURCE_CHANGED',
  'SIZE_LIMIT',
  // History helper subreason: one session exceeds the upstream SessionDB
  // per-session import cap. Kept OUT of PUBLIC_IMPORT_CODES on purpose — the
  // public code for it stays IMPORT_FAILED and only the sanitized reason
  // distinguishes it (the UI needs that to pick the cap explanation).
  'SESSION_LIMIT',
  'INSUFFICIENT_SPACE',
  'UNSUPPORTED_SCHEMA',
  'INVALID_DATABASE',
  'INVALID_HISTORY',
  'INVALID_SELECTION',
  'INSTANCE_BUSY',
  'RECOVERY_REQUIRED',
  'DOWNGRADE_BLOCKED',
  'CONFIG_PARSE',
  'IO_ERROR',
  'CANCELLED',
  'COMMIT_UNCERTAIN',
  'IMPORT_INTERRUPTED',
  'IMPORT_FAILED',
]);
const DIAGNOSTIC_SYSCALLS = new Set([
  'open',
  'lstat',
  'stat',
  'readdir',
  'rename',
  'mkdir',
  'unlink',
  'rmdir',
  'fsync',
  'statfs',
  'read',
  'write',
  'spawn',
]);
const DIAGNOSTIC_ENTRIES = new Set([
  'config.yaml',
  'state.db',
  'state.db-wal',
  'state.db-shm',
  'state.db-journal',
  'memories',
  'SOUL.md',
  'MEMORY.md',
  'USER.md',
  'cron',
  'sessions',
  'logs',
  'skills',
  'plugins',
  'hooks',
  'scripts',
  '.env',
  'auth.json',
  'gateway_state.json',
  'gateway.pid',
  'gateway.lock',
  '.history-import.lock',
  'history-import-backups',
]);
const DIAGNOSTIC_ROLES = new Set(['source-home', 'source-ancestor', 'instance-home', 'user-data']);
const ERRNO_TOKEN = /^E[A-Z0-9]{1,15}$/;
const SIGNAL_TOKEN = /^SIG[A-Z0-9]{1,15}$/;
const PUBLIC_IMPORT_CODES = new Set([
  'SOURCE_BUSY',
  'UNSUPPORTED_SCHEMA',
  'INVALID_DATABASE',
  'SIZE_LIMIT',
  'INSUFFICIENT_SPACE',
  'CANCELLED',
  'SOURCE_CHANGED',
  'UNSAFE_PATH',
]);
function countToken(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}
/** First path component only, and only when it is an allowlisted name; else 'other'. */
function entryToken(entry: string): string {
  const first = entry.split(/[\\/]/)[0] ?? '';
  return DIAGNOSTIC_ENTRIES.has(first) || DIAGNOSTIC_ROLES.has(first) ? first : 'other';
}
/** Build a diagnostic that provably cannot carry paths, names, messages or secrets. */
export function sanitizeImportDiagnostic(draft: ImportDiagnosticDraft): OriaCoreImportDiagnostic {
  const stage =
    typeof draft.stage === 'string' && DIAGNOSTIC_STAGES.has(draft.stage) ? draft.stage : 'unknown';
  const reason =
    typeof draft.reason === 'string' && DIAGNOSTIC_REASONS.has(draft.reason)
      ? draft.reason
      : 'IMPORT_FAILED';
  const diagnostic: OriaCoreImportDiagnostic = { stage, reason };
  if (typeof draft.errno === 'string' && ERRNO_TOKEN.test(draft.errno))
    diagnostic.errno = draft.errno;
  if (typeof draft.syscall === 'string' && DIAGNOSTIC_SYSCALLS.has(draft.syscall))
    diagnostic.syscall = draft.syscall;
  if (typeof draft.entry === 'string' && draft.entry) diagnostic.entry = entryToken(draft.entry);
  if (draft.helperExit) {
    const code = draft.helperExit.code;
    const signal = draft.helperExit.signal;
    const helperExit = {
      code: typeof code === 'number' && Number.isInteger(code) ? code : null,
      signal: typeof signal === 'string' && SIGNAL_TOKEN.test(signal) ? signal : null,
    };
    if (helperExit.code !== null || helperExit.signal !== null) diagnostic.helperExit = helperExit;
  }
  if (draft.report) {
    diagnostic.report = {
      copiedFiles: countToken(draft.report.copiedFiles),
      archivedFiles: countToken(draft.report.archivedFiles),
      keptConflicts: countToken(draft.report.keptConflicts),
    };
  }
  if (draft.space) {
    diagnostic.space = {
      neededBytes: countToken(draft.space.neededBytes),
      availableBytes: countToken(draft.space.availableBytes),
      headroomBytes: countToken(draft.space.headroomBytes),
    };
  }
  return diagnostic;
}
class ImportFailure extends Error {
  /** Populated by the initialize() boundary; optional elsewhere. */
  diagnostic?: OriaCoreImportDiagnostic;
  constructor(
    readonly code: string,
    readonly draft: ImportDiagnosticDraft = {}
  ) {
    super(code);
    this.name = 'InstanceImportError';
  }
}
function fail(code: string, draft: ImportDiagnosticDraft = {}): never {
  throw new ImportFailure(code, draft);
}
/**
 * Normalize any thrown value into a public-code ImportFailure with a sanitized
 * diagnostic. Public `code` semantics are preserved: Node errors and helper
 * codes outside the public set still map to IMPORT_FAILED.
 */
function toImportFailure(
  error: unknown,
  phase: OriaCoreImportDiagnosticStage,
  counts?: { copiedFiles: number; archivedFiles: number; keptConflicts: number },
  entry?: string
): ImportFailure {
  if (error instanceof ImportFailure) {
    error.draft.entry ??= entry;
    error.diagnostic = sanitizeImportDiagnostic({
      ...error.draft,
      stage: error.draft.stage ?? phase,
      reason: error.draft.reason ?? error.code,
      report: error.draft.report ?? counts,
    });
    return error;
  }
  const code = (error as { code?: string } | null)?.code;
  const syscall = (error as { syscall?: unknown } | null)?.syscall;
  const helperExit = (error as { helperExit?: unknown } | null)?.helperExit;
  const errnoLike =
    typeof syscall === 'string' && typeof code === 'string' && ERRNO_TOKEN.test(code);
  const failure = new ImportFailure(
    code && PUBLIC_IMPORT_CODES.has(code) ? code : 'IMPORT_FAILED',
    {
      stage: phase,
      reason:
        code && DIAGNOSTIC_REASONS.has(code) ? code : errnoLike ? 'IO_ERROR' : 'IMPORT_FAILED',
      ...(errnoLike ? { errno: code! } : {}),
      ...(typeof syscall === 'string' ? { syscall } : {}),
      ...(helperExit && typeof helperExit === 'object'
        ? { helperExit: helperExit as ImportDiagnosticDraft['helperExit'] }
        : {}),
      ...(entry ? { entry } : {}),
      report: counts,
    }
  );
  failure.diagnostic = sanitizeImportDiagnostic(failure.draft);
  return failure;
}
/** Composition-side fallback for errors that never crossed the importer boundary. */
export function describeFailure(
  error: unknown,
  phase: OriaCoreImportDiagnosticStage
): OriaCoreImportDiagnostic {
  const existing = (error as { diagnostic?: OriaCoreImportDiagnostic } | null)?.diagnostic;
  if (existing?.stage && existing.reason) return sanitizeImportDiagnostic(existing);
  return toImportFailure(error, phase).diagnostic!;
}
function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}
async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (e) {
    if (absent(e)) return false;
    throw e;
  }
}
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}
/** Deepest-existing-prefix realpath: resolve what exists, keep the absent tail. */
async function resolveLoose(target: string): Promise<string> {
  const tail: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(await realpath(current), ...tail);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail);
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}
/**
 * K2: the named entry itself must be a real directory, never a symlink (leaf
 * roles keep their entry tokens); its ancestors may be symlinks — macOS /var,
 * /tmp and mktemp -d chains are legitimate import roots. The fully resolved
 * chain is re-checked afterwards as a race guard: every resolved component
 * must remain a real directory.
 */
async function directories(file: string, leaf: string, ancestor: string): Promise<void> {
  if (!path.isAbsolute(file)) fail('UNSAFE_PATH', { entry: leaf });
  const target = path.resolve(file);
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isDirectory()) fail('UNSAFE_PATH', { entry: leaf });
  } catch (e) {
    if (!absent(e)) throw e;
  }
  const resolved = await resolveLoose(target);
  let current = resolved;
  for (;;) {
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory())
        fail('UNSAFE_PATH', { entry: current === resolved ? leaf : ancestor });
    } catch (e) {
      if (!absent(e)) throw e;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
async function syncDir(directory: string): Promise<void> {
  const fd = await open(directory, constants.O_RDONLY);
  try {
    try {
      await fd.sync();
    } catch (error) {
      // Node's Windows fsync cannot flush directory handles. File writes still
      // use fsync and activation still uses the journal and atomic renames.
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') {
        throw error;
      }
    }
  } finally {
    await fd.close();
  }
}
async function syncTree(directory: string): Promise<void> {
  for (const name of await readdir(directory)) {
    const child = path.join(directory, name);
    const info = await lstat(child);
    if (info.isSymbolicLink()) fail('UNSAFE_PATH');
    if (info.isDirectory()) await syncTree(child);
  }
  await syncDir(directory);
}
async function privateWrite(file: string, data: string | Buffer): Promise<void> {
  const fd = await open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600
  );
  try {
    await fd.writeFile(data);
    await fd.sync();
  } finally {
    await fd.close();
  }
}
async function atomicJSON(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await privateWrite(temporary, JSON.stringify(value));
    await rename(temporary, file);
    await syncDir(path.dirname(file));
  } finally {
    await rm(temporary, { force: true });
  }
}
/** Double-read verified small-file read. Control files only; general files stream. */
export async function safeRead(file: string, limit = MARKER_LIMIT): Promise<Buffer> {
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) fail('UNSAFE_PATH');
  if (before.size > limit) fail('SIZE_LIMIT');
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await fd.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1)
      fail('SOURCE_CHANGED');
    // Bounded positional reads prevent a concurrently growing source from allocating unbounded memory.
    const buffer = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await fd.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) fail('SOURCE_CHANGED');
      offset += bytesRead;
    }
    const check = Buffer.alloc(buffer.length);
    offset = 0;
    while (offset < check.length) {
      const { bytesRead } = await fd.read(check, offset, check.length - offset, offset);
      if (!bytesRead) fail('SOURCE_CHANGED');
      offset += bytesRead;
    }
    const after = await fd.stat();
    const named = await lstat(file);
    if (
      !buffer.equals(check) ||
      [after, named].some(
        (s) =>
          s.dev !== before.dev ||
          s.ino !== before.ino ||
          s.size !== before.size ||
          s.mtimeMs !== before.mtimeMs ||
          s.ctimeMs !== before.ctimeMs ||
          s.nlink !== 1
      )
    )
      fail('SOURCE_CHANGED');
    return buffer;
  } finally {
    await fd.close();
  }
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function parseYaml(input: string): unknown {
  const document = parseDocument(input, { logLevel: 'silent' });
  if (document.errors.length) fail('IMPORT_FAILED', { reason: 'CONFIG_PARSE' });
  try {
    // Match the yaml package default (100): mildly repetitive aliases parse,
    // alias bombs still throw during expansion and stay CONFIG_PARSE.
    return document.toJS({ maxAliasCount: 100 });
  } catch {
    // Alias expansion limits and conversion failures stay CONFIG_PARSE, never raw messages.
    return fail('IMPORT_FAILED', { reason: 'CONFIG_PARSE' });
  }
}
function safeConfigString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length < 1024 &&
    !/[:][/][/]|@|[$`]/.test(value) &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32)
  );
}
function sanitizeConfig(input: string): string {
  const config = object(parseYaml(input));
  const output: Record<string, unknown> = {};
  // Positive schema allowlist: no runtime directories, env interpolation, command or gateway configuration.
  const model = object(config.model);
  const safeModel: Record<string, unknown> = {};
  for (const name of ['default', 'provider', 'temperature', 'max_tokens', 'max_context_length']) {
    const value = model[name];
    if (safeConfigString(value) || (typeof value === 'number' && Number.isFinite(value)))
      safeModel[name] = value;
  }
  if (safeConfigString(config.model)) output.model = config.model;
  else if (Object.keys(safeModel).length) output.model = safeModel;
  for (const name of ['timezone', 'language'])
    if (safeConfigString(config[name])) output[name] = config[name];
  return stringify(output);
}
function sanitizeArchive(input: string): string {
  const visited = new WeakSet<object>();
  const redact = (value: unknown, depth = 0): unknown => {
    if (depth > 64) fail('SIZE_LIMIT');
    if (typeof value === 'string' && value.includes('://')) return '[URL omitted]';
    if (!value || typeof value !== 'object') return value;
    if (visited.has(value)) return '[repeated value omitted]';
    visited.add(value);
    if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) => !/api.?key|token|secret|password|credential|auth|headers?|^env$/i.test(key)
        )
        .map(([key, item]) => [key, redact(item, depth + 1)])
    );
  };
  return stringify(redact(parseYaml(input)));
}
function sanitizeEnv(input: string): string {
  return input
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match || !API_KEYS.has(match[1])) return [];
      let value = match[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      )
        value = value.slice(1, -1);
      return /^[A-Za-z0-9_./:+@=,-]+$/.test(value) ? [`${match[1]}=${value}\n`] : [];
    })
    .join('');
}
function sanitizeAuth(input: string): string {
  const pool = object(object(JSON.parse(input)).credential_pool);
  const result: Record<string, unknown[]> = {};
  for (const [provider, entries] of Object.entries(pool)) {
    if (!STATIC_PROVIDERS.has(provider) || !Array.isArray(entries)) continue;
    const safe = entries.flatMap((raw) => {
      const entry = object(raw);
      if (
        entry.auth_type !== 'api_key' ||
        entry.refresh_token ||
        entry.expires_at ||
        entry.expires_at_ms ||
        typeof entry.access_token !== 'string' ||
        !/^[A-Za-z0-9_./:+@=,-]+$/.test(entry.access_token)
      )
        return [];
      // Native PooledCredential uses access_token even for api_key rows; exclude OAuth singleton/provider stores entirely.
      return [
        {
          id: randomUUID().slice(0, 8),
          label: 'Imported static key',
          auth_type: 'api_key',
          access_token: entry.access_token,
          source: 'manual',
          priority: 0,
        },
      ];
    });
    if (safe.length) result[provider] = safe;
  }
  return JSON.stringify({ credential_pool: result });
}

/** Test-only synchronization seams for deterministic ancestor-swap race tests.
 * Production call sites never pass these. */
export interface InstanceImportTestHooks {
  /** Runs after the original leaf lstat and realpath, before the component walk. */
  beforePinRoot?: () => Promise<void>;
  beforePinStage?: () => Promise<void>;
  /** Runs after a symlink's realpath resolution and containment check, before
   * the resolved target is lstat'd/opened. */
  afterSymlinkResolve?: () => Promise<void>;
  /** Runs after a directory passes its root-pinned chain verification, before
   * its children are read. */
  afterDirectoryVerified?: () => Promise<void>;
  /** Runs after each estimate() visit (test-only), before descendants are walked. */
  afterEstimateVisit?: (relative: string) => Promise<void>;
}
/** Offline whole-home transaction. Explicit reimport stages existing data and preserves conflicts;
 * ordinary repeated initialization returns its original report without replacing active data. */
export class OriaCoreInstanceImport {
  private readonly sourceHome: string;
  private readonly journalPath: string;
  private readonly lockPath: string;
  private readonly spaceProbe: SpaceProbe;
  private readonly testHooks: InstanceImportTestHooks;
  constructor(
    private readonly instance: OriaCoreInstance,
    private readonly historyOptions: HistoryImportOptions,
    spaceProbeOrHooks: SpaceProbe | InstanceImportTestHooks = (target) => statfs(target),
    testHooks: InstanceImportTestHooks = {}
  ) {
    this.sourceHome = path.join(historyOptions.environment?.HOME ?? homedir(), '.hermes');
    this.journalPath = path.join(instance.controlDir, 'initialization-journal.json');
    this.lockPath = path.join(instance.controlDir, 'maintenance.lock');
    if (typeof spaceProbeOrHooks === 'function') {
      this.spaceProbe = spaceProbeOrHooks;
      this.testHooks = testHooks;
    } else {
      this.spaceProbe = (target) => statfs(target);
      this.testHooks = spaceProbeOrHooks;
    }
  }
  private async validate(source?: string): Promise<void> {
    const expected = resolveOriaCoreInstance({
      userDataPath: this.instance.userDataPath,
      environment: this.historyOptions.environment,
    });
    const recoveredName = path.basename(this.instance.home);
    if (
      this.instance.home !== expected.home &&
      !(path.dirname(this.instance.home) === expected.userDataPath && recoveredId(recoveredName))
    )
      fail('UNSAFE_PATH', { entry: 'instance-home' });
    for (const key of ['controlDir', 'backupDir', 'importStatePath'] as const)
      if (this.instance[key] !== expected[key]) fail('UNSAFE_PATH', { entry: 'user-data' });
    await directories(this.instance.home, 'instance-home', 'user-data');
    await directories(this.instance.controlDir, 'user-data', 'user-data');
    await directories(this.instance.backupDir, 'user-data', 'user-data');
    const resolvedHome = await resolveLoose(path.resolve(this.instance.home));
    const resolvedUserData = await resolveLoose(path.resolve(this.instance.userDataPath));
    if (!within(resolvedUserData, resolvedHome) || resolvedUserData === resolvedHome) {
      const native = await resolveLoose(path.resolve(this.sourceHome));
      if (
        within(resolvedHome, resolvedUserData) ||
        within(resolvedHome, native) ||
        within(native, resolvedHome)
      ) {
        fail('UNSAFE_PATH', { entry: 'instance-home' });
      }
    }
    if (source) {
      await directories(source, 'source-home', 'source-ancestor');
      // Nesting overlap is decided on resolved paths: ancestor symlinks must
      // neither create false overlaps nor hide real ones.
      const resolvedSource = await resolveLoose(path.resolve(source));
      if (
        [resolvedUserData, resolvedHome].some(
          (target) => within(resolvedSource, target) || within(target, resolvedSource)
        )
      )
        fail('UNSAFE_PATH', { entry: 'source-home' });
    }
  }
  async lock(): Promise<() => Promise<void>> {
    await this.validate();
    if (active.has(this.lockPath)) fail('INSTANCE_BUSY');
    active.add(this.lockPath);
    const token = randomUUID();
    try {
      await mkdir(this.instance.controlDir, { recursive: true, mode: 0o700 });
      const reclaimPath = `${this.lockPath}.reclaim`;
      // A crashed reclaimer is deliberately not stolen: its narrow critical section may
      // already have removed the old lock. Fail closed rather than unlink a new owner.
      if (await exists(reclaimPath)) fail('INSTANCE_BUSY');
      const acquire = async () => {
        await privateWrite(this.lockPath, JSON.stringify({ pid: process.pid, token }));
        return async () => {
          try {
            const owner = JSON.parse((await safeRead(this.lockPath, 4096)).toString());
            if (owner.token === token) await unlink(this.lockPath);
          } finally {
            active.delete(this.lockPath);
          }
        };
      };
      try {
        return await acquire();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      // Serialize dead-owner reclamation separately. Ordinary contenders can win the
      // new lock during this window, but O_EXCL then prevents our acquire overwriting it.
      try {
        await privateWrite(reclaimPath, JSON.stringify({ pid: process.pid, token }));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') fail('INSTANCE_BUSY');
        throw e;
      }
      try {
        let owner: { pid?: number };
        try {
          owner = JSON.parse((await safeRead(this.lockPath, 4096)).toString());
        } catch {
          fail('INSTANCE_BUSY');
        }
        if (!Number.isInteger(owner.pid) || owner.pid! <= 0) fail('INSTANCE_BUSY');
        try {
          process.kill(owner.pid!, 0);
          fail('INSTANCE_BUSY');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') fail('INSTANCE_BUSY');
        }
        await unlink(this.lockPath);
        try {
          return await acquire();
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') fail('INSTANCE_BUSY');
          throw e;
        }
      } finally {
        await unlink(reclaimPath);
      }
    } catch (e) {
      active.delete(this.lockPath);
      throw e;
    }
  }
  private stage(id: string): string {
    return path.join(this.instance.userDataPath, coreLayout.importStage + id);
  }
  private backup(id: string): string {
    return path.join(this.instance.backupDir, id);
  }
  private async readState(): Promise<InstanceImportReport | undefined> {
    const marker = await existingMarker(this.instance.home, 'initialized');
    if (!marker) return undefined;
    const report = JSON.parse(
      (await safeRead(marker, 1024 * 1024)).toString()
    ) as InstanceImportReport;
    if (
      report.formatVersion !== 1 ||
      !UUID.test(report.transactionId) ||
      !['fresh', 'import'].includes(report.mode)
    )
      fail('RECOVERY_REQUIRED');
    return report;
  }
  /**
   * K3.2: best-effort sweep of abandoned Oria staging directories. Only
   * `<userData>/.oria-core-import-<uuid>` names are ever removed — never the
   * instance home, control directory, backups, or anything else. A stage
   * is kept while an active journal exists at all, and kept while a stage
   * still carries a `.history-import.lock` whose pid is live (or unparseable):
   * a history child may outlive its parent. Everything else is stale.
   */
  private async cleanupStages(): Promise<void> {
    try {
      if (await exists(this.journalPath)) return;
      let names: string[];
      try {
        names = await readdir(this.instance.userDataPath);
      } catch {
        return;
      }
      for (const name of names) {
        if (
          ![coreLayout.importStage, previousLayout.importStage].some(
            (prefix) => name.startsWith(prefix) && UUID.test(name.slice(prefix.length))
          )
        )
          continue;
        const stage = path.join(this.instance.userDataPath, name);
        try {
          const info = await lstat(stage);
          if (!info.isDirectory() || info.isSymbolicLink()) continue;
          const lock = path.join(stage, '.history-import.lock');
          if (await exists(lock)) {
            let pid: number;
            try {
              const raw = (await safeRead(lock, 64)).toString().trim();
              if (!/^\d+$/.test(raw)) continue;
              pid = Number(raw);
            } catch {
              continue;
            }
            try {
              process.kill(pid, 0);
              continue;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue;
            }
          }
          await rm(stage, { recursive: true, force: true });
        } catch {
          /* Best-effort sweep: stale staging must never fail initialization. */
        }
      }
    } catch {
      /* Best-effort sweep: stale staging must never fail initialization. */
    }
  }
  private async recover(): Promise<void> {
    if (await exists(this.journalPath)) {
      const journal = JSON.parse(
        (await safeRead(this.journalPath, 1024 * 1024)).toString()
      ) as Journal;
      if (
        journal.version !== 1 ||
        !UUID.test(journal.id) ||
        !['copying', 'ready', 'activated'].includes(journal.phase) ||
        journal.report?.transactionId !== journal.id
      )
        fail('RECOVERY_REQUIRED');
      const current = await this.readState();
      if (current) {
        // Never restore a backup over an initialized (possibly newer) home.
        await atomicJSON(this.instance.importStatePath, current);
      } else if (journal.phase === 'activated') fail('RECOVERY_REQUIRED');
      else {
        const backup = this.backup(journal.id);
        await directories(backup, 'user-data', 'user-data');
        if (!(await exists(this.instance.home)) && (await exists(backup))) {
          await rename(backup, this.instance.home);
          await syncDir(this.instance.userDataPath);
        }
        // The abandoned stage is cleaned below once the journal is gone.
      }
      await unlink(this.journalPath);
      await syncDir(this.instance.controlDir);
    }
    await this.cleanupStages();
  }
  async status(): Promise<{
    initialized: boolean;
    busy: boolean;
    sourceAvailable: boolean;
    importCompleted?: boolean;
    error?: string;
  }> {
    let sourceAvailable = false;
    try {
      await this.validate();
    } catch {
      return { initialized: false, busy: false, sourceAvailable: false, error: 'UNSAFE_PATH' };
    }
    let release: (() => Promise<void>) | undefined;
    try {
      release = await this.lock();
      await this.recover();
      const state = await this.readState();
      try {
        await this.validate(this.sourceHome);
        sourceAvailable = await exists(this.sourceHome);
      } catch {
        /* Optional native source cannot block an independent target. */
      }
      return {
        initialized: !!state,
        importCompleted: state?.mode === 'import',
        busy: false,
        sourceAvailable,
      };
    } catch (e) {
      const code = e instanceof ImportFailure ? e.code : 'RECOVERY_REQUIRED';
      return {
        initialized: false,
        busy: code === 'INSTANCE_BUSY',
        sourceAvailable,
        ...(code === 'INSTANCE_BUSY' ? {} : { error: code }),
      };
    } finally {
      if (release) {
        try {
          await release();
        } catch {
          /* Keep any uncertain lock in place; never leak private paths from cleanup. */
        }
      }
    }
  }
  async initialize(
    mode: 'fresh' | 'import',
    selection: InstanceImportSelection = {},
    options: InstanceImportInitializeOptions = {}
  ): Promise<InstanceImportReport> {
    let release: (() => Promise<void>) | undefined;
    let phase: OriaCoreImportDiagnosticStage = 'unknown';
    let report: InstanceImportReport | undefined;
    try {
      phase = 'validate';
      if (mode !== 'fresh' && mode !== 'import') fail('INVALID_SELECTION');
      if (options.signal?.aborted) fail('CANCELLED');
      const source = selection.sourceHome ?? this.sourceHome;
      await this.validate(mode === 'import' ? source : undefined);
      phase = 'lock';
      release = await this.lock();
      phase = 'recover';
      await this.recover();
      const previous = await this.readState();
      if (previous && !(mode === 'import' && selection.reimport)) return previous;
      const id = randomUUID();
      const stage = this.stage(id);
      report = {
        formatVersion: 1,
        ...(selection.deferred ? { deferred: true } : {}),
        transactionId: id,
        mode,
        copiedFiles: 0,
        keptConflicts: 0,
        snapshotStartedAt: Date.now(),
        snapshotCompletedAt: 0,
        archivedFiles: 0,
        skippedTotal: 0,
        omittedCategories: [
          'runtime',
          'oauth',
          'executables-disabled',
          'unknown-files',
          'config-runtime-and-unsupported-fields',
          'profiles',
          'attachments',
        ],
      };
      // F-3: estimate and capacity-refuse BEFORE any destination mutation —
      // no journal entry and no stage tree on refusal.
      phase = 'space';
      const estimate = await this.estimate(mode, selection, source, previous, options.signal);
      if (options.signal?.aborted) fail('CANCELLED');
      const volume = await this.spaceProbe(this.instance.userDataPath);
      const availableBytes = volume.bavail * volume.bsize;
      const neededBytes = estimate.bytes + estimate.headroom;
      if (availableBytes < neededBytes)
        fail('INSUFFICIENT_SPACE', {
          space: {
            neededBytes,
            availableBytes,
            headroomBytes: estimate.headroom,
          },
        });
      if (options.signal?.aborted) fail('CANCELLED');
      let processedFiles = 0;
      let processedBytes = 0;
      let lastEmittedBytes = 0;
      const emit = () =>
        options.onProgress?.({
          processedFiles,
          totalFiles: estimate.files,
          processedBytes,
          totalBytes: estimate.copyBytes,
        });
      const run: CopyRun = {
        signal: options.signal,
        file: () => {
          processedFiles += 1;
          emit();
        },
        bytes: (delta) => {
          processedBytes += delta;
          // Byte ticks are throttled by count (never by wall clock); file
          // boundaries always emit so small imports stay observable.
          if (processedBytes - lastEmittedBytes >= 16 * CHUNK) {
            lastEmittedBytes = processedBytes;
            emit();
          }
        },
      };
      emit();
      const journal: Journal = {
        version: 1,
        homeName: path.basename(this.instance.home),
        id,
        phase: 'copying',
        report,
      };
      await atomicJSON(this.journalPath, journal);
      try {
        phase = 'copy';
        await mkdir(stage, { mode: 0o700 });
        if (previous) await this.copyTarget(stage, run);
        if (mode === 'import') {
          if (!(await exists(source))) fail('SOURCE_MISSING', { entry: 'source-home' });
          await this.copy(source, stage, selection, report, run);
          if (selection.history !== false && (await exists(path.join(source, 'state.db')))) {
            if (options.signal?.aborted) fail('CANCELLED');
            phase = 'history';
            report.history = await importHistory(source, stage, {
              ...this.historyOptions,
              ...(options.signal ? { signal: options.signal } : {}),
            });
          }
        }
        if (options.signal?.aborted) fail('CANCELLED');
        phase = 'commit';
        emit();
        report.snapshotCompletedAt = Date.now();
        await privateWrite(path.join(stage, coreMarkers.initialized), JSON.stringify(report));
        await syncTree(stage);
        journal.phase = 'ready';
        await atomicJSON(this.journalPath, journal);
        await mkdir(this.instance.backupDir, { recursive: true, mode: 0o700 });
        if (await exists(this.instance.home)) {
          await rename(this.instance.home, this.backup(id));
          await syncDir(this.instance.backupDir);
          await syncDir(this.instance.userDataPath);
        }
        await rename(stage, this.instance.home);
        await syncDir(this.instance.userDataPath);
        journal.phase = 'activated';
        await atomicJSON(this.journalPath, journal);
        await atomicJSON(this.instance.importStatePath, report);
        await unlink(this.journalPath);
        await syncDir(this.instance.controlDir);
        await this.cleanupStages();
        return report;
      } catch (error) {
        // Activation marker resolves failures after rename; never roll a committed home back.
        if ((await this.readState())?.transactionId === id) {
          phase = 'recover';
          await this.recover();
          return (await this.readState())!;
        }
        try {
          const backup = this.backup(id);
          if (!(await exists(this.instance.home)) && (await exists(backup))) {
            await rename(backup, this.instance.home);
            await syncDir(this.instance.userDataPath);
          }
          // Sweep abandoned stages only after the journal is gone: a helper
          // that outlived its import keeps its stage via `.history-import.lock`.
          await rm(this.journalPath, { force: true });
          await this.cleanupStages();
        } catch (rollbackError) {
          // A rollback failure is its own stage; the original cause stays secondary.
          throw toImportFailure(
            rollbackError,
            'rollback',
            report && {
              copiedFiles: report.copiedFiles,
              archivedFiles: report.archivedFiles,
              keptConflicts: report.keptConflicts,
            }
          );
        }
        throw error;
      }
    } catch (error) {
      // Only public error codes cross IPC; no file paths, parser snippets or credential values.
      // The sanitized diagnostic is additive: `code` mapping is unchanged.
      throw toImportFailure(
        error,
        phase,
        report && {
          copiedFiles: report.copiedFiles,
          archivedFiles: report.archivedFiles,
          keptConflicts: report.keptConflicts,
        }
      );
    } finally {
      if (release) {
        try {
          await release();
        } catch {
          /* Keep any uncertain lock in place; never leak private paths from cleanup. */
        }
      }
    }
  }
  /**
   * Pure accounting over the same trees copy()/copyTarget() will visit, plus the
   * history working allowance. Source walks follow contained links (same
   * visited/multiplicity rules as copy()); instance-home walks skip symlinks
   * like copyTarget(). Hostile or skippable entries are not failures here, and
   * walks stop at MAX_PATH_DEPTH so copy can still emit SIZE_LIMIT. Real
   * validation stays in the copy phase (`stage: 'copy'`). Apparent sizes count,
   * so sparse-file bombs are refused by the space check before anything is written.
   * Honors AbortSignal so an uncapped tree can be cancelled mid-walk.
   */
  private async estimate(
    mode: 'fresh' | 'import',
    selection: InstanceImportSelection,
    source: string,
    previous: InstanceImportReport | undefined,
    signal?: AbortSignal
  ): Promise<{ files: number; copyBytes: number; bytes: number; headroom: number }> {
    const check = async (relative = ''): Promise<void> => {
      if (signal?.aborted) fail('CANCELLED');
      await this.testHooks.afterEstimateVisit?.(relative);
      if (signal?.aborted) fail('CANCELLED');
    };
    await check();
    let files = 0;
    let bytes = 0;
    let allowance = 0;
    // Instance-home accounting matches copyTarget(): do not follow symlinks.
    const walkInstance = async (root: string, relative: string): Promise<void> => {
      await check(relative);
      if (relative.split(path.sep).length > MAX_PATH_DEPTH) return;
      let info;
      try {
        info = await lstat(path.join(root, relative));
      } catch {
        return;
      }
      if (info.isSymbolicLink()) return;
      if (info.isDirectory()) {
        let children: string[];
        try {
          children = await readdir(path.join(root, relative));
        } catch {
          return;
        }
        for (const child of children.sort()) await walkInstance(root, path.join(relative, child));
        return;
      }
      if (!info.isFile() || info.nlink !== 1) return;
      files += 1;
      bytes += info.size;
    };
    // Source accounting follows the same contained-link rules as copy(), so
    // F-3's capacity check authorizes the bytes that will actually be written.
    const walkSource = async (): Promise<void> => {
      let root: string;
      try {
        root = await realpath(source);
      } catch {
        return;
      }
      const visited = new Set<string>();
      const identity = (info: { dev: number; ino: number }): string => `${info.dev}:${info.ino}`;
      try {
        const rootInfo = await lstat(root);
        visited.add(identity(rootInfo));
      } catch {
        return;
      }
      const collect = async (
        relative: string,
        from: string = path.join(source, relative)
      ): Promise<void> => {
        await check(relative);
        if (relative.split(path.sep).length > MAX_PATH_DEPTH) return;
        let info;
        try {
          info = await lstat(from);
        } catch {
          return;
        }
        if (info.isSymbolicLink()) {
          let resolved: string;
          try {
            resolved = await realpath(from);
          } catch {
            return;
          }
          if (!within(root, resolved)) return;
          let target;
          try {
            target = await lstat(resolved);
          } catch {
            return;
          }
          if (target.isSymbolicLink()) return;
          if (target.isDirectory()) {
            if (visited.has(identity(target))) return;
            visited.add(identity(target));
          } else if (target.isFile()) {
            if (target.nlink !== 1) return;
          } else return;
          from = resolved;
          info = target;
        }
        if (info.isDirectory()) {
          if (!info.isSymbolicLink()) visited.add(identity(info));
          let children: string[];
          try {
            children = await readdir(from);
          } catch {
            return;
          }
          for (const child of children.sort())
            await collect(path.join(relative, child), path.join(from, child));
          return;
        }
        if (!info.isFile() || info.nlink !== 1) return;
        files += 1;
        bytes += info.size;
      };
      if (selection.memories !== false)
        for (const name of ['SOUL.md', 'MEMORY.md', 'USER.md']) await collect(name);
      if (selection.config !== false) await collect('config.yaml');
      if (selection.memories !== false) await collect('memories');
      if (selection.extensions) await collect('config.yaml');
      if (selection.credentials) for (const name of ['.env', 'auth.json']) await collect(name);
      for (const name of ['skills', 'plugins', 'hooks', 'scripts', 'cron'])
        if (
          (name === 'cron' && selection.cron !== false) ||
          (name !== 'cron' && selection.extensions)
        )
          await collect(name);
    };
    if (previous) {
      // Same skip list as copyTarget(); conflicts merely overcount (safe direction).
      let names: string[] = [];
      try {
        names = await readdir(this.instance.home);
      } catch {
        names = [];
      }
      for (const name of names.sort())
        if (
          ![
            ...markerCandidates('initialized'),
            ...markerCandidates('compatibility'),
            'gateway.pid',
            'gateway.lock',
            'gateway_state.json',
            'logs',
            'cache',
          ].includes(name) &&
          !name.startsWith('.history-import')
        )
          await walkInstance(this.instance.home, name);
    }
    if (mode === 'import') {
      // Mirrors copy()'s selection walk, including contained-link resolution.
      await walkSource();
      // History working allowance: raw snapshot + merged copy + retained pre-merge
      // target backup (the Python snapshot gate covers its own 2x with the same
      // headroom formula). Counted only when the helper will actually run; the
      // allowance is capacity policy, not copy progress.
      if (selection.history !== false) {
        try {
          const database = await lstat(path.join(source, 'state.db'));
          if (database.isFile()) allowance += 2 * database.size;
        } catch {
          /* No source database: no history allowance. */
        }
        if (previous) {
          try {
            const target = await lstat(path.join(this.instance.home, 'state.db'));
            if (target.isFile()) allowance += target.size;
          } catch {
            /* No target database: nothing to retain as a pre-merge backup. */
          }
        }
      }
    }
    await check();
    return {
      files,
      copyBytes: bytes,
      bytes: bytes + allowance,
      headroom: Math.max(Math.ceil((bytes + allowance) / 10), SPACE_HEADROOM_FLOOR),
    };
  }
  /** Top-level slots the copy helper would visit that exist in the source. */
  private async anySelectedEntry(
    source: string,
    selection: InstanceImportSelection
  ): Promise<boolean> {
    const names = new Set<string>();
    if (selection.memories !== false)
      for (const name of ['SOUL.md', 'MEMORY.md', 'USER.md', 'memories']) names.add(name);
    if (selection.config !== false) names.add('config.yaml');
    if (selection.credentials) for (const name of ['.env', 'auth.json']) names.add(name);
    if (selection.extensions)
      for (const name of ['config.yaml', 'skills', 'plugins', 'hooks', 'scripts']) names.add(name);
    if (selection.cron !== false) names.add('cron');
    for (const name of names) if (await exists(path.join(source, name))) return true;
    return false;
  }
  /** Map a helper failure onto the importer's public code + sanitized draft. */
  private failFromCopyError(error: ImportCopyError): never {
    fail(error.code, {
      reason: DIAGNOSTIC_REASONS.has(error.reason) ? error.reason : 'IMPORT_FAILED',
      entry: error.entry.split(/[\\/]/)[0] ?? '',
      ...(error.errno ? { errno: error.errno } : {}),
      ...(error.helperExit ? { helperExit: error.helperExit } : {}),
    });
  }
  private applyCopyResult(report: InstanceImportReport, result: ImportCopyResult): void {
    report.copiedFiles = result.copiedFiles;
    report.archivedFiles = result.archivedFiles;
    report.keptConflicts = result.keptConflicts;
    report.skippedTotal = result.skippedTotal;
    if (result.skipped.length) report.skipped = result.skipped;
    if (result.largeFiles.length) report.largeFiles = result.largeFiles;
    if (result.largeFilesTotal) report.largeFilesTotal = result.largeFilesTotal;
  }
  /**
   * Reimport staging of the existing instance home through the dir-fd helper
   * (the home itself must be a real directory; its symlinks are never followed).
   * Counts stay out of the import report. Sidecars and stray history-import
   * names keep their INSTANCE_BUSY refusals.
   */
  private async copyTarget(stage: string, run: CopyRun): Promise<void> {
    try {
      await runImportCopy(
        {
          command: 'copyTarget',
          testSeams: [
            ...(this.testHooks.beforePinRoot ? ['beforePinRoot'] : []),
            ...(this.testHooks.beforePinStage ? ['beforePinStage'] : []),
          ],
          source: this.instance.home,
          stage,
          maxDatabaseBytes: this.historyOptions.maxSourceBytes ?? 10 * 1024 ** 3,
        },
        {
          paths: this.historyOptions.paths,
          ...(this.historyOptions.environment
            ? { environment: this.historyOptions.environment }
            : {}),
          ...(run.signal ? { signal: run.signal } : {}),
          hooks: this.testHooks,
          onFile: () => run.file(),
          onBytes: (delta) => run.bytes(delta),
        }
      );
    } catch (error) {
      if (error instanceof ImportCopyError) this.failFromCopyError(error);
      throw error;
    }
  }
  /**
   * Source copy via the bundled dir-fd helper (import-copy.py): the import root
   * is pinned with an O_NOFOLLOW/O_DIRECTORY fd and every component is opened
   * through openat() with O_NOFOLLOW, so an ancestor swapped for a symlink can
   * never redirect a read outside the pinned root (the pre-#74 pathname walk
   * closed that window only between checks; see
   * docs/oria-core/oria-core-instance-import.md). Symlink policy is exactly #74
   * (in-root links followed under the link's name, outside/broken/loop links
   * and special files skipped with tokens, hard links and leaf-slot
   * directories UNSAFE_PATH) and streaming/two-pass hashing/progress/cancel
   * semantics are exactly #75. Absent top-level slots are exact no-ops, so an
   * empty selection never starts the helper.
   */
  private async copy(
    source: string,
    stage: string,
    selection: InstanceImportSelection,
    report: InstanceImportReport,
    run: CopyRun
  ): Promise<void> {
    if (!(await this.anySelectedEntry(source, selection))) return;
    try {
      const result = await runImportCopy(
        {
          command: 'copy',
          source,
          stage,
          selection: {
            memories: selection.memories !== false,
            config: selection.config !== false,
            cron: selection.cron !== false,
            credentials: !!selection.credentials,
            extensions: !!selection.extensions,
          },
          testSeams: [
            ...(this.testHooks.beforePinRoot ? ['beforePinRoot'] : []),
            ...(this.testHooks.beforePinStage ? ['beforePinStage'] : []),
            ...(this.testHooks.afterSymlinkResolve ? ['afterSymlinkResolve'] : []),
            ...(this.testHooks.afterDirectoryVerified ? ['afterDirectoryVerified'] : []),
          ],
        },
        {
          paths: this.historyOptions.paths,
          ...(this.historyOptions.environment
            ? { environment: this.historyOptions.environment }
            : {}),
          ...(run.signal ? { signal: run.signal } : {}),
          transform: (kind, input) => {
            switch (kind) {
              case 'config':
                return sanitizeConfig(input);
              case 'archive':
                return sanitizeArchive(input);
              case 'env':
                return sanitizeEnv(input);
              case 'auth':
                return sanitizeAuth(input);
              default:
                return fail('INVALID_SELECTION');
            }
          },
          hooks: this.testHooks,
          onFile: () => run.file(),
          onBytes: (delta) => run.bytes(delta),
        }
      );
      this.applyCopyResult(report, result);
    } catch (error) {
      if (error instanceof ImportCopyError) {
        // Partial counts land in the report before the failure, so the
        // sanitized diagnostic keeps the exact copiedFiles/... subset.
        this.applyCopyResult(report, error.result);
        this.failFromCopyError(error);
      }
      throw error;
    }
  }
}
