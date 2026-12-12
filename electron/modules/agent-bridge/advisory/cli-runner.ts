import { execFile, spawn } from 'child_process';
import { buildMinimalAdvisoryEnv } from './process-env';

const ADVISORY_TIMEOUT_MS = 120_000;
const TERMINATION_GRACE_MS = 1_000;
const MAX_STDOUT_BYTES = 512 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;

export interface AdvisoryCliSpec {
  executablePath: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export type AdvisoryCliEvent = { type: 'json'; value: unknown } | { type: 'text'; value: string };

export interface AdvisoryCliResult {
  status: 'completed' | 'cancelled' | 'timed-out' | 'failed';
  stdout: string;
  stderr: string;
  exitCode?: number;
}

interface SpawnedAdvisoryChild {
  pid?: number;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  on(event: 'close', listener: (code: number | null) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  kill(signal?: NodeJS.Signals): boolean;
}

type SpawnProcess = (
  executablePath: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    shell: false;
    stdio: 'pipe';
    detached: boolean;
  }
) => SpawnedAdvisoryChild;

type ProcessGroupKiller = (pid: number, signal: NodeJS.Signals) => void;
type TaskkillRunner = (pid: number) => Promise<boolean>;

const defaultTaskkillRunner: TaskkillRunner = (pid) =>
  new Promise((resolve) => {
    execFile(
      'taskkill',
      ['/pid', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: TERMINATION_GRACE_MS },
      (error) => {
        resolve(!error);
      }
    );
  });

function appendWithinLimit(current: string, chunk: string, maxBytes: number): string {
  if (Buffer.byteLength(current, 'utf8') >= maxBytes) return current;
  const combined = current + chunk;
  if (Buffer.byteLength(combined, 'utf8') <= maxBytes) return combined;

  let result = current;
  for (const character of chunk) {
    if (Buffer.byteLength(result + character, 'utf8') > maxBytes) break;
    result += character;
  }
  return result;
}

function emitLine(line: string, onEvent?: (event: AdvisoryCliEvent) => void): void {
  const trimmed = line.trim();
  if (!trimmed || !onEvent) return;
  try {
    onEvent({ type: 'json', value: JSON.parse(trimmed) });
  } catch {
    onEvent({ type: 'text', value: trimmed });
  }
}

export class AdvisoryCliRunner {
  private readonly spawnProcess: SpawnProcess;
  private readonly platform: NodeJS.Platform;
  private readonly killProcessGroup: ProcessGroupKiller;
  private readonly runTaskkill: TaskkillRunner;

  constructor(
    options: {
      spawnProcess?: SpawnProcess;
      platform?: NodeJS.Platform;
      killProcessGroup?: ProcessGroupKiller;
      runTaskkill?: TaskkillRunner;
    } = {}
  ) {
    this.spawnProcess = options.spawnProcess ?? ((...args) => spawn(...args));
    this.platform = options.platform ?? process.platform;
    this.killProcessGroup =
      options.killProcessGroup ?? ((pid, signal) => process.kill(-pid, signal));
    this.runTaskkill = options.runTaskkill ?? defaultTaskkillRunner;
  }

  async run(
    spec: AdvisoryCliSpec,
    signal: AbortSignal,
    onEvent?: (event: AdvisoryCliEvent) => void
  ): Promise<AdvisoryCliResult> {
    if (signal.aborted) {
      return { status: 'cancelled', stdout: '', stderr: '' };
    }

    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let pendingLine = '';
      let settled = false;
      let stopStatus: 'cancelled' | 'timed-out' | undefined;
      let leaderExitCode: number | null | undefined;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
      const child = this.spawnProcess(spec.executablePath, spec.args, {
        cwd: spec.cwd,
        env: buildMinimalAdvisoryEnv(spec.env),
        shell: false,
        stdio: 'pipe',
        detached: this.platform !== 'win32',
      });

      const finish = (result: Omit<AdvisoryCliResult, 'stdout' | 'stderr'>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        signal.removeEventListener('abort', abort);
        if (pendingLine) emitLine(pendingLine, onEvent);
        resolve({ ...result, stdout, stderr });
      };
      const stop = (status: 'cancelled' | 'timed-out') => {
        if (stopStatus) return;
        stopStatus = status;
        const terminateDirectChild = (signal: NodeJS.Signals) => {
          try {
            child.kill(signal);
          } catch {
            // A fake or already-exited child may not support signals.
          }
        };
        const finishStoppedRun = () => finish({ status, exitCode: leaderExitCode ?? undefined });
        const terminateProcessGroup = (signal: NodeJS.Signals) => {
          if (typeof child.pid !== 'number') return false;
          try {
            this.killProcessGroup(child.pid, signal);
            return true;
            // Signal failure means the child process is already gone; treat as not signalled.
          } catch {
            return false;
          }
        };

        if (this.platform !== 'win32') {
          if (!terminateProcessGroup('SIGTERM')) terminateDirectChild('SIGTERM');
          forceKillTimer = setTimeout(() => {
            if (!terminateProcessGroup('SIGKILL')) terminateDirectChild('SIGKILL');
            finishStoppedRun();
          }, TERMINATION_GRACE_MS);
          return;
        }

        forceKillTimer = setTimeout(() => {
          terminateDirectChild('SIGKILL');
          finishStoppedRun();
        }, TERMINATION_GRACE_MS);

        if (typeof child.pid !== 'number') {
          terminateDirectChild('SIGTERM');
          return;
        }
        void this.runTaskkill(child.pid)
          .then((succeeded) => {
            if (settled) return;
            if (!succeeded) {
              terminateDirectChild('SIGTERM');
              return;
            }
            if (forceKillTimer) clearTimeout(forceKillTimer);
            finishStoppedRun();
          })
          .catch(() => {
            if (!settled) terminateDirectChild('SIGTERM');
          });
      };
      const abort = () => stop('cancelled');
      const timeout = setTimeout(() => stop('timed-out'), ADVISORY_TIMEOUT_MS);

      signal.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (chunk: Buffer | string) => {
        const text = String(chunk);
        stdout = appendWithinLimit(stdout, text, MAX_STDOUT_BYTES);
        pendingLine += text;
        const lines = pendingLine.split(/\r?\n/);
        pendingLine = lines.pop() ?? '';
        for (const line of lines) emitLine(line, onEvent);
      });
      child.stderr.on('data', (chunk: Buffer | string) => {
        stderr = appendWithinLimit(stderr, String(chunk), MAX_STDERR_BYTES);
      });
      child.on('error', (error) => {
        stderr = appendWithinLimit(stderr, error.message, MAX_STDERR_BYTES);
        if (stopStatus) return;
        finish({ status: 'failed' });
      });
      child.on('close', (code) => {
        if (stopStatus) {
          leaderExitCode = code;
          return;
        }
        finish({ status: code === 0 ? 'completed' : 'failed', exitCode: code ?? undefined });
      });
    });
  }
}
