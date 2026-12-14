import { existingMarker } from './instance-layout';
import { setTimeout, clearTimeout } from 'node:timers';
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import pythonSource from './quiesce-instance-db.py?raw';
import { resolveOriaCoreInstance } from './instance';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import { sanitizeImportDiagnostic } from './instance-import';
import type { OriaCoreRuntimePaths } from './types';
import type { OriaCoreImportDiagnostic } from '../../shared/oria-initialization';

const CODES = new Set(['INSTANCE_BUSY', 'INVALID_DATABASE', 'UNSAFE_PATH', 'CANCELLED']);

/** Tokens-only quiesce failure; describeFailure() keeps error.diagnostic. */
export class QuiesceInstanceDbError extends Error {
  readonly diagnostic: OriaCoreImportDiagnostic;
  constructor(
    readonly code: 'INSTANCE_BUSY' | 'INVALID_DATABASE' | 'UNSAFE_PATH' | 'CANCELLED',
    entry: string,
    readonly helperExit?: { code: number | null; signal: string | null }
  ) {
    super('QuiesceInstanceDbError');
    this.name = 'QuiesceInstanceDbError';
    this.diagnostic = sanitizeImportDiagnostic({
      stage: 'stop',
      reason: code,
      entry,
      ...(helperExit ? { helperExit } : {}),
    });
  }
}

export interface QuiesceInstanceDbOptions {
  paths: Pick<OriaCoreRuntimePaths, 'pythonExecutable' | 'sourceRoot'>;
  environment?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Overall helper deadline, clamped 500–60000 ms (default 5000). */
  deadlineMs?: number;
  /** Per-attempt SQLite busy timeout, clamped 50–5000 ms (default 250). */
  busyTimeoutMs?: number;
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

/**
 * Quiesce the existing instance state.db between stopRuntime() and a reimport's
 * copyTarget (closeout M1). A reader-last close order or an abrupt exit can
 * leave state.db-wal / state.db-shm / state.db-journal behind; copyTarget's
 * fail-closed sidecar check then rejects the reimport with INSTANCE_BUSY even
 * though the instance we stopped is gone. The embedded helper proves
 * exclusivity (BEGIN EXCLUSIVE actually obtained and ended), checkpoints and
 * truncates the WAL, and lets SQLite finish its own recovery until the sidecars
 * are gone — it never unlinks them by hand and never creates or migrates the
 * database. Hard-linked DB/WAL/SHM/journal files are rejected with UNSAFE_PATH
 * before any SQLite connection so a checkpoint cannot mutate an outside name. On SQLITE_BUSY/LOCKED, timeout, unprovable exclusivity, identity
 * change or any unexpected error it fails closed (INSTANCE_BUSY, or the more
 * specific INVALID_DATABASE / UNSAFE_PATH token) and leaves data in place.
 *
 * Applicability mirrors the exact copyTarget precondition: a reimport whose
 * instance home already carries an initialization marker and a state.db.
 * Everything else returns without spawning (first imports into junk homes are
 * unaffected), and copyTarget's sidecar check stays the fail-closed last line
 * of defense.
 */
export async function quiesceInstanceDb(
  instanceHome: string,
  options: QuiesceInstanceDbOptions
): Promise<void> {
  const db = path.join(instanceHome, 'state.db');
  try {
    if (!(await existingMarker(instanceHome, 'initialized'))) return;
    const info = await lstat(db);
    // Hard links (nlink != 1) must fail closed before the helper can open
    // SQLite; a checkpoint would truncate the file through its other name.
    if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1)
      throw new QuiesceInstanceDbError('UNSAFE_PATH', 'state.db');
    for (const sidecar of ['state.db-wal', 'state.db-shm', 'state.db-journal'] as const) {
      try {
        const side = await lstat(path.join(instanceHome, sidecar));
        if (side.isSymbolicLink() || !side.isFile() || side.nlink !== 1)
          throw new QuiesceInstanceDbError('UNSAFE_PATH', sidecar);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (error instanceof QuiesceInstanceDbError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'UNSAFE_PATH')
      throw new QuiesceInstanceDbError('UNSAFE_PATH', 'initialization marker');
    throw new QuiesceInstanceDbError('INSTANCE_BUSY', 'state.db');
  }
  const deadlineMs = clamp(options.deadlineMs, 5_000, 500, 60_000);
  const busyTimeoutMs = clamp(options.busyTimeoutMs, 250, 50, 5_000);
  const cancelled = (helperExit?: { code: number | null; signal: string | null }) =>
    new QuiesceInstanceDbError('CANCELLED', 'state.db', helperExit);
  if (options.signal?.aborted) throw cancelled();
  let launchHome: string | undefined;
  try {
    // Private launch home: never trust inherited TMPDIR or the instance home
    // (import-copy/history-import parity); removed afterwards.
    await mkdir(path.dirname(instanceHome), { recursive: true, mode: 0o700 });
    launchHome = await mkdtemp(path.join(path.dirname(instanceHome), '.quiesce-launch-'));
    const environment = sanitizeOriaCorePythonEnvironment(
      options.environment ?? process.env,
      resolveOriaCoreInstance({ userDataPath: launchHome, environment: {} })
    );
    const workerPath = path.join(launchHome, 'quiesce-instance-db.py');
    await writeFile(workerPath, pythonSource, { mode: 0o600, flag: 'wx' });
    await new Promise<void>((resolve, reject) => {
      const child = spawn(options.paths.pythonExecutable, ['-I', '-B', workerPath], {
        cwd: launchHome,
        env: environment,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let result: Record<string, unknown> | undefined;
      let interrupted = false;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      // Backstop only: the helper bounds its own work by the deadline.
      let backstopTimer: ReturnType<typeof setTimeout> | undefined;
      const interrupt = () => {
        if (interrupted) return;
        interrupted = true;
        try {
          child.kill('SIGTERM');
        } catch {
          /* already gone; close settles */
        }
        forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* already gone; close settles */
          }
        }, 5_000);
        forceTimer.unref();
      };
      const abort = () => {
        interrupt();
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      backstopTimer = setTimeout(interrupt, deadlineMs + 10_000);
      backstopTimer.unref();
      try {
        child.stdin.write(
          `${JSON.stringify({ db, deadlineMs, busyTimeoutMs })}\n`,
          () => undefined
        );
      } catch {
        /* EPIPE is reported by close below. */
      }
      child.stdin.end();
      child.stdin.on('error', () => {
        /* EPIPE is reported by close below. */
      });
      child.stdout.setEncoding('utf8');
      let buffer = '';
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.trim() && !result) {
            try {
              result = JSON.parse(line) as Record<string, unknown>;
            } catch {
              /* ignore non-JSON noise; close settles fail-closed */
            }
          }
          index = buffer.indexOf('\n');
        }
      });
      // Core warnings can contain paths. Drain them, never expose them.
      child.stderr.resume();
      const cleanup = () => {
        if (forceTimer) clearTimeout(forceTimer);
        if (backstopTimer) clearTimeout(backstopTimer);
        options.signal?.removeEventListener('abort', abort);
      };
      child.once('error', () => {
        cleanup();
        reject(
          options.signal?.aborted
            ? cancelled()
            : new QuiesceInstanceDbError('INSTANCE_BUSY', 'state.db')
        );
      });
      child.once('close', (code, signal) => {
        cleanup();
        const helperExit = { code, signal: signal as string | null };
        if (result?.ok === true) {
          resolve();
          return;
        }
        if (options.signal?.aborted || interrupted) {
          reject(cancelled(helperExit));
          return;
        }
        const resultCode =
          typeof result?.code === 'string' && CODES.has(result.code) ? result.code : undefined;
        reject(
          new QuiesceInstanceDbError(
            (resultCode ?? 'INSTANCE_BUSY') as 'INSTANCE_BUSY',
            typeof result?.entry === 'string' ? result.entry : 'state.db',
            result ? undefined : helperExit
          )
        );
      });
    });
  } catch (error) {
    if (error instanceof QuiesceInstanceDbError) throw error;
    throw new QuiesceInstanceDbError('INSTANCE_BUSY', 'state.db');
  } finally {
    if (launchHome) await rm(launchHome, { recursive: true, force: true }).catch(() => undefined);
  }
}
