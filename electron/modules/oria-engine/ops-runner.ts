import { type NewCCOriaCoreInstance } from './instance';
import { randomBytes } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { nodeOriaCoreProcessFactory, type OriaCoreProcessFactory } from './process-factory';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import type { OriaCoreRuntimePaths } from './types';

/**
 * Maintenance ops runner: `hermes doctor` / `security audit` / `backup`,
 * spawned directly against the bundled Oria Core Python runtime.
 *
 * The official Desktop routes these through the REST backend's
 * `/api/ops/*` spawn endpoints and tails `/api/actions/<name>/status`.
 * New CC deliberately does NOT open a REST mutation path: the renderer may
 * only pick an action from the fixed allowlist below, every argument is
 * assembled here in the main process, and the REST client stays read-only
 * by construction. Direct spawn also keeps doctor available exactly when it
 * matters most — the runtime-repair gate, where the gateway (and possibly
 * the REST sidecar) is already down.
 *
 * Mirrors the backend's `_spawn_oria_core_action`: same `python -m
 * oria_core_cli.main <subcommand>` invocation, ORIA_CORE_NONINTERACTIVE=1, stderr
 * folded into the same tail as stdout, one active process per action name.
 */

export type OriaCoreOpsAction = 'doctor' | 'security-audit' | 'backup';

export interface OriaCoreOpsStatus {
  action: OriaCoreOpsAction;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  exitCode: number | null;
  /** Spawn-level failure message (process never ran or launcher error). */
  error: string | null;
  /** Backup archive path; null for other actions and pre-first-run. */
  archive: string | null;
  lines: string[];
}

const OPS_SUBCOMMANDS: Readonly<Record<OriaCoreOpsAction, readonly string[]>> = {
  doctor: ['doctor'],
  'security-audit': ['security', 'audit'],
  backup: ['backup'],
};

const DEFAULT_MAX_LINES = 500;
const DEFAULT_STATUS_LINES = 200;
const MAX_LINE_LENGTH = 4_000;

interface OpsRecord {
  child: ChildProcessWithoutNullStreams | null;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  exitCode: number | null;
  error: string | null;
  archive: string | null;
  /** Incomplete trailing line carried across stdout/stderr chunk boundaries. */
  pending: string;
  lines: string[];
}

function emptyRecord(): OpsRecord {
  return {
    child: null,
    running: false,
    pid: null,
    startedAt: null,
    exitCode: null,
    error: null,
    archive: null,
    pending: '',
    lines: [],
  };
}

function formatStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export class OriaCoreOpsRunner {
  private readonly processFactory: OriaCoreProcessFactory;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly maxLines: number;
  private readonly records = new Map<OriaCoreOpsAction, OpsRecord>();

  constructor(
    private readonly input: {
      paths: OriaCoreRuntimePaths;
      instance: NewCCOriaCoreInstance;
      processFactory?: OriaCoreProcessFactory;
      environment?: NodeJS.ProcessEnv;
      maxLines?: number;
    }
  ) {
    this.processFactory = input.processFactory ?? nodeOriaCoreProcessFactory;
    this.maxLines = input.maxLines ?? DEFAULT_MAX_LINES;
    const environment = sanitizeOriaCorePythonEnvironment(
      input.environment ?? process.env,
      input.instance
    );
    // ORIA_CORE_DESKTOP must never leak in (it flips the CLI onto desktop-dist
    // paths); _ORIA_CORE_GATEWAY trips the in-process restart-loop guard in
    // spawned gateway commands. Both deletions mirror the REST sidecar and
    // the backend's _spawn_oria_core_action respectively.
    delete environment.ORIA_CORE_DESKTOP;
    delete environment._ORIA_CORE_GATEWAY;
    environment.ORIA_CORE_NONINTERACTIVE = '1';
    environment.ORIA_CORE_PYTHON_SRC_ROOT = input.paths.sourceRoot;
    this.environment = environment;
  }

  /** Start an action. Throws when the same action is already running. */
  start(action: OriaCoreOpsAction): OriaCoreOpsStatus {
    const spec = OPS_SUBCOMMANDS[action];
    if (!spec) throw new Error(`Unknown Oria Core ops action: ${String(action)}`);
    const existing = this.records.get(action);
    if (existing?.running) {
      throw new Error(`Oria Core ops action is already running: ${action}`);
    }

    const record = emptyRecord();
    record.running = true;
    record.startedAt = new Date().toISOString();
    this.records.set(action, record);
    this.append(record, `=== ${action} started ${formatStamp(new Date())} ===`);

    const args = [...spec];
    if (action === 'backup') {
      const archive = this.newBackupPath();
      try {
        mkdirSync(dirname(archive), { recursive: true, mode: 0o700 });
      } catch (cause) {
        record.running = false;
        record.error = `Could not create backup directory: ${
          cause instanceof Error ? cause.message : String(cause)
        }`;
        record.exitCode = null;
        return this.snapshot(action, record, DEFAULT_STATUS_LINES);
      }
      record.archive = archive;
      args.push('-o', archive);
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.processFactory.spawn(
        this.input.paths.pythonExecutable,
        ['-I', '-B', '-m', 'oria_core_cli.main', ...args],
        {
          cwd: this.input.paths.workingDirectory,
          env: sanitizeOriaCorePythonEnvironment(this.environment, this.input.instance),
          shell: false,
        }
      );
    } catch (cause) {
      record.running = false;
      record.error = `Failed to spawn ${action}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`;
      return this.snapshot(action, record, DEFAULT_STATUS_LINES);
    }

    record.child = child;
    record.pid = child.pid ?? null;
    child.stdout.on('data', (chunk: Buffer) => this.appendChunk(record, chunk));
    child.stderr.on('data', (chunk: Buffer) => this.appendChunk(record, chunk));
    child.once('error', (error) => {
      record.error = `Oria Core ops action ${action} failed to launch: ${error.message}`;
    });
    child.once('exit', (exitCode) => {
      record.running = false;
      record.exitCode = exitCode;
      if (record.child === child) record.child = null;
      this.append(record, `=== ${action} exited (${exitCode ?? 'signal'}) ===`);
    });
    return this.snapshot(action, record, DEFAULT_STATUS_LINES);
  }

  status(action: OriaCoreOpsAction, lines = DEFAULT_STATUS_LINES): OriaCoreOpsStatus {
    const record = this.records.get(action) ?? emptyRecord();
    return this.snapshot(action, record, lines);
  }

  /** Terminate every running action (SIGTERM, then SIGKILL after graceMs). */
  async stop(options: { graceMs?: number } = {}): Promise<void> {
    const graceMs = options.graceMs ?? 3_000;
    const children = [...this.records.values()]
      .map((record) => record.child)
      .filter((child): child is ChildProcessWithoutNullStreams => child !== null);
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null) return resolve();
            const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
            timer.unref?.();
            child.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            child.kill('SIGTERM');
          })
      )
    );
  }

  private newBackupPath(): string {
    const instance = this.input.instance;
    const stamp = formatStamp(new Date());
    const suffix = randomBytes(4).toString('hex');
    return join(instance.backupDir, `oria-core-backup-${stamp}-${suffix}.zip`);
  }

  private appendChunk(record: OpsRecord, chunk: Buffer): void {
    const text = `${record.pending}${chunk.toString('utf8')}`;
    const parts = text.split('\n');
    record.pending = parts.pop() ?? '';
    for (const line of parts) {
      this.append(record, line);
    }
    // An unterminated line can grow without bound; flush it once oversized.
    if (record.pending.length > MAX_LINE_LENGTH) {
      this.append(record, record.pending);
      record.pending = '';
    }
  }

  private append(record: OpsRecord, line: string): void {
    const trimmed = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line;
    record.lines.push(trimmed);
    if (record.lines.length > this.maxLines) {
      record.lines.splice(0, record.lines.length - this.maxLines);
    }
  }

  private snapshot(action: OriaCoreOpsAction, record: OpsRecord, lines: number): OriaCoreOpsStatus {
    const limit = Math.max(1, Math.min(Math.floor(lines) || DEFAULT_STATUS_LINES, this.maxLines));
    const tail = record.pending ? [...record.lines, record.pending] : record.lines;
    return {
      action,
      running: record.running,
      pid: record.pid,
      startedAt: record.startedAt,
      exitCode: record.exitCode,
      error: record.error,
      archive: record.archive,
      lines: tail.slice(-limit),
    };
  }
}
