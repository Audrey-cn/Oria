import { setTimeout, clearTimeout } from 'node:timers';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import pythonSource from './import-copy.py?raw';
import { resolveNewCCOriaCoreInstance } from './instance';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import type { OriaCoreRuntimePaths } from './types';
import type {
  OriaCoreImportSkippedEntry,
  OriaCoreImportSkippedReason,
} from '../../shared/oria-initialization';

/** Wire request line; absolute paths stay on stdin, never on stdout. */
export interface ImportCopyRequest {
  command: 'copy' | 'copyTarget';
  source: string;
  stage: string;
  selection?: {
    memories?: boolean;
    config?: boolean;
    cron?: boolean;
    credentials?: boolean;
    extensions?: boolean;
  };
  /** Test-only walk seams to enable (names of provided hooks). */
  testSeams?: string[];
  /** Streaming DB quota for state.db / history-import-backups/<32hex>.db. */
  maxDatabaseBytes?: number;
}

export interface ImportCopyResult {
  copiedFiles: number;
  archivedFiles: number;
  keptConflicts: number;
  skipped: OriaCoreImportSkippedEntry[];
  skippedTotal: number;
  largeFiles: Array<{ entry: string; bytes: number }>;
  largeFilesTotal: number;
}

/** Helper outcome with tokens only: no paths, messages, or raw OS text. */
export class ImportCopyError extends Error {
  constructor(
    readonly code: string,
    readonly reason: string,
    readonly entry: string,
    readonly result: ImportCopyResult,
    readonly errno?: string,
    readonly helperExit?: { code: number | null; signal: string | null }
  ) {
    super(code);
    this.name = 'ImportCopyError';
  }
}

export interface ImportCopyOptions {
  paths: Pick<OriaCoreRuntimePaths, 'pythonExecutable' | 'sourceRoot'>;
  environment?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Sanitize one buffered slot; throws on parse failure (mapped to tokens). */
  transform?: (kind: string, input: string) => string;
  /** Test-only walk seams, keyed by hook name. */
  hooks?: {
    beforePinRoot?: () => Promise<void>;
    beforePinStage?: () => Promise<void>;
    afterSymlinkResolve?: () => Promise<void>;
    afterDirectoryVerified?: () => Promise<void>;
  };
  onFile?: () => void;
  onBytes?: (delta: number) => void;
}

const CODES = new Set([
  'UNSAFE_PATH',
  'SOURCE_CHANGED',
  'SIZE_LIMIT',
  'INSTANCE_BUSY',
  'CANCELLED',
  'SOURCE_MISSING',
  'IMPORT_FAILED',
]);
const REASONS = new Set([...CODES, 'CONFIG_PARSE', 'IO_ERROR', 'INVALID_SELECTION']);
const SKIP_REASONS = new Set<OriaCoreImportSkippedReason>([
  'SYMLINK_OUTSIDE_ROOT',
  'SYMLINK_BROKEN',
  'SYMLINK_LOOP',
  'SPECIAL_FILE',
]);
const ERRNO_TOKEN = /^E[A-Z0-9]{1,15}$/;

function countToken(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}
function codeToken(value: unknown, fallback: string): string {
  return typeof value === 'string' && CODES.has(value) ? value : fallback;
}
function reasonToken(value: unknown, fallback: string): string {
  return typeof value === 'string' && REASONS.has(value) ? value : fallback;
}
/** POSIX-relative single path only: no absolutes, no traversal, no separators tricks. */
function relativeToken(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 512) return '';
  const segments = value.split('/');
  if (
    segments.some(
      (segment) => !segment || segment === '.' || segment === '..' || /[\\\0]/.test(segment)
    )
  )
    return '';
  return segments.join('/');
}
function emptyResult(): ImportCopyResult {
  return {
    copiedFiles: 0,
    archivedFiles: 0,
    keptConflicts: 0,
    skipped: [],
    skippedTotal: 0,
    largeFiles: [],
    largeFilesTotal: 0,
  };
}
/** Defensive parse: only tokens and counts cross back into the importer. */
function parseResult(payload: unknown): ImportCopyResult {
  const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const counts = object(object(payload).counts);
  const result: ImportCopyResult = {
    copiedFiles: countToken(counts.copiedFiles),
    archivedFiles: countToken(counts.archivedFiles),
    keptConflicts: countToken(counts.keptConflicts),
    skipped: [],
    skippedTotal: countToken(object(payload).skippedTotal ?? counts.skippedTotal),
    largeFiles: [],
    largeFilesTotal: countToken(object(payload).largeFilesTotal ?? counts.largeFilesTotal),
  };
  const skipped = object(payload).skipped;
  if (Array.isArray(skipped))
    for (const raw of skipped.slice(0, 100)) {
      const entry = object(raw);
      const entryPath = relativeToken(entry.path);
      const reason = entry.reason;
      if (
        entryPath &&
        typeof reason === 'string' &&
        SKIP_REASONS.has(reason as OriaCoreImportSkippedReason)
      )
        result.skipped.push({ path: entryPath, reason: reason as OriaCoreImportSkippedReason });
    }
  const largeFiles = object(payload).largeFiles;
  if (Array.isArray(largeFiles))
    for (const raw of largeFiles.slice(0, 16)) {
      const entry = object(raw);
      const entryPath = relativeToken(entry.entry);
      if (entryPath) result.largeFiles.push({ entry: entryPath, bytes: countToken(entry.bytes) });
    }
  return result;
}

/**
 * Offline tree copy with a directory-fd walk (see import-copy.py). Interactive
 * NDJSON protocol: the helper emits progress/seam/transform events and one
 * terminal result; results settle only after the child closes, so no helper is
 * ever alive when the caller rolls back or sweeps staging directories.
 */
export async function runImportCopy(
  request: ImportCopyRequest,
  options: ImportCopyOptions
): Promise<ImportCopyResult> {
  const empty = emptyResult();
  const cancelled = () => new ImportCopyError('CANCELLED', 'CANCELLED', '', empty);
  if (options.signal?.aborted) throw cancelled();
  let launchHome: string | undefined;
  try {
    // Never trust inherited TMPDIR or the real instance: scratch space lives in
    // a private launch home that is removed afterwards (history-import parity).
    await mkdir(path.dirname(request.stage), { recursive: true, mode: 0o700 });
    launchHome = await mkdtemp(path.join(path.dirname(request.stage), '.import-copy-launch-'));
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: launchHome, environment: {} });
    const environment = sanitizeOriaCorePythonEnvironment(
      options.environment ?? process.env,
      instance
    );
    const workerPath = path.join(launchHome, 'import-copy.py');
    await writeFile(workerPath, pythonSource, { mode: 0o600, flag: 'wx' });
    return await new Promise<ImportCopyResult>((resolve, reject) => {
      const child = spawn(options.paths.pythonExecutable, ['-I', '-B', workerPath], {
        cwd: launchHome,
        env: environment,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let terminal: Record<string, unknown> | undefined;
      let interrupted = false;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const write = (command: Record<string, unknown>) => {
        try {
          child.stdin.write(`${JSON.stringify(command)}\n`);
        } catch {
          /* EPIPE is reported by close below. */
        }
      };
      const abort = () => {
        if (interrupted) return;
        interrupted = true;
        write({ cmd: 'abort' });
        child.kill('SIGTERM');
        forceTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
        forceTimer.unref();
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      child.stdin.on('error', () => {
        /* EPIPE is reported by close below. */
      });
      child.stdout.setEncoding('utf8');
      let buffer = '';
      let queue: Promise<void> = Promise.resolve();
      const handle = (line: string) => {
        queue = queue.then(async () => {
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(line) as Record<string, unknown>;
          } catch {
            abort();
            return;
          }
          if (event.event === 'progress') {
            if (typeof event.files === 'number') options.onFile?.();
            if (typeof event.bytes === 'number') options.onBytes?.(countToken(event.bytes));
            return;
          }
          if (event.event === 'seam') {
            const name = event.name;
            const hook =
              name === 'beforePinRoot' ||
              name === 'beforePinStage' ||
              name === 'afterSymlinkResolve' ||
              name === 'afterDirectoryVerified'
                ? options.hooks?.[name]
                : undefined;
            if (hook) await hook();
            if (options.signal?.aborted) abort();
            else write({ cmd: 'continue' });
            return;
          }
          if (event.event === 'transform') {
            const id = event.id;
            const kind = typeof event.kind === 'string' ? event.kind : '';
            try {
              if (!options.transform) throw new Error('no transform handler');
              const raw = Buffer.from(
                typeof event.data === 'string' ? event.data : '',
                'base64'
              ).toString('utf8');
              const data = options.transform(kind, raw);
              write({
                cmd: 'transform-result',
                id,
                ok: true,
                data: Buffer.from(data, 'utf8').toString('base64'),
              });
            } catch (error) {
              // Token mapping only: ImportFailure carries code + draft.reason;
              // anything else is a plain IMPORT_FAILED like toImportFailure.
              const code = (error as { code?: unknown }).code;
              const draft = (error as { draft?: { reason?: unknown } }).draft;
              write({
                cmd: 'transform-result',
                id,
                ok: false,
                code: codeToken(code, 'IMPORT_FAILED'),
                reason: reasonToken(draft?.reason ?? code, 'IMPORT_FAILED'),
              });
            }
            return;
          }
          if (event.event === 'result') terminal = event;
        });
      };
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.trim()) handle(line);
          index = buffer.indexOf('\n');
        }
      });
      // Core warnings can contain paths. Drain them, never expose them.
      child.stderr.resume();
      const cleanup = () => {
        if (forceTimer) clearTimeout(forceTimer);
        options.signal?.removeEventListener('abort', abort);
      };
      child.once('error', () => {
        cleanup();
        reject(new ImportCopyError('IMPORT_FAILED', 'IMPORT_FAILED', '', empty));
      });
      child.once('close', (code, signal) => {
        cleanup();
        void queue.then(() => {
          const helperExit = { code, signal: signal as string | null };
          if (terminal?.ok === true) {
            resolve(parseResult(terminal));
            return;
          }
          if (terminal) {
            const result = parseResult(terminal);
            reject(
              new ImportCopyError(
                codeToken(terminal.code, 'IMPORT_FAILED'),
                reasonToken(terminal.reason, 'IMPORT_FAILED'),
                (terminal.entry as string) ?? '',
                result,
                typeof terminal.errno === 'string' && ERRNO_TOKEN.test(terminal.errno)
                  ? terminal.errno
                  : undefined
              )
            );
            return;
          }
          // A helper that dies before its result is a crash; a user abort is
          // always CANCELLED. Structured results carry no helperExit.
          reject(
            new ImportCopyError(
              options.signal?.aborted ? 'CANCELLED' : 'IMPORT_FAILED',
              options.signal?.aborted ? 'CANCELLED' : 'IMPORT_FAILED',
              '',
              empty,
              undefined,
              helperExit
            )
          );
        });
      });
      write({
        command: request.command,
        source: request.source,
        stage: request.stage,
        ...(request.selection ? { selection: request.selection } : {}),
        ...(request.testSeams?.length ? { testSeams: request.testSeams } : {}),
        ...(request.maxDatabaseBytes !== undefined
          ? { maxDatabaseBytes: request.maxDatabaseBytes }
          : {}),
      });
    });
  } catch (error) {
    if (error instanceof ImportCopyError) throw error;
    throw new ImportCopyError('IMPORT_FAILED', 'IO_ERROR', '', empty);
  } finally {
    if (launchHome) await rm(launchHome, { recursive: true, force: true }).catch(() => undefined);
  }
}
