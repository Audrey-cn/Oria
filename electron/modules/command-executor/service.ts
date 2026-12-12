import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { StringDecoder } from 'node:string_decoder';
import { BrowserWindow } from 'electron';
import type { WorkspaceContract } from '../../shared/contracts';
import type {
  AuthorizedExecutionClaims,
  AuthorizedExecutionVerifier,
  VerifiedExecutionReceipt,
} from '../execution-policy';
import {
  commandExecutionFingerprint,
  expectedAuthorizedExecutionClaims,
} from '../execution-policy';
import { permissionRequestFingerprint } from '../execution-policy';
import {
  consumeTrustedCommandStdin,
  DARWIN_RESTRICTED_NODE_PROFILE,
  RESTRICTED_NODE_STDIN_COMMAND,
  RESTRICTED_NODE_STDIN_ENV,
  restrictedNodeStdinAvailable,
  type TrustedCommandStdin,
} from './trusted-stdin';
import { terminateCommandProcess } from './terminate-process';

export interface CommandExecution {
  id: string;
  command: string;
  cwd: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated?: boolean;
  startedAt: number;
  completedAt: number | null;
  pid: number | null;
  executionState?: 'not_started' | 'confirmed_stopped' | 'termination_unconfirmed';
}

export interface CommandExecutorConfig {
  maxConcurrent: number;
  defaultTimeout: number;
  sandboxDir: string | null;
}

export interface CommandExecutionCallbacks {
  onStart?: (event: {
    executionId: string;
    pid: number | null;
    command: string;
    cwd: string;
  }) => void;
  onOutput?: (event: { stream: 'stdout' | 'stderr'; data: string; executionId: string }) => void;
}

const DEFAULT_CONFIG: CommandExecutorConfig = {
  maxConcurrent: 3,
  defaultTimeout: 300_000,
  sandboxDir: null,
};

const MAX_RESTRICTED_STDERR_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_RESTRICTED_SUMMARY_CHARS = 256;
const MAX_RESTRICTED_LINE = 999_999;
const MAX_RESTRICTED_COLUMN = 99_999;
const RESTRICTED_ERROR_CODE_CATEGORIES = new Map([
  ['ERR_ACCESS_DENIED', 'PermissionDenied'],
  ['EPERM', 'PermissionDenied'],
  ['EACCES', 'PermissionDenied'],
]);

interface BoundedStderr {
  chunks: Buffer[];
  bytes: number;
  truncated: boolean;
}

function appendRestrictedStderr(target: BoundedStderr, data: Buffer): void {
  const remaining = MAX_RESTRICTED_STDERR_BYTES - target.bytes;
  if (remaining <= 0) {
    target.truncated = true;
    return;
  }
  const accepted = data.subarray(0, remaining);
  target.chunks.push(Buffer.from(accepted));
  target.bytes += accepted.length;
  if (accepted.length < data.length) target.truncated = true;
}

function restrictedStderrSummary(
  diagnostic: BoundedStderr,
  exitCode: number | null,
  status: CommandExecution['status']
): string {
  const raw = Buffer.concat(diagnostic.chunks, diagnostic.bytes).toString('utf8');
  const errorName = raw.match(/\b(SyntaxError|TypeError|ReferenceError|RangeError)\b/)?.[1];
  const rawTokens = raw.match(/[A-Z][A-Z0-9_]{1,63}/g) ?? [];
  const errorCodeCategory = rawTokens
    .map((token) => RESTRICTED_ERROR_CODE_CATEGORIES.get(token))
    .find((value): value is string => Boolean(value));
  const location = raw.match(/^\[stdin\]:(\d{1,6})(?=$|:|\n)(?::(\d{1,5})(?=$|\n))?/m);
  const parsedLine = location ? Number(location[1]) : undefined;
  const parsedColumn = location?.[2] ? Number(location[2]) : undefined;
  const line =
    Number.isSafeInteger(parsedLine) && parsedLine! > 0 && parsedLine! <= MAX_RESTRICTED_LINE
      ? parsedLine
      : undefined;
  const caretColumn = line
    ? raw.match(/^\[stdin\]:\d{1,6}\n[^\n]*\n( *)\^/m)?.[1]?.length
    : undefined;
  const candidateColumn = parsedColumn ?? (caretColumn === undefined ? undefined : caretColumn + 1);
  const column =
    Number.isSafeInteger(candidateColumn) &&
    candidateColumn! > 0 &&
    candidateColumn! <= MAX_RESTRICTED_COLUMN
      ? candidateColumn
      : undefined;
  const category = errorName ?? errorCodeCategory ?? (raw ? 'RuntimeError' : 'ProcessError');
  const outcome =
    status === 'cancelled'
      ? 'cancelled'
      : status === 'completed'
        ? 'reported diagnostics'
        : 'failed';
  const locationText = line ? ` at line ${line}${column ? `, column ${column}` : ''}` : '';
  const safeExitCode =
    Number.isSafeInteger(exitCode) && exitCode! >= 0 && exitCode! <= 255 ? exitCode : undefined;
  const exitText = safeExitCode === undefined ? 'unknown exit code' : `exit code ${safeExitCode}`;
  const truncationText = diagnostic.truncated ? ' Diagnostic capture reached its limit.' : '';
  const summary = `Restricted Node execution ${outcome}: ${category}${locationText} (${exitText}).${truncationText}`;
  return summary.length <= MAX_RESTRICTED_SUMMARY_CHARS
    ? summary
    : `Restricted Node execution ${outcome}: ProcessError (${exitText}).`;
}

interface ActiveProcess {
  execution: CommandExecution;
  process: ReturnType<typeof spawn>;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  closed: Promise<number | null>;
  completion: Promise<void>;
  termination?: Promise<void>;
}

interface OutputStreamRedactor {
  push(chunk: string): string;
  flush(): string;
}

let streamRedactor: (() => OutputStreamRedactor) | undefined;
export function configureCommandOutputRedaction(
  create: (() => OutputStreamRedactor) | undefined
): void {
  streamRedactor = create;
}

export class CommandExecutorService {
  private config: CommandExecutorConfig = { ...DEFAULT_CONFIG };
  private activeProcesses: Map<string, ActiveProcess> = new Map();
  private completedExecutions: Map<string, CommandExecution> = new Map();
  private streamingWindows: Set<BrowserWindow> = new Set();
  private authorizationVerifier?: AuthorizedExecutionVerifier;
  private shuttingDown = false;

  constructor(authorizationVerifier?: AuthorizedExecutionVerifier) {
    this.authorizationVerifier = authorizationVerifier;
  }

  addStreamingWindow(win: BrowserWindow): void {
    this.streamingWindows.add(win);
  }

  removeStreamingWindow(win: BrowserWindow): void {
    this.streamingWindows.delete(win);
  }

  setActiveWorkspaceContract(_contract: WorkspaceContract | null): void {
    // Compatibility seam only. Workspace scope is a permission-engine fact, not an execution gate.
  }

  setAuthorizationVerifier(verifier: AuthorizedExecutionVerifier): void {
    this.authorizationVerifier = verifier;
  }

  deriveCommandReceipts(
    parentReceipt: VerifiedExecutionReceipt | undefined,
    input: unknown,
    commands: readonly string[],
    cwd: string,
    toolName = 'run_commands',
    authorizationClaims?: AuthorizedExecutionClaims
  ): VerifiedExecutionReceipt[] | undefined {
    const expectedClaims = expectedAuthorizedExecutionClaims(
      authorizationClaims,
      permissionRequestFingerprint(toolName, input, cwd)
    );
    if (!expectedClaims) return undefined;
    return this.authorizationVerifier?.deriveReceipts(
      parentReceipt,
      expectedClaims,
      commands.map((command) => commandExecutionFingerprint(toolName, command, cwd, undefined, cwd))
    );
  }

  async executeCommand(
    command: string,
    cwd: string,
    env?: Record<string, string>,
    callbacks?: CommandExecutionCallbacks,
    receipt?: VerifiedExecutionReceipt,
    authorizationClaims?: AuthorizedExecutionClaims,
    authorizationEffect?: { toolName: string; workspaceRoot?: string },
    trustedStdin?: TrustedCommandStdin
  ): Promise<CommandExecution> {
    const expectedFingerprint = commandExecutionFingerprint(
      authorizationEffect?.toolName ?? 'shell.run',
      command,
      cwd,
      env,
      authorizationEffect?.workspaceRoot ?? cwd
    );
    const expectedClaims = expectedAuthorizedExecutionClaims(
      authorizationClaims,
      expectedFingerprint
    );
    const commandFilter = streamRedactor?.();
    const execution: CommandExecution = {
      id: randomUUID(),
      command: commandFilter ? commandFilter.push(command) + commandFilter.flush() : command,
      cwd,
      status: 'pending',
      exitCode: null,
      stdout: '',
      stderr: '',
      truncated: false,
      startedAt: Date.now(),
      completedAt: null,
      pid: null,
    };

    const failed = (reason: string): CommandExecution => {
      execution.status = 'failed';
      execution.stderr = reason;
      execution.completedAt = Date.now();
      this.finalizeExecution(execution);
      return { ...execution };
    };
    if (!expectedClaims || !this.authorizationVerifier?.consumeReceipt(receipt, expectedClaims)) {
      return failed('Authorized execution is required.');
    }
    if (this.shuttingDown) return failed('Command executor is shutting down.');
    if (this.activeProcesses.size >= this.config.maxConcurrent) {
      return failed(
        `Concurrent limit reached (${this.config.maxConcurrent}). Please wait for a running command to finish.`
      );
    }
    if (!command.trim()) return failed('Command is required.');

    const trustedStdinBytes =
      command === RESTRICTED_NODE_STDIN_COMMAND
        ? consumeTrustedCommandStdin(trustedStdin, command)
        : undefined;
    if (trustedStdin && !trustedStdinBytes) {
      return failed('Trusted command stdin was invalid or already consumed.');
    }
    if (trustedStdinBytes && !restrictedNodeStdinAvailable()) {
      return failed('Restricted Node stdin execution is unavailable on this runtime.');
    }

    const isWindows = process.platform === 'win32';
    const restrictedNodeStdin = Boolean(trustedStdinBytes);
    const restrictedStderr: BoundedStderr = { chunks: [], bytes: 0, truncated: false };
    const executable = restrictedNodeStdin
      ? '/usr/bin/sandbox-exec'
      : isWindows
        ? 'cmd.exe'
        : '/bin/sh';
    const executableArgs = restrictedNodeStdin
      ? ['-p', DARWIN_RESTRICTED_NODE_PROFILE, process.execPath, '--permission', '-']
      : isWindows
        ? ['/c', command]
        : ['-c', command];

    const spawnEnv: Record<string, string> = restrictedNodeStdin
      ? RESTRICTED_NODE_STDIN_ENV
      : {
          ...(process.env as Record<string, string>),
          ...(env ?? {}),
        };

    const spawnOptions: Parameters<typeof spawn>[2] = {
      cwd: this.config.sandboxDir ?? cwd,
      env: spawnEnv,
      detached: !isWindows,
      stdio: [restrictedNodeStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    };

    const filters = { stdout: streamRedactor?.(), stderr: streamRedactor?.() };
    const childProcess = spawn(executable, executableArgs, spawnOptions);
    if (restrictedNodeStdin) childProcess.stdin?.end(trustedStdinBytes);

    execution.status = 'running';
    execution.pid = childProcess.pid ?? null;

    const capturedBytes = { stdout: 0, stderr: 0 };
    const append = (stream: 'stdout' | 'stderr', text: string) => {
      const remaining = MAX_OUTPUT_BYTES - capturedBytes[stream];
      const bytes = Buffer.byteLength(text);
      if (bytes <= remaining) {
        execution[stream] += text;
        capturedBytes[stream] += bytes;
      } else {
        if (remaining > 0) {
          // Discard a partial UTF-8 character at the capture boundary.
          execution[stream] += new StringDecoder().write(Buffer.from(text).subarray(0, remaining));
        }
        capturedBytes[stream] = MAX_OUTPUT_BYTES;
        execution.truncated = true;
      }
    };
    const publish = (stream: 'stdout' | 'stderr', data: string) => {
      callbacks?.onOutput?.({ stream, data, executionId: execution.id });
      this.emitToRenderer('command-executor:on-output', { id: execution.id, stream, data });
    };
    const forward = (stream: 'stdout' | 'stderr', text: string) => {
      if (!text) return;
      append(stream, text);
      publish(stream, text);
    };
    const capture = (stream: 'stdout' | 'stderr', chunk: string) =>
      forward(stream, filters[stream]?.push(chunk) ?? chunk);
    childProcess.stdout?.setEncoding('utf8').on('data', (text: string) => capture('stdout', text));
    if (restrictedNodeStdin) {
      childProcess.stderr?.on('data', (data: Buffer) => {
        appendRestrictedStderr(restrictedStderr, data);
      });
    } else {
      childProcess.stderr
        ?.setEncoding('utf8')
        .on('data', (text: string) => capture('stderr', text));
    }
    childProcess.on('error', (err) => {
      execution.status = 'failed';
      capture(
        'stderr',
        restrictedNodeStdin
          ? 'Restricted Node execution failed: SpawnError (unknown exit code).'
          : `\n${err.message}`
      );
    });

    const closed = new Promise<number | null>((resolve) => childProcess.once('close', resolve));
    const activeProcess: ActiveProcess = {
      execution,
      process: childProcess,
      closed,
      timeoutTimer: setTimeout(() => {
        if (this.killProcess(execution.id)) {
          execution.status = 'failed';
          append('stderr', '\nCommand timed out.');
        }
      }, this.config.defaultTimeout),
      completion: closed.then(async (code) => {
        forward('stdout', filters.stdout?.flush() ?? '');
        forward('stderr', filters.stderr?.flush() ?? '');
        if (activeProcess.timeoutTimer) clearTimeout(activeProcess.timeoutTimer);
        if (activeProcess.termination) await activeProcess.termination;

        if (execution.status === 'running' || execution.status === 'pending') {
          execution.exitCode = code;
          execution.status = code === 0 ? 'completed' : 'failed';
        }
        if (
          restrictedNodeStdin &&
          (restrictedStderr.bytes > 0 || (execution.status !== 'completed' && !execution.stderr))
        ) {
          execution.stderr = restrictedStderrSummary(
            restrictedStderr,
            execution.exitCode,
            execution.status
          );
          if (restrictedStderr.truncated) execution.truncated = true;
          publish('stderr', execution.stderr);
        }
        execution.completedAt = Date.now();

        this.finalizeExecution(execution);
        this.emitToRenderer('command-executor:on-complete', { execution });
      }),
    };
    this.activeProcesses.set(execution.id, activeProcess);
    callbacks?.onStart?.({
      executionId: execution.id,
      pid: execution.pid,
      command: execution.command,
      cwd: execution.cwd,
    });
    await activeProcess.completion;
    return { ...execution };
  }

  cancelCommand(id: string): boolean {
    return this.killProcess(id);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const pending = Array.from(this.activeProcesses.values(), (active) => {
      this.killProcess(active.execution.id);
      return active.completion;
    });
    await Promise.all(pending);
  }

  getCommandStatus(id: string): CommandExecution | null {
    const active = this.activeProcesses.get(id);
    if (active) return { ...active.execution };
    const completed = this.completedExecutions.get(id);
    if (completed) return { ...completed };
    return null;
  }

  listActiveCommands(): CommandExecution[] {
    return Array.from(this.activeProcesses.values()).map((ap) => ({ ...ap.execution }));
  }

  updateConfig(updates: Partial<CommandExecutorConfig>): void {
    this.config = { ...this.config, ...updates };
  }

  getConfig(): CommandExecutorConfig {
    return { ...this.config };
  }

  private killProcess(id: string): boolean {
    const activeProcess = this.activeProcesses.get(id);
    if (!activeProcess) return false;
    if (activeProcess.termination) return true;

    const { execution, process: childProcess, timeoutTimer } = activeProcess;

    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
    }

    execution.status = 'cancelled';
    activeProcess.termination = terminateCommandProcess(childProcess, activeProcess.closed).catch(
      (error) => {
        execution.executionState = 'termination_unconfirmed';
        console.error('[CommandExecutor] Could not terminate command', execution.id, error);
      }
    );
    return true;
  }

  private finalizeExecution(execution: CommandExecution): void {
    this.activeProcesses.delete(execution.id);
    this.completedExecutions.set(execution.id, execution);
    if (this.completedExecutions.size > 100) {
      const oldest = this.completedExecutions.keys().next().value;
      if (oldest) this.completedExecutions.delete(oldest);
    }
  }

  private emitToRenderer(channel: string, payload: Record<string, unknown>): void {
    for (const win of this.streamingWindows) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  }
}

export const commandExecutorService = new CommandExecutorService();
