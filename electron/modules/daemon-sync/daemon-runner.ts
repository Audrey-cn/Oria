import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { resolveNewCCOriaCoreInstance } from '../oria-engine/instance';
import {
  parseDaemonDescriptor,
  readDaemonDescriptor,
  writeDaemonDescriptor,
  type DaemonDescriptor,
} from './daemon-probe';

type ShutdownSignal = 'SIGINT' | 'SIGTERM';

export type HeadlessGatewayEndpoint = Pick<
  DaemonDescriptor,
  'wsUrl' | 'apiOrigin' | 'instanceId' | 'controlSocketPath' | 'startTime' | 'bootEpoch' | 'codeSha'
>;

export interface HeadlessDaemonOptions {
  /** Desktop userData directory, where the desktop looks for daemon.json. */
  instanceDir: string;
  engineHome: string;
  /** Python interpreter for the installed oria-engine. */
  engineExecutable: string;
  engineWorkingDirectory: string;
  engineVersion: string;
  environment?: NodeJS.ProcessEnv;
  /** Discover a ready WS/HTTP endpoint for this PID through the gateway control channel. */
  waitForReady(input: { pid: number; signal: AbortSignal }): Promise<HeadlessGatewayEndpoint>;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  signals?: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
}

interface GatewayExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface HeadlessDaemon {
  descriptor: DaemonDescriptor;
  closed: Promise<GatewayExit>;
  shutdown(signal?: ShutdownSignal): Promise<GatewayExit>;
}

const STARTUP_TIMEOUT_MS = 60_000;
const SHUTDOWN_GRACE_MS = 5_000;

/** Run the canonical gateway as a foreground child of a standalone Node launcher. */
export async function startHeadlessDaemon(options: HeadlessDaemonOptions): Promise<HeadlessDaemon> {
  const { instanceDir, engineHome, engineExecutable, engineVersion, waitForReady } = options;
  if (!isAbsolute(instanceDir) || !isAbsolute(engineHome)) {
    throw new Error('Daemon instance and engine home paths must be absolute.');
  }
  mkdirSync(instanceDir, { recursive: true, mode: 0o700 });
  const descriptorPath = join(instanceDir, 'daemon.json');
  const { gatewayLockDir } = resolveNewCCOriaCoreInstance({
    userDataPath: instanceDir,
    environment: {},
  });
  const isolatedEnv = {
    ORIA_CORE_HOME: engineHome,
    ORIA_CORE_HOME_MODE: '700',
    ORIA_CORE_GATEWAY_LOCK_DIR: gatewayLockDir,
    ORIA_CORE_GATEWAY_DETACHED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  const removed = new Set([
    ...Object.keys(isolatedEnv),
    'ORIA_CORE_PARENT_PID',
    'ORIA_CORE_PARENT_START_MARKER',
    'ORIA_CORE_PARENT_NONCE',
    'ORIA_CORE_SPAWN',
    'ORIA_CORE_DESKTOP_READY_FILE',
    'ORIA_CORE_PROFILE',
    'PYTHONHOME',
    'PYTHONPATH',
    'PYTHONUSERBASE',
    'VIRTUAL_ENV',
    'CONDA_PREFIX',
    'UV_PROJECT_ENVIRONMENT',
  ]);
  const env = { ...(options.environment ?? process.env) };
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (removed.has(name) || /^(?:_?HERMES_|NEW_CC_HERMES_)/.test(name)) delete env[key];
  }
  Object.assign(env, isolatedEnv);
  const startedAt = Date.now();
  const profileArgs = basename(dirname(engineHome)) === 'profiles' ? [] : ['--profile', 'default'];
  const child = (options.spawn ?? spawn)(
    engineExecutable,
    ['-m', 'oria_core_cli.main', ...profileArgs, 'gateway', 'run', '--quiet'],
    {
      cwd: options.engineWorkingDirectory,
      env,
      shell: false,
      stdio: ['ignore', 'inherit', 'inherit'],
    }
  );

  const signals = options.signals ?? process;
  const startup = new AbortController();
  const startupTimer = setTimeout(
    () => startup.abort(new Error('Timed out waiting for the daemon gateway to be ready.')),
    STARTUP_TIMEOUT_MS
  );
  startupTimer.unref();
  let resolveClosed!: (exit: GatewayExit) => void;
  let rejectClosed!: (error: unknown) => void;
  const closed = new Promise<GatewayExit>((resolve, reject) => {
    resolveClosed = resolve;
    rejectClosed = reject;
  });
  void closed.catch(() => {});
  let descriptor: DaemonDescriptor | undefined;
  let finished = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;

  function removeDescriptor(): void {
    if (!descriptor) return;
    const installed = readDaemonDescriptor(descriptorPath);
    if (installed?.pid === descriptor.pid && installed.instanceId === descriptor.instanceId) {
      rmSync(descriptorPath, { force: true });
    }
  }

  function finish(exit: GatewayExit, error?: Error): void {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    signals.off('SIGINT', onInterrupt);
    signals.off('SIGTERM', onTerminate);
    signals.off('exit', onLauncherExit);
    child.off('exit', onExit);
    startup.abort(error ?? new Error('The daemon gateway exited before it was ready.'));
    try {
      removeDescriptor();
      if (error) rejectClosed(error);
      else resolveClosed(exit);
    } catch (cleanupError) {
      rejectClosed(cleanupError);
    }
  }

  function onExit(code: number | null, signal: NodeJS.Signals | null): void {
    finish({ code, signal });
  }

  function shutdown(signal: ShutdownSignal = 'SIGTERM'): Promise<GatewayExit> {
    if (!finished && !killTimer) {
      startup.abort(new Error('The daemon gateway was stopped before it was ready.'));
      killTimer = setTimeout(() => child.kill('SIGKILL'), SHUTDOWN_GRACE_MS);
      killTimer.unref();
      child.kill(signal);
    }
    return closed;
  }

  function onInterrupt(): void {
    void shutdown('SIGINT').catch(() => {});
  }

  function onTerminate(): void {
    void shutdown('SIGTERM').catch(() => {});
  }

  function onLauncherExit(): void {
    try {
      removeDescriptor();
    } finally {
      child.kill('SIGTERM');
    }
  }

  child.once('exit', onExit);
  child.once('error', (error) => finish({ code: null, signal: null }, error));
  signals.on('SIGINT', onInterrupt);
  signals.on('SIGTERM', onTerminate);
  signals.on('exit', onLauncherExit);

  const cancelled = new Promise<never>((_, reject) => {
    startup.signal.addEventListener('abort', () => reject(startup.signal.reason), { once: true });
  });
  try {
    const { pid } = child;
    if (pid === undefined) {
      await Promise.race([closed, cancelled]);
      throw new Error('Could not start the daemon gateway.');
    }
    const ready = new Promise<HeadlessGatewayEndpoint>((resolve) => {
      resolve(waitForReady({ pid, signal: startup.signal }));
    });
    const endpoint = await Promise.race([cancelled, ready]);
    startup.signal.throwIfAborted();
    descriptor = parseDaemonDescriptor({
      ...endpoint,
      pid,
      instanceDir,
      engineVersion,
      startedAt,
    });
    writeDaemonDescriptor(descriptorPath, descriptor);
    return { descriptor, closed, shutdown };
  } catch (error) {
    await shutdown().catch(() => {});
    throw error;
  } finally {
    clearTimeout(startupTimer);
  }
}
