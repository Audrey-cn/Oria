import { setTimeout, clearTimeout } from 'node:timers';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import pythonSource from './history-import.py?raw';
import upgradeSource from './instance-upgrade.py?raw';
import { resolveNewCCOriaCoreInstance } from './instance';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import type { OriaCoreRuntimePaths } from './types';

export interface HistoryImportReport {
  formatVersion: 1;
  transactionId: string;
  sourceFingerprint: string;
  snapshotStartedAt: number;
  snapshotCompletedAt: number;
  sourceSchema: number;
  targetSchemaBefore: number;
  targetSchema: number;
  importedSessions: number;
  importedMessages: number;
  skippedSessions: number;
  conflictSessions: number;
  retiredSessions: number;
  detachedParents: number;
  renamedTitles: number;
  omittedCategories: string[];
  completeness: 'history' | 'partial';
  cleanupWarnings: Array<'staleStagingDirectory' | 'staleImportLock'>;
  /** Relative to instanceHome. Contains private history; never log its contents. */
  backupRelativePath: string | null;
}

export type HistoryImportErrorCode =
  | 'UNSAFE_PATH'
  | 'SOURCE_MISSING'
  | 'SOURCE_BUSY'
  | 'INSTANCE_BUSY'
  | 'DOWNGRADE_BLOCKED'
  | 'RECOVERY_REQUIRED'
  | 'UNSUPPORTED_SCHEMA'
  | 'INVALID_DATABASE'
  | 'INVALID_HISTORY'
  | 'SIZE_LIMIT'
  /** A session exceeds the upstream SessionDB per-session import cap (5 MiB / 10,000 messages). */
  | 'SESSION_LIMIT'
  | 'INSUFFICIENT_SPACE'
  | 'IO_ERROR'
  | 'CANCELLED'
  | 'IMPORT_FAILED'
  | 'COMMIT_UNCERTAIN'
  | 'IMPORT_INTERRUPTED';

export class HistoryImportError extends Error {
  constructor(
    readonly code: HistoryImportErrorCode,
    message: string,
    /** Sanitized child outcome for diagnostics; exit code and signal name only. */
    readonly helperExit?: { code: number | null; signal: string | null }
  ) {
    super(message);
    this.name = 'HistoryImportError';
  }
}

export interface HistoryImportOptions {
  /** Use resolveOriaCoreRuntimePaths; never locate/launch the native Hermes executable. */
  paths: Pick<OriaCoreRuntimePaths, 'pythonExecutable' | 'sourceRoot'>;
  environment?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Cooperative timeout. If activation already committed, the successful report wins. */
  timeoutMs?: number;
  /** Internal offline maintenance protocol; caller holds the stage 2 lock. */
  maintenance?: Record<string, unknown>;
  snapshotAttempts?: number;
  maxSourceBytes?: number;
}

/** Deepest-existing-prefix realpath: resolve what exists, keep the absent tail. */
async function resolveLooseHome(target: string): Promise<string> {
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
 * K2: each home's leaf must be a real directory, never a symlink; ancestors
 * may be symlinks (macOS /var, /tmp and mktemp -d chains are legitimate).
 * Nesting is decided on resolved paths so ancestor symlinks can neither fake
 * nor hide an overlap.
 */
async function validateHomes(sourceHome: string, instanceHome: string): Promise<void> {
  if (!path.isAbsolute(sourceHome) || !path.isAbsolute(instanceHome)) {
    throw new HistoryImportError('UNSAFE_PATH', 'History import requires absolute home paths.');
  }
  const source = path.resolve(sourceHome);
  const instance = path.resolve(instanceHome);
  for (const home of [source, instance]) {
    try {
      const info = await lstat(home);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new HistoryImportError(
          'UNSAFE_PATH',
          'Home paths must be directories without symlinks.'
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const resolvedSource = await resolveLooseHome(source);
  const resolvedInstance = await resolveLooseHome(instance);
  const nested = (a: string, b: string) => {
    const relative = path.relative(a, b);
    return (
      relative === '' ||
      (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
    );
  };
  if (nested(resolvedSource, resolvedInstance) || nested(resolvedInstance, resolvedSource)) {
    throw new HistoryImportError(
      'UNSAFE_PATH',
      'Source and instance homes must be separate, non-nested directories.'
    );
  }
}

/**
 * Offline DB-only merge for the stage 2 gate (one selected home/profile per call).
 * Caller must hold its instance maintenance lock and stop ALL target connections.
 * Source is file-copied and never opened by SQLite. Unknown capabilities fail closed.
 * A staged target is validated then atomically published; pre-import backup is retained.
 * Does not mark stage 2 complete, start Oria Core, copy config, or restore channel ownership.
 */
export async function importHistory(
  sourceHome: string,
  instanceHome: string,
  options: HistoryImportOptions
): Promise<HistoryImportReport> {
  const cancelled = () =>
    new HistoryImportError('CANCELLED', 'History import cancelled before activation.');
  if (options.signal?.aborted) throw cancelled();
  const attempts = options.snapshotAttempts ?? 3;
  const maxBytes = options.maxSourceBytes ?? 10 * 1024 ** 3;
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  if (
    !Number.isInteger(attempts) ||
    attempts < 1 ||
    attempts > 10 ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  ) {
    throw new HistoryImportError('SIZE_LIMIT', 'Invalid history import limits.');
  }
  let launchHome: string | undefined;
  try {
    await validateHomes(sourceHome, instanceHome);
    if (options.signal?.aborted) throw cancelled();
    // Never trust inherited TMPDIR (it can point at the native source).
    await mkdir(path.dirname(instanceHome), { recursive: true, mode: 0o700 });
    launchHome = await mkdtemp(path.join(path.dirname(instanceHome), '.history-launch-'));
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: launchHome, environment: {} });
    const environment = sanitizeOriaCorePythonEnvironment(
      options.environment ?? process.env,
      instance
    );
    const bootstrap = [
      'import sys',
      'sys.path.insert(0, sys.argv[1])',
      `exec(compile(${JSON.stringify(options.maintenance ? pythonSource.replace("if __name__ == '__main__':\n    main()", '') + upgradeSource : pythonSource)}, '<newcc-history-import>', 'exec'))`,
    ].join('\n');
    // The embedded maintenance worker exceeds Windows' process command-line
    // limit. Keep it in the isolated launch directory, with inputs on stdin.
    const workerPath = path.join(launchHome, 'history-worker.py');
    await writeFile(workerPath, bootstrap, { mode: 0o600, flag: 'wx' });
    if (options.signal?.aborted) throw cancelled();
    return await new Promise<HistoryImportReport>((resolve, reject) => {
      const child = spawn(
        options.paths.pythonExecutable,
        ['-I', '-B', workerPath, options.paths.sourceRoot],
        {
          cwd: options.paths.sourceRoot,
          env: environment,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        }
      );
      let stdout = '';
      let interrupted = false;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const abort = () => {
        if (interrupted) return;
        interrupted = true;
        child.kill('SIGTERM');
        forceTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
        forceTimer.unref();
      };
      const timer = setTimeout(abort, timeoutMs);
      timer.unref();
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (data: string) => {
        if (stdout.length + data.length > 1024 * 1024) abort();
        else stdout += data;
      });
      // Core warnings can contain paths. Drain them, never expose them in reports/errors.
      child.stderr.resume();
      child.stdin.on('error', () => {
        /* EPIPE is reported by close/error below. */
      });
      child.stdin.end(
        JSON.stringify({
          ...options.maintenance,
          sourceHome,
          instanceHome,
          snapshotAttempts: attempts,
          maxSourceBytes: maxBytes,
        })
      );
      const cleanup = () => {
        clearTimeout(timer);
        if (forceTimer) clearTimeout(forceTimer);
        options.signal?.removeEventListener('abort', abort);
      };
      child.once('error', () => {
        cleanup();
        reject(
          new HistoryImportError('IMPORT_FAILED', 'Unable to start the bundled history importer.')
        );
      });
      child.once('close', (code, signal) => {
        cleanup();
        const helperExit = { code, signal: signal as string | null };
        try {
          const result = JSON.parse(stdout) as {
            ok: boolean;
            report: HistoryImportReport;
            code: HistoryImportErrorCode;
            message: string;
          };
          if (code === 0 && result.ok && result.report?.formatVersion === 1) {
            resolve(result.report);
          } else if (
            code === 0 &&
            result.ok === false &&
            typeof result.code === 'string' &&
            typeof result.message === 'string'
          ) {
            reject(new HistoryImportError(result.code, result.message, helperExit));
          } else {
            throw new Error('Invalid helper response');
          }
        } catch {
          // A helper that dies during a user cancel is CANCELLED, not a mystery
          // interruption; timeout interruptions keep IMPORT_INTERRUPTED.
          const cancelledByUser = options.signal?.aborted === true;
          reject(
            new HistoryImportError(
              cancelledByUser ? 'CANCELLED' : interrupted ? 'IMPORT_INTERRUPTED' : 'IMPORT_FAILED',
              cancelledByUser
                ? 'History import cancelled before activation.'
                : interrupted
                  ? 'History importer was interrupted. Inspect the target and stale import lock before retrying; activation may have completed.'
                  : 'Bundled history importer failed to return a valid report.',
              helperExit
            )
          );
        }
      });
    });
  } catch (error) {
    if (error instanceof HistoryImportError) throw error;
    throw new HistoryImportError(
      'IO_ERROR',
      'Unable to prepare history import. Check directory access and free space.'
    );
  } finally {
    // Cleanup failure must not turn a committed import into a false failure.
    if (launchHome) await rm(launchHome, { recursive: true, force: true }).catch(() => undefined);
  }
}
