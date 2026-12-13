import { execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';

export interface RpeHostCliRunnerPort {
  runHostCommand(
    args: readonly string[],
    options?: { stdinJson?: unknown; timeoutMs?: number }
  ): Promise<Record<string, unknown>>;
}

export interface RpeHostCliRunnerOptions {
  managedDbPath: string;
  /** Trusted main-process configuration; never accepted over IPC. */
  sourceRoot?: string | null;
  pythonPath?: string;
  timeoutMs?: number;
}

export class RpeHostUnavailableError extends Error {
  readonly code = 'RPE_HOST_UNAVAILABLE';

  constructor(
    message = 'RPE Host is unavailable. Check the configured Python and RPE installation.'
  ) {
    super(message);
    this.name = 'RpeHostUnavailableError';
  }
}

const MAX_BUFFER = 2 * 1024 * 1024;
const MAX_STDIN = 1024 * 1024;
// Node sends and receives UTF-8 JSON. Isolated Python ignores PYTHONUTF8,
// and Windows pipes otherwise use the system code page.
export const RPE_PYTHON_FLAGS = Object.freeze(['-I', '-B', '-X', 'utf8'] as const);
const COMMANDS = new Set([
  'capabilities',
  'start',
  'show',
  'confirm',
  'cancel',
  'reconcile',
  'execute',
  'handoff',
]);
// The Host CLI intentionally exits 1 for lifecycle outcomes such as cancelled.
// These are authoritative JSON receipts, distinct from killed/timed-out processes.
const NONZERO_HOST_OUTCOMES = new Set([
  'needs_context',
  'missing',
  'conflict',
  'unsupported',
  'cancelled',
  'too_late',
  'stale',
  'forbidden',
  'failed',
  'interrupted',
  'rejected',
  'unknown',
]);

export function isRpeHostIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value, 'utf8') <= 512 &&
    value.trim() === value &&
    value.length > 0 &&
    !value.startsWith('-') &&
    !/\p{Cc}/u.test(value)
  );
}

function hasRequiredFlags(args: string[], flags: string[], stdinFlag?: string): boolean {
  if (args.length !== flags.length * 2) return false;
  const remaining = new Set(flags);
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;
    const value = args[index + 1];
    if (
      !remaining.delete(flag) ||
      !(flag === stdinFlag ? value === '-' : isRpeHostIdentifier(value))
    ) {
      return false;
    }
  }
  return true;
}

function isTargetContext(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const context = value as Record<string, unknown>;
  return (
    Object.keys(context).length === 3 &&
    isRpeHostIdentifier(context.owner) &&
    isRpeHostIdentifier(context.session_id) &&
    typeof context.workspace === 'string' &&
    path.isAbsolute(context.workspace) &&
    !/[\0\r\n]/.test(context.workspace)
  );
}

function validateLifecycleArgs(args: string[], stdinJson: unknown): void {
  const [command, operationId] = args;
  // The Python parser accepts unique long-option prefixes and --name=value.
  const references = args.flatMap((arg, index) => {
    const flag = arg.split('=', 1)[0]!;
    return flag.startsWith('--f') && '--from-operation'.startsWith(flag) ? [index] : [];
  });
  if (references.length > 0) {
    const [index] = references;
    const startFlags = new Set([
      '--request',
      '--text',
      '--host-context',
      '--owner',
      '--session-id',
      '--workspace',
      '--from-operation',
    ]);
    const pairedStartArgs =
      args.length % 2 === 1 &&
      args
        .slice(1)
        .every((arg, offset) =>
          offset % 2 === 0 ? startFlags.delete(arg) : arg === '-' || !arg.startsWith('-')
        );
    if (
      command !== 'start' ||
      !pairedStartArgs ||
      references.length !== 1 ||
      args[index!] !== '--from-operation' ||
      !isRpeHostIdentifier(args[index! + 1])
    ) {
      throw new Error('Invalid RPE predecessor operation argument.');
    }
  }
  if (
    command === 'execute' &&
    (!isRpeHostIdentifier(operationId) ||
      !hasRequiredFlags(args.slice(2), ['--owner', '--confirmation-id']) ||
      stdinJson !== undefined)
  ) {
    throw new Error('Unsupported RPE Host execute arguments.');
  }
  if (
    command === 'handoff' &&
    (!isRpeHostIdentifier(operationId) ||
      !isTargetContext(stdinJson) ||
      !hasRequiredFlags(args.slice(2), ['--source-owner', '--target-context'], '--target-context'))
  ) {
    throw new Error('Unsupported RPE Host handoff arguments.');
  }
}

function isNonzeroHostOutcome(
  status: string,
  exitCode: number | string | null | undefined
): boolean {
  if (exitCode === 1) return NONZERO_HOST_OUTCOMES.has(status);
  if (exitCode === 2) return ['forbidden', 'conflict', 'unsupported', 'rejected'].includes(status);
  return exitCode === 3 && ['needs_context', 'received', 'running'].includes(status);
}

function boundedTimeout(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(100, Math.min(value!, 60_000)) : 30_000;
}

export function rpePythonEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  // Do not inherit Python startup hooks, virtualenvs, loaders, or model credentials.
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_CTYPE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.PYTHONDONTWRITEBYTECODE = '1';
  return env;
}

function execute(
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs: number,
  stdin?: string,
  acceptHostOutcome = false
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      [...args],
      {
        shell: false,
        env,
        cwd,
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER,
        encoding: 'utf8',
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          let authoritativeOutcome = false;
          if (acceptHostOutcome && !error.killed && !error.signal) {
            try {
              const value: unknown = JSON.parse(stdout);
              authoritativeOutcome = Boolean(
                value &&
                typeof value === 'object' &&
                !Array.isArray(value) &&
                'status' in value &&
                typeof value.status === 'string' &&
                isNonzeroHostOutcome(value.status, error.code)
              );
            } catch {
              // Partial output, diagnostics and malformed JSON are never receipts.
            }
          }
          if (!authoritativeOutcome) {
            reject(new RpeHostUnavailableError());
            return;
          }
        }
        resolve(stdout);
      }
    );
    child.stdin?.on('error', () => {
      // A child that exits early can close stdin; execFile's callback is authoritative.
    });
    child.stdin?.end(stdin);
  });
}

// Keep the virtual environment executable path intact. Resolving its symlink or
// creating a nested venv silently drops the worker's cloudpickle dependency.
export function rpePythonRuntime(
  options: Pick<RpeHostCliRunnerOptions, 'sourceRoot' | 'pythonPath'>
) {
  const root =
    options.sourceRoot === undefined ? process.env.NEW_CC_RPE_SOURCE_ROOT : options.sourceRoot;
  const sourceRoot = root || undefined;
  const pythonPath =
    options.pythonPath ??
    process.env.NEW_CC_RPE_PYTHON ??
    (sourceRoot
      ? path.resolve(
          sourceRoot,
          '..',
          '.venv',
          process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
        )
      : 'python3');
  return { pythonPath, sourceRoot };
}

// A stdlib-only Host can report capabilities and confirm a proposal, then
// fail in the worker. Verify imports in exactly the isolated process used by
// both transports. A source override must be the actual editable installation.
const runtimeCheck = [
  'import pathlib, sys, cloudpickle, openpyxl, et_xmlfile, rpe_harness, rpe_harness.mcp_server',
  'from importlib.metadata import version',
  'if int(version("cloudpickle").split(".")[0]) != 3 or not (3, 1, 5) <= tuple(map(int, version("openpyxl").split("."))) < (3, 2): sys.exit(1)',
  'if sys.argv[1] and pathlib.Path(rpe_harness.__file__).resolve().parent != (pathlib.Path(sys.argv[1]) / "rpe_harness").resolve(): sys.exit(1)',
].join('\n');

export function createRpeHostCliRunner(config: RpeHostCliRunnerOptions): RpeHostCliRunnerPort {
  if (!path.isAbsolute(config.managedDbPath) || /[\0\r\n]/.test(config.managedDbPath)) {
    throw new Error('RPE managed database must be an absolute main-process path.');
  }
  const managedDbPath = path.resolve(config.managedDbPath);
  const directory = path.dirname(managedDbPath);
  const { pythonPath: executable, sourceRoot } = rpePythonRuntime(config);
  const env = rpePythonEnvironment();
  let checkedUntil = 0;
  let pending: Promise<void> | undefined;

  async function checkRuntime(timeoutMs: number) {
    if (Date.now() < checkedUntil) return;
    if (sourceRoot) {
      try {
        await access(path.join(sourceRoot, 'rpe_harness', '__main__.py'));
      } catch {
        throw new RpeHostUnavailableError('RPE source package is unavailable.');
      }
    }
    pending ??= execute(
      executable,
      [...RPE_PYTHON_FLAGS, '-c', runtimeCheck, sourceRoot ?? ''],
      env,
      directory,
      timeoutMs
    )
      .then(() => {
        checkedUntil = Date.now() + 60_000;
      })
      .catch(() => {
        throw new RpeHostUnavailableError(
          'RPE runtime unavailable. Check the configured Python, RPE installation, cloudpickle and openpyxl.'
        );
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }

  return {
    async runHostCommand(args, options = {}) {
      if (
        !COMMANDS.has(args[0]) ||
        args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))
      ) {
        throw new Error('Unsupported RPE Host command.');
      }
      const commandArgs = [...args];
      const dbIndex = commandArgs.indexOf('--db');
      if (dbIndex !== -1) {
        if (
          commandArgs[dbIndex + 1] !== managedDbPath ||
          commandArgs.lastIndexOf('--db') !== dbIndex
        ) {
          throw new Error('RPE Host database differs from the managed database.');
        }
        commandArgs.splice(dbIndex, 2);
      }
      validateLifecycleArgs(commandArgs, options.stdinJson);
      const timeoutMs = boundedTimeout(options.timeoutMs ?? config.timeoutMs);
      // Allow the Host to time out its worker and finish cleanup before the CLI is killed.
      if (args[0] === 'execute')
        commandArgs.push('--timeout', String(Math.max(0.05, timeoutMs / 1000 - 5)));
      // The isolated Windows environment has no home directory. Even capabilities must
      // resolve its catalog against the managed database, never the user's default.
      commandArgs.push('--db', managedDbPath);
      const stdin = options.stdinJson === undefined ? undefined : JSON.stringify(options.stdinJson);
      if (stdin !== undefined && Buffer.byteLength(stdin, 'utf8') > MAX_STDIN) {
        throw new Error('RPE Host request exceeds 1 MiB.');
      }
      if (sourceRoot && (!path.isAbsolute(sourceRoot) || /\p{Cc}/u.test(sourceRoot))) {
        throw new RpeHostUnavailableError('The configured RPE source root is invalid.');
      }
      const deadline = Date.now() + timeoutMs;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      // Inspection and recovery remain usable even when execution dependencies are missing.
      if (!['show', 'cancel', 'reconcile'].includes(args[0])) {
        const coldCapabilities = args[0] === 'capabilities' && checkedUntil === 0;
        await checkRuntime(coldCapabilities ? timeoutMs : Math.min(4_000, timeoutMs));
      }
      const stdout = await execute(
        executable,
        [...RPE_PYTHON_FLAGS, '-m', 'rpe_harness', 'host', ...commandArgs],
        env,
        directory,
        args[0] === 'capabilities' ? Math.max(1, deadline - Date.now()) : timeoutMs,
        stdin,
        true
      );
      try {
        const value: unknown = JSON.parse(stdout);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        return value as Record<string, unknown>;
      } catch {
        throw new RpeHostUnavailableError('RPE Host returned an invalid JSON response.');
      }
    },
  };
}
