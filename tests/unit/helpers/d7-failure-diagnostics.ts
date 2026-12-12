import { constants as fsConstants, realpathSync } from 'node:fs';
import { opendir, lstat, open as fsOpen, rm as fsRm } from 'node:fs/promises';
import type { Dir, Dirent } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { onTestFinished } from 'vitest';

export const D7_DIAGNOSTIC_BEGIN = '--- d7-failure-diagnostics ---';
export const D7_DIAGNOSTIC_END = '--- end d7-failure-diagnostics ---';

export const D7_DIAGNOSTIC_BUDGETS = {
  wallMs: 1_000,
  walkEntries: 128,
  walkDepth: 6,
  maxTrackedProcesses: 4,
  perStreamLogBytes: 4 * 1024,
  perLogLineBytes: 256,
  totalLogBytes: 8 * 1024,
  outputBytes: 8 * 1024,
  secondCleanupMs: 500,
  maxInFlightIo: 1,
} as const;

export type D7PhaseState = 'not_started' | 'in_progress' | 'completed' | 'unavailable';

export type D7EntryType = 'file' | 'dir' | 'symlink' | 'other';

export interface D7PhaseView {
  name: string;
  state: D7PhaseState;
  durationNs?: string;
  exit?: { atNs: string; exitCode: number | null; signal: string | null };
  close?: { atNs: string; exitCode: number | null; signal: string | null };
}

export interface D7ProcessView {
  pid: number | null;
  exitCode: number | null;
  signal: string | null;
  killed: boolean;
  closed: boolean;
  spawnAtNs: string;
  exitAtNs?: string;
  closeAtNs?: string;
}

export interface D7DirEntryView {
  relativePath: string;
  type: D7EntryType;
  mtimeMs?: number;
  size?: number;
}

export interface D7SafeProjection {
  kind: 'd7-failure-diagnostics';
  primaryFailure: {
    name?: string;
    code?: string | number;
    syscall?: string;
    path?: string;
  };
  secondaryFailure?: {
    name?: string;
    code?: string | number;
    syscall?: string;
  };
  phases?: D7PhaseView[];
  processes?: D7ProcessView[];
  overflowProcessCount?: number;
  snapshot?: {
    status: 'ok' | 'unavailable' | 'truncated';
    entries?: D7DirEntryView[];
  };
  logs?: { truncated?: boolean; tails?: Record<string, string> };
  truncated?: boolean;
}

export type D7StatLike = {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  mtimeMs: number;
  size: number;
};

export interface D7PinnedDir {
  fd: number;
  view: string;
  stat: D7StatLike;
  close(): Promise<void>;
}

export interface D7DiagnosticFs {
  rm(target: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  opendir(target: string): Promise<Pick<Dir, 'read' | 'close'>>;
  lstat(target: string): Promise<D7StatLike>;
  openPinnedDir?(target: string): Promise<D7PinnedDir>;
  opendirFromFd?(fd: number): Promise<Pick<Dir, 'read' | 'close'>>;
  lstatAtFd?(fd: number, name: string): Promise<D7StatLike>;
  openPinnedDirAtFd?(fd: number, name: string): Promise<D7PinnedDir>;
}

export interface D7FailureDiagnosticsOptions {
  now?: () => bigint;
  output?: (block: string) => void;
  fs?: D7DiagnosticFs;
  getRoots?: () => readonly string[];
  formatProjection?: (projection: D7SafeProjection) => string;
  captureLogs?: boolean;
}

interface PhaseInternal {
  name: string;
  state: D7PhaseState;
  startedAtNs?: bigint;
  endedAtNs?: bigint;
  exit?: { atNs: bigint; exitCode: number | null; signal: string | null };
  close?: { atNs: bigint; exitCode: number | null; signal: string | null };
}

interface TrackedProcess {
  child: ChildProcess;
  pid: number | null;
  exitCode: number | null;
  signal: string | null;
  killed: boolean;
  closed: boolean;
  spawnAtNs: bigint;
  exitAtNs?: bigint;
  closeAtNs?: bigint;
}

const ALLOWED_PATH_SEGMENTS = new Set([
  'userData',
  'oriaCore',
  'native',
  'source',
  'app',
  'instance',
  'state.db',
  'state.db-wal',
  'state.db-shm',
  'state.db-journal',
  'config.yaml',
  'SOUL.md',
  'memories',
  'sessions',
  'tmp',
  'logs',
  'runtime',
  'oria-engine',
  'keep.txt',
  'file.txt',
  'sentinel',
]);

const GENERATED_PLACEHOLDER = /^<(root\d+|tmp|home|cwd)>$/;

const ALLOWED_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'AssertionError',
  'SystemError',
  'ErrnoException',
]);

const ALLOWED_ERROR_CODE_NAMES = new Set<string>([
  ...Object.keys(os.constants.errno ?? {}),
  'CANCELLED',
  'UNSAFE_PATH',
  'INSTANCE_BUSY',
  'SHUTDOWN',
  'SOURCE_MISSING',
]);

const ALLOWED_ERROR_CODE_NUMBERS = new Set<number>(
  Object.values(os.constants.errno ?? {}).filter(
    (value): value is number => typeof value === 'number'
  )
);

const ALLOWED_SYSCALLS = new Set([
  'rmdir',
  'unlink',
  'unlinkat',
  'rename',
  'renameat',
  'open',
  'openat',
  'close',
  'mkdir',
  'mkdirat',
  'lstat',
  'stat',
  'fstat',
  'fstatat',
  'read',
  'write',
  'readlink',
  'scandir',
  'readdir',
  'rm',
  'uv_fs_rmdir',
  'uv_fs_unlink',
  'uv_fs_rename',
  'uv_fs_open',
]);

function nsString(value: bigint): string {
  return value.toString();
}

function allowErrorName(value: string | undefined): string | undefined {
  return value && ALLOWED_ERROR_NAMES.has(value) ? value : undefined;
}

function allowErrorCode(value: string | number | undefined): string | number | undefined {
  if (typeof value === 'number') return ALLOWED_ERROR_CODE_NUMBERS.has(value) ? value : undefined;
  if (typeof value === 'string' && ALLOWED_ERROR_CODE_NAMES.has(value)) return value;
  return undefined;
}

function allowSyscall(value: string | undefined): string | undefined {
  return value && ALLOWED_SYSCALLS.has(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

function errorName(error: unknown): string | undefined {
  const rec = asRecord(error);
  return typeof rec?.name === 'string' ? allowErrorName(rec.name) : undefined;
}

function errorCode(error: unknown): string | number | undefined {
  const rec = asRecord(error);
  return allowErrorCode(
    typeof rec?.code === 'string' || typeof rec?.code === 'number' ? rec.code : undefined
  );
}

function errorSyscall(error: unknown): string | undefined {
  const rec = asRecord(error);
  return typeof rec?.syscall === 'string' ? allowSyscall(rec.syscall) : undefined;
}

function errorPath(error: unknown): string | undefined {
  const rec = asRecord(error);
  return typeof rec?.path === 'string' ? rec.path : undefined;
}

export interface D7DefaultFsOptions {
  beforeNonCloseIo?: () => boolean;
  open?: typeof fsOpen;
}

function mapRootToTrustedPath(root: string, tmpRaw: string, tmpReal: string): string | undefined {
  if (process.platform === 'win32') return undefined;
  const resolved = path.resolve(root);
  if (resolved === tmpReal || resolved.startsWith(tmpReal + path.sep)) return resolved;
  if (resolved === tmpRaw || resolved.startsWith(tmpRaw + path.sep)) {
    return tmpReal + resolved.slice(tmpRaw.length);
  }
  return undefined;
}

function deadlineError(): NodeJS.ErrnoException {
  const error = new Error('diagnostic deadline') as NodeJS.ErrnoException;
  error.code = 'DEADLINE';
  return error;
}

function unavailableError(): NodeJS.ErrnoException {
  const error = new Error('pinned directory view unavailable') as NodeJS.ErrnoException;
  error.code = 'UNAVAILABLE';
  return error;
}

export function pinnedFdView(fd: number): string | undefined {
  // Darwin's /dev/fd can duplicate a descriptor, but cannot resolve children through it.
  return process.platform === 'linux' ? `/proc/self/fd/${fd}` : undefined;
}

async function openPinnedDirAt(
  target: string,
  gate: () => boolean,
  openImpl: typeof fsOpen
): Promise<D7PinnedDir> {
  if (!gate()) throw deadlineError();
  const flags = fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW;
  const file = await openImpl(target, flags);
  try {
    if (!gate()) {
      await file.close().catch(() => undefined);
      throw deadlineError();
    }
    const view = pinnedFdView(file.fd);
    if (view === undefined) throw unavailableError();
    const stat = await file.stat();
    return {
      fd: file.fd,
      view,
      stat,
      close: () => file.close().then(() => undefined),
    };
  } catch (error) {
    await file.close().catch(() => undefined);
    throw error;
  }
}

async function openChainFromSlash(
  trustedPath: string,
  gate: () => boolean,
  openImpl: typeof fsOpen
): Promise<D7PinnedDir> {
  const parts = trustedPath.split('/').filter(Boolean);
  let current = await openPinnedDirAt('/', gate, openImpl);
  for (const part of parts) {
    if (!gate()) {
      await current.close().catch(() => undefined);
      throw deadlineError();
    }
    const view = pinnedFdView(current.fd);
    if (view === undefined) {
      await current.close().catch(() => undefined);
      throw unavailableError();
    }
    let next: D7PinnedDir;
    try {
      next = await openPinnedDirAt(path.join(view, part), gate, openImpl);
    } catch (error) {
      await current.close().catch(() => undefined);
      throw error;
    }
    await current.close().catch(() => undefined);
    current = next;
  }
  return current;
}

export function createDefaultDiagnosticFs(options: D7DefaultFsOptions = {}): D7DiagnosticFs {
  const gate = options.beforeNonCloseIo ?? (() => true);
  const openImpl = options.open ?? fsOpen;
  const tmpRaw = path.resolve(os.tmpdir());
  let tmpReal = tmpRaw;
  try {
    tmpReal = realpathSync(tmpRaw);
  } catch {
    tmpReal = tmpRaw;
  }
  return {
    rm: (target, rmOptions) => fsRm(target, rmOptions),
    opendir,
    lstat,
    openPinnedDir: async (target) => {
      const trusted = mapRootToTrustedPath(target, tmpRaw, tmpReal);
      if (trusted === undefined) throw unavailableError();
      return openChainFromSlash(trusted, gate, openImpl);
    },
    opendirFromFd: async (fd) => {
      if (!gate()) throw deadlineError();
      const view = pinnedFdView(fd);
      if (view === undefined) throw unavailableError();
      return opendir(view);
    },
    lstatAtFd: async (fd, name) => {
      if (!gate()) throw deadlineError();
      const view = pinnedFdView(fd);
      if (view === undefined) throw unavailableError();
      return lstat(path.join(view, name));
    },
    openPinnedDirAtFd: async (fd, name) => {
      if (!gate()) throw deadlineError();
      const view = pinnedFdView(fd);
      if (view === undefined) throw unavailableError();
      return openPinnedDirAt(path.join(view, name), gate, openImpl);
    },
  };
}

export function redactPath(input: string, roots: readonly string[] = []): string {
  const replacements: Array<[string, string]> = [];
  roots.forEach((root, index) => {
    if (root) replacements.push([path.resolve(root), `<root${index}>`]);
  });
  const tmp = os.tmpdir();
  if (tmp) replacements.push([path.resolve(tmp), '<tmp>']);
  const home = os.homedir();
  if (home) replacements.push([path.resolve(home), '<home>']);
  replacements.push([path.resolve(process.cwd()), '<cwd>']);
  replacements.sort((a, b) => b[0].length - a[0].length);

  let current = input;
  for (const [from, to] of replacements) {
    if (current === from || current.startsWith(from + path.sep) || current.startsWith(`${from}/`)) {
      current = to + current.slice(from.length);
      break;
    }
  }

  return current
    .split(/[/\\]/)
    .map((segment) => {
      if (!segment) return segment;
      if (GENERATED_PLACEHOLDER.test(segment)) return segment;
      if (ALLOWED_PATH_SEGMENTS.has(segment)) return segment;
      return `name:${Buffer.byteLength(segment)}`;
    })
    .join('/');
}

function entryType(stat: {
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}): D7EntryType {
  if (stat.isSymbolicLink()) return 'symlink';
  if (stat.isDirectory()) return 'dir';
  if (stat.isFile()) return 'file';
  return 'other';
}

export class D7FailureDiagnosticsRecorder {
  private readonly now: () => bigint;
  private readonly outputFn: (block: string) => void;
  private readonly fsImpl: D7DiagnosticFs;
  private readonly getRoots: () => readonly string[];
  private readonly formatProjection: (projection: D7SafeProjection) => string;
  private readonly captureLogs: boolean;
  private diagnosticDeadlineAt: bigint | undefined;
  private readonly phases = new Map<string, PhaseInternal>();
  private readonly tracked: TrackedProcess[] = [];
  private readonly logStreams = new Map<string, { bytes: Buffer; truncated: boolean }>();
  private retainedLogBytes = 0;
  private inFlightIo = 0;
  private ioPeak = 0;
  private startedAfterDeadline = 0;
  private emitted = false;
  private disposed = false;
  private snapshotStatus: 'ok' | 'unavailable' | 'truncated' | undefined;
  private snapshotEntries: D7DirEntryView[] | undefined;
  private logsTruncated = false;

  primaryError: unknown;
  secondaryError: unknown;
  overflowProcessCount = 0;
  lastOutput: string | undefined;

  constructor(options: D7FailureDiagnosticsOptions = {}) {
    this.now = options.now ?? (() => process.hrtime.bigint());
    this.outputFn = options.output ?? ((block) => console.error(block));
    this.fsImpl =
      options.fs ??
      createDefaultDiagnosticFs({
        beforeNonCloseIo: () => !this.disposed && !this.pastDiagnosticDeadline(),
      });
    this.getRoots = options.getRoots ?? (() => []);
    this.formatProjection =
      options.formatProjection ?? ((projection) => JSON.stringify(projection));
    this.captureLogs = options.captureLogs === true;
  }

  private ensureDiagnosticBudget(): bigint {
    if (this.diagnosticDeadlineAt === undefined) {
      this.diagnosticDeadlineAt = this.now() + BigInt(D7_DIAGNOSTIC_BUDGETS.wallMs) * 1_000_000n;
    }
    return this.diagnosticDeadlineAt;
  }

  private pastDiagnosticDeadline(): boolean {
    return this.diagnosticDeadlineAt !== undefined && this.now() >= this.diagnosticDeadlineAt;
  }

  private walkShouldStop(entries: D7DirEntryView[]): boolean {
    return (
      this.disposed ||
      this.pastDiagnosticDeadline() ||
      entries.length >= D7_DIAGNOSTIC_BUDGETS.walkEntries
    );
  }

  get diagnosticIoPeak(): number {
    return this.ioPeak;
  }

  get scheduledAfterDeadlineCount(): number {
    return this.startedAfterDeadline;
  }

  get trackedProcessCount(): number {
    return this.tracked.length;
  }

  get retainedLogByteCount(): number {
    return this.retainedLogBytes;
  }

  dispose(): void {
    this.disposed = true;
  }

  registerVitestHooks(): void {
    onTestFinished((context) => {
      try {
        const state = context.task.result?.state;
        if (state === 'fail') {
          if (this.primaryError === undefined) {
            const first = context.task.result?.errors?.[0];
            this.primaryError = first ?? new Error('test failed');
          }
          this.emitIfFailed();
        }
      } finally {
        this.dispose();
      }
    });
  }

  markPhase(name: string, action: 'start' | 'complete' | 'unavailable'): void {
    if (this.disposed) return;
    const existing = this.phases.get(name) ?? { name, state: 'not_started' as const };
    const at = this.now();
    if (action === 'start') {
      existing.state = 'in_progress';
      existing.startedAtNs = existing.startedAtNs ?? at;
    } else if (action === 'complete') {
      if (existing.state === 'not_started') existing.startedAtNs = at;
      existing.state = 'completed';
      existing.endedAtNs = at;
    } else {
      existing.state = 'unavailable';
    }
    this.phases.set(name, existing);
  }

  recordPhaseLifecycle(
    name: string,
    kind: 'exit' | 'close',
    info: { exitCode: number | null; signal: NodeJS.Signals | string | null }
  ): void {
    if (this.disposed) return;
    const existing = this.phases.get(name) ?? { name, state: 'not_started' as const };
    const at = this.now();
    const payload = {
      atNs: at,
      exitCode: info.exitCode,
      signal: info.signal == null ? null : String(info.signal),
    };
    if (kind === 'exit') existing.exit = payload;
    else existing.close = payload;
    if (existing.exit && existing.close) {
      existing.state = existing.state === 'unavailable' ? existing.state : 'completed';
      existing.endedAtNs = existing.endedAtNs ?? at;
    } else if (existing.state === 'not_started') {
      existing.state = 'in_progress';
      existing.startedAtNs = existing.startedAtNs ?? at;
    }
    this.phases.set(name, existing);
  }

  trackChild(child: ChildProcess): boolean {
    if (this.disposed) return false;
    if (this.tracked.length >= D7_DIAGNOSTIC_BUDGETS.maxTrackedProcesses) {
      this.overflowProcessCount += 1;
      return false;
    }
    const tracked: TrackedProcess = {
      child,
      pid: typeof child.pid === 'number' ? child.pid : null,
      exitCode: child.exitCode,
      signal: child.signalCode == null ? null : String(child.signalCode),
      killed: Boolean(child.killed),
      closed: false,
      spawnAtNs: this.now(),
    };
    child.once('exit', (code, signal) => {
      if (this.disposed) return;
      tracked.exitCode = code;
      tracked.signal = signal == null ? null : String(signal);
      tracked.killed = Boolean(child.killed);
      tracked.exitAtNs = this.now();
    });
    child.once('close', (code, signal) => {
      if (this.disposed) return;
      tracked.closed = true;
      tracked.exitCode = code;
      tracked.signal = signal == null ? null : String(signal);
      tracked.closeAtNs = this.now();
    });
    if (this.captureLogs) {
      this.maybeAttachLog(child, 'stdout');
      this.maybeAttachLog(child, 'stderr');
    }
    this.tracked.push(tracked);
    return true;
  }

  wrapSpawn<T extends (this: unknown, ...args: never[]) => unknown>(spawnFn: T): T {
    const track = this.trackChild.bind(this);
    const wrapped = function (this: unknown, ...args: never[]): unknown {
      const result = spawnFn.apply(this, args);
      if (result && typeof result === 'object' && 'once' in result) {
        track(result as ChildProcess);
      }
      return result;
    };
    return wrapped as T;
  }

  ingestLog(stream: string, chunk: Buffer | string): void {
    if (this.disposed) return;
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    const current = this.logStreams.get(stream) ?? { bytes: Buffer.alloc(0), truncated: false };
    const remainingStream = Math.max(
      0,
      D7_DIAGNOSTIC_BUDGETS.perStreamLogBytes - current.bytes.length
    );
    const remainingTotal = Math.max(0, D7_DIAGNOSTIC_BUDGETS.totalLogBytes - this.retainedLogBytes);
    const room = Math.min(remainingStream, remainingTotal);
    if (room <= 0) {
      current.truncated = true;
      this.logsTruncated = true;
      this.logStreams.set(stream, current);
      return;
    }

    const cappedLines: Buffer[] = [];
    let consumed = 0;
    let offset = 0;
    while (offset < buffer.length && consumed < room) {
      const nextNl = buffer.indexOf(0x0a, offset);
      const end = nextNl === -1 ? buffer.length : nextNl + 1;
      let line = buffer.subarray(offset, end);
      if (line.length > D7_DIAGNOSTIC_BUDGETS.perLogLineBytes) {
        line = line.subarray(0, D7_DIAGNOSTIC_BUDGETS.perLogLineBytes);
        current.truncated = true;
        this.logsTruncated = true;
      }
      const take = Math.min(line.length, room - consumed);
      if (take < line.length) {
        current.truncated = true;
        this.logsTruncated = true;
      }
      cappedLines.push(line.subarray(0, take));
      consumed += take;
      offset = end;
    }
    if (offset < buffer.length) {
      current.truncated = true;
      this.logsTruncated = true;
    }
    const added = Buffer.concat(cappedLines);
    current.bytes = Buffer.concat([current.bytes, added]);
    this.retainedLogBytes += added.length;
    this.logStreams.set(stream, current);
  }

  setPrimaryError(error: unknown): void {
    if (this.primaryError === undefined) this.primaryError = error;
  }

  setSecondaryError(error: unknown): void {
    if (this.secondaryError === undefined) this.secondaryError = error;
  }

  async settleShutdown<T>(shutdown: () => Promise<T>, primary: unknown): Promise<never | void> {
    let nextPrimary = primary;
    this.markPhase('shutdown', 'start');
    try {
      await shutdown();
      this.markPhase('shutdown', 'complete');
    } catch (error) {
      this.markPhase('shutdown', 'complete');
      if (nextPrimary === undefined) nextPrimary = error;
      else this.setSecondaryError(error);
    }
    if (nextPrimary !== undefined) {
      this.setPrimaryError(nextPrimary);
      this.emitIfFailed();
      throw nextPrimary;
    }
  }

  async cleanupRoots(
    roots: readonly string[],
    rmOptions: { recursive?: boolean; force?: boolean }
  ): Promise<void> {
    const failedRoots: string[] = [];
    let primary: unknown;
    for (const root of roots) {
      if (primary === undefined) {
        try {
          await this.fsImpl.rm(root, rmOptions);
        } catch (error) {
          primary = error;
          failedRoots.push(root);
          this.ensureDiagnosticBudget();
        }
        continue;
      }
      if (this.pastDiagnosticDeadline()) break;
      const pending = this.fsImpl.rm(root, rmOptions);
      pending.catch(() => undefined);
      const raced = await Promise.race([
        pending.then(
          () => ({ failed: false as const }),
          () => ({ failed: true as const })
        ),
        this.sleepUntilDeadline().then(() => ({ failed: true as const, timedOut: true as const })),
      ]);
      if (raced.failed) failedRoots.push(root);
    }
    if (primary === undefined) return;

    this.setPrimaryError(primary);
    this.ensureDiagnosticBudget();
    try {
      await Promise.race([this.snapshotRoots(failedRoots), this.sleepUntilDeadline()]);
      if (this.snapshotStatus === undefined) this.snapshotStatus = 'truncated';
    } catch {
      this.snapshotStatus = 'unavailable';
      this.snapshotEntries = undefined;
    }
    this.emitIfFailed();

    const secondDeadline = this.now() + BigInt(D7_DIAGNOSTIC_BUDGETS.secondCleanupMs) * 1_000_000n;
    for (const root of roots) {
      if (this.now() >= secondDeadline || this.pastDiagnosticDeadline()) break;
      const pending = this.startDiagnosticIo(() =>
        this.fsImpl.rm(root, { recursive: true, force: true })
      );
      if (!pending) break;
      pending.catch(() => undefined);
      const sharedDeadline = this.diagnosticDeadlineAt ?? secondDeadline;
      const remainingMs =
        Number((secondDeadline < sharedDeadline ? secondDeadline : sharedDeadline) - this.now()) /
        1_000_000;
      if (remainingMs <= 0) break;
      await Promise.race([
        pending.catch(() => undefined),
        new Promise<void>((resolve) => {
          setTimeout(resolve, Math.max(1, remainingMs));
        }),
      ]);
    }

    throw primary;
  }

  emitIfFailed(): void {
    if (this.emitted || this.disposed || this.primaryError === undefined) return;
    this.emitted = true;
    try {
      const projection = this.buildProjection();
      let body = this.formatProjection(projection);
      const prefix = `${D7_DIAGNOSTIC_BEGIN}\n`;
      const suffix = `\n${D7_DIAGNOSTIC_END}`;
      const maxBody =
        D7_DIAGNOSTIC_BUDGETS.outputBytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
      if (Buffer.byteLength(body) > maxBody) {
        projection.truncated = true;
        body = this.formatProjection(projection);
        if (Buffer.byteLength(body) > maxBody) {
          body = Buffer.from(body).subarray(0, Math.max(0, maxBody)).toString('utf8');
        }
      }
      const block = `${prefix}${body}${suffix}`;
      this.lastOutput = block;
      this.outputFn(block);
    } catch {
      try {
        const fallback = `${D7_DIAGNOSTIC_BEGIN}\n{"snapshot":"unavailable"}\n${D7_DIAGNOSTIC_END}`;
        this.lastOutput = fallback;
        this.outputFn(fallback);
      } catch {
        // Diagnostic output must never replace the primary failure.
      }
    }
  }

  buildProjection(): D7SafeProjection {
    const roots = this.getRoots();
    const projection: D7SafeProjection = {
      kind: 'd7-failure-diagnostics',
      primaryFailure: {
        name: errorName(this.primaryError),
        code: errorCode(this.primaryError),
        syscall: errorSyscall(this.primaryError),
        path: errorPath(this.primaryError)
          ? redactPath(errorPath(this.primaryError) as string, roots)
          : undefined,
      },
    };
    if (this.secondaryError !== undefined) {
      projection.secondaryFailure = {
        name: errorName(this.secondaryError),
        code: errorCode(this.secondaryError),
        syscall: errorSyscall(this.secondaryError),
      };
    }
    if (this.phases.size > 0) {
      const at = this.now();
      projection.phases = [...this.phases.values()].map((phase) => {
        const view: D7PhaseView = { name: phase.name, state: phase.state };
        const start = phase.startedAtNs;
        if (start !== undefined) {
          const end = phase.endedAtNs ?? (phase.state === 'in_progress' ? at : undefined);
          if (end !== undefined) view.durationNs = nsString(end - start);
        }
        if (phase.exit) {
          view.exit = {
            atNs: nsString(phase.exit.atNs),
            exitCode: phase.exit.exitCode,
            signal: phase.exit.signal,
          };
        }
        if (phase.close) {
          view.close = {
            atNs: nsString(phase.close.atNs),
            exitCode: phase.close.exitCode,
            signal: phase.close.signal,
          };
        }
        return view;
      });
    }
    if (this.tracked.length > 0) {
      projection.processes = this.tracked.map((proc) => ({
        pid: proc.pid,
        exitCode: proc.exitCode,
        signal: proc.signal,
        killed: proc.killed,
        closed: proc.closed,
        spawnAtNs: nsString(proc.spawnAtNs),
        exitAtNs: proc.exitAtNs === undefined ? undefined : nsString(proc.exitAtNs),
        closeAtNs: proc.closeAtNs === undefined ? undefined : nsString(proc.closeAtNs),
      }));
    }
    if (this.overflowProcessCount > 0) projection.overflowProcessCount = this.overflowProcessCount;
    if (this.snapshotStatus) {
      projection.snapshot = {
        status: this.snapshotStatus,
        entries: this.snapshotEntries,
      };
    }
    if (this.logStreams.size > 0) {
      const tails: Record<string, string> = {};
      for (const [name, stream] of this.logStreams) {
        tails[name] = this.redactLogText(stream.bytes.toString('utf8'));
      }
      projection.logs = { truncated: this.logsTruncated || undefined, tails };
    }
    return projection;
  }

  private redactLogText(text: string): string {
    return text
      .split('\n')
      .map((line) => {
        const tokens = line.match(/[A-Za-z0-9_.:-]+/g) ?? [];
        return tokens
          .filter(
            (token) =>
              /^\d+$/.test(token) ||
              /^(pid|exit|close|spawn|ready|phase|signal|code)[:-=]?\d*$/i.test(token)
          )
          .join(' ');
      })
      .join('\n');
  }

  private maybeAttachLog(child: ChildProcess, streamName: 'stdout' | 'stderr'): void {
    const stream = child[streamName];
    if (!stream || stream.readableFlowing !== true) return;
    stream.on('data', (chunk: Buffer | string) => {
      this.ingestLog(`${streamName}:${String(child.pid ?? 'unknown')}`, chunk);
    });
  }

  private startDiagnosticIo<T>(work: () => Promise<T>): Promise<T> | undefined {
    if (this.disposed || this.pastDiagnosticDeadline()) {
      this.startedAfterDeadline += 1;
      return undefined;
    }
    if (this.inFlightIo >= D7_DIAGNOSTIC_BUDGETS.maxInFlightIo) {
      return undefined;
    }
    this.inFlightIo += 1;
    this.ioPeak = Math.max(this.ioPeak, this.inFlightIo);
    const pending = work();
    pending.then(
      () => {
        this.inFlightIo = Math.max(0, this.inFlightIo - 1);
      },
      () => {
        this.inFlightIo = Math.max(0, this.inFlightIo - 1);
      }
    );
    return pending;
  }

  private sleepUntilDeadline(): Promise<void> {
    if (this.diagnosticDeadlineAt === undefined) return Promise.resolve();
    const remainingMs = Number(this.diagnosticDeadlineAt - this.now()) / 1_000_000;
    if (remainingMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      setTimeout(resolve, Math.max(1, remainingMs));
    });
  }

  private async snapshotRoots(roots: readonly string[]): Promise<void> {
    const entries: D7DirEntryView[] = [];
    let truncated = false;
    for (const root of roots) {
      if (this.walkShouldStop(entries)) {
        truncated = true;
        break;
      }
      const pending = this.startDiagnosticIo(() => this.walkRoot(root, entries));
      if (!pending) {
        truncated = true;
        break;
      }
      pending.catch(() => undefined);
      const raced = await Promise.race([
        pending.then((walked) => ({ timedOut: false as const, walked })),
        this.sleepUntilDeadline().then(() => ({ timedOut: true as const, walked: undefined })),
      ]);
      if (raced.timedOut || !raced.walked) {
        truncated = true;
        break;
      }
      const walked = raced.walked;
      if (walked.truncated) truncated = true;
      if (walked.unavailable) {
        this.snapshotStatus = 'unavailable';
        this.snapshotEntries = undefined;
        return;
      }
    }
    this.snapshotEntries = entries;
    this.snapshotStatus =
      truncated || entries.length >= D7_DIAGNOSTIC_BUDGETS.walkEntries ? 'truncated' : 'ok';
  }

  private async walkRoot(
    root: string,
    entries: D7DirEntryView[]
  ): Promise<{ truncated: boolean; unavailable?: boolean }> {
    if (!this.canWalkPinned()) {
      return { truncated: true, unavailable: true };
    }
    return this.walkRootPinned(root, entries);
  }

  private canWalkPinned(): boolean {
    return Boolean(
      this.fsImpl.openPinnedDir &&
      this.fsImpl.opendirFromFd &&
      this.fsImpl.lstatAtFd &&
      this.fsImpl.openPinnedDirAtFd
    );
  }

  private async walkRootPinned(
    root: string,
    entries: D7DirEntryView[]
  ): Promise<{ truncated: boolean; unavailable?: boolean }> {
    if (this.walkShouldStop(entries)) {
      this.startedAfterDeadline += 1;
      return { truncated: true, unavailable: entries.length === 0 };
    }
    let pinned: D7PinnedDir | undefined;
    try {
      pinned = await this.fsImpl.openPinnedDir!(root);
      if (this.walkShouldStop(entries)) {
        this.startedAfterDeadline += 1;
        return { truncated: true, unavailable: entries.length === 0 };
      }
      if (pinned.stat.isSymbolicLink() || !pinned.stat.isDirectory()) {
        return { truncated: true, unavailable: entries.length === 0 };
      }
      return await this.walkPinnedTree(pinned, '', 0, entries);
    } catch {
      if (this.disposed || this.pastDiagnosticDeadline()) this.startedAfterDeadline += 1;
      return { truncated: true, unavailable: entries.length === 0 };
    } finally {
      if (pinned) {
        try {
          await pinned.close();
        } catch {
          // already closed or closing during a race
        }
      }
    }
  }

  private async walkPinnedTree(
    pinned: D7PinnedDir,
    rel: string,
    depth: number,
    entries: D7DirEntryView[]
  ): Promise<{ truncated: boolean; unavailable?: boolean }> {
    let truncated = false;
    if (depth >= D7_DIAGNOSTIC_BUDGETS.walkDepth) {
      return { truncated: true };
    }
    if (this.walkShouldStop(entries)) {
      this.startedAfterDeadline += 1;
      return { truncated: true };
    }
    let handle: Pick<Dir, 'read' | 'close'> | undefined;
    try {
      handle = await this.fsImpl.opendirFromFd!(pinned.fd);
      if (this.walkShouldStop(entries)) {
        this.startedAfterDeadline += 1;
        return { truncated: true };
      }
      for (;;) {
        if (this.walkShouldStop(entries)) {
          truncated = true;
          break;
        }
        const dirent = (await handle.read()) as Dirent | null;
        if (!dirent) break;
        if (this.walkShouldStop(entries)) {
          this.startedAfterDeadline += 1;
          truncated = true;
          break;
        }
        const name = dirent.name.toString();
        if (name === '.' || name === '..') continue;
        const childStat = await this.fsImpl.lstatAtFd!(pinned.fd, name);
        if (this.walkShouldStop(entries)) {
          this.startedAfterDeadline += 1;
          truncated = true;
          break;
        }
        const type = entryType(childStat);
        const childRel = rel ? `${rel}/${name}` : name;
        const view: D7DirEntryView = { relativePath: redactPath(childRel, []), type };
        if (type !== 'dir') view.size = childStat.size;
        view.mtimeMs = childStat.mtimeMs;
        entries.push(view);
        if (type === 'dir' && depth + 1 < D7_DIAGNOSTIC_BUDGETS.walkDepth) {
          let child: D7PinnedDir | undefined;
          try {
            if (this.walkShouldStop(entries)) {
              this.startedAfterDeadline += 1;
              truncated = true;
              break;
            }
            child = await this.fsImpl.openPinnedDirAtFd!(pinned.fd, name);
            if (this.walkShouldStop(entries)) {
              this.startedAfterDeadline += 1;
              truncated = true;
              continue;
            }
            const walked = await this.walkPinnedTree(child, childRel, depth + 1, entries);
            if (walked.truncated) truncated = true;
          } catch {
            truncated = true;
          } finally {
            if (child) {
              try {
                await child.close();
              } catch {
                // already closed or closing during a race
              }
            }
          }
        } else if (type === 'dir') {
          truncated = true;
        }
      }
    } catch {
      return { truncated: true, unavailable: entries.length === 0 };
    } finally {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // already closed or closing during a race
        }
      }
    }
    return { truncated };
  }
}

export function createFailureDiagnosticsRecorder(
  options?: D7FailureDiagnosticsOptions
): D7FailureDiagnosticsRecorder {
  return new D7FailureDiagnosticsRecorder(options);
}
