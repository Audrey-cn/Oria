import { type OriaCoreInstance } from './instance';
import { randomBytes } from 'node:crypto';
import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { OriaCoreShutdownError } from './shutdown-error';
import { redactSecrets } from '../../shared/secret-redaction';
import { nodeOriaCoreProcessFactory, type OriaCoreProcessFactory } from './process-factory';
import { currentProcessStartMarker, parentWatchdogEnv } from './parent-watchdog-env';
import { sanitizeOriaCorePythonEnvironment } from './python-env';
import { resolveDesktopClientIds } from './desktop-oauth-clients';
import {
  persistSidecarOwnership,
  reapPersistedSidecars,
  recordOriaCoreSidecarPid,
  releaseOriaCoreSidecarPid,
  type SidecarOwnership,
} from './sidecar-pids';
import type { OriaCoreRuntimePaths } from './types';

/**
 * On-demand headless REST backend for the Oria Core capability hubs.
 *
 * Prefer the ready gateway's authenticated dashboard API. A legacy gateway or
 * an unserved profile can still use a lazy loopback `hermes serve` with its
 * own ephemeral X-Oria-Core-Session-Token.
 *
 * Every spawn arms the official oria_core_cli parent-death watchdog with this
 * process's identity (R13-D01): if a quit race ever reparents the serve
 * process anyway, it reaps itself within the watchdog poll instead of
 * lingering until manual cleanup.
 */

const READY_RE = /^(?:ORIA_CORE|HERMES)_(?:BACKEND|DASHBOARD)_READY port=(\d+)$/m;

export interface OriaCoreRestEndpoint {
  baseUrl: string;
  token: string;
  tokenHeader?: 'X-Oria-Core-Gateway-Ticket';
  redirect?: 'error';
  /** A cached fallback can lose its child while a caller awaits resolution. */
  assertCurrent?: () => void;
}

export class OriaCoreRestSidecar {
  private readonly processFactory: OriaCoreProcessFactory;
  private readonly readinessTimeoutMs: number;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly desktopClientIds: NodeJS.ProcessEnv;
  private child: ChildProcessWithoutNullStreams | null = null;
  private endpoint: OriaCoreRestEndpoint | null = null;
  private pending: Promise<OriaCoreRestEndpoint> | null = null;
  /** Settles when the in-flight start() has spawned (or failed) and been reaped. */
  private startSettled: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  /** Bumped by every stop(); a start that spawns across the bump self-kills. */
  private stopEpoch = 0;
  private stopping = false;
  /** Terminal: close() ran; no later getEndpoint() may ever spawn again. */
  private readonly shutdown = new AbortController();

  get shutdownSignal(): AbortSignal {
    return this.shutdown.signal;
  }
  private stderrTail = '';

  constructor(
    private readonly input: {
      paths: OriaCoreRuntimePaths;
      instance: OriaCoreInstance;
      processFactory?: OriaCoreProcessFactory;
      gatewayEndpoint?: (
        profile: string | null | undefined,
        shutdownSignal: AbortSignal
      ) => Promise<OriaCoreRestEndpoint | null>;
      readinessTimeoutMs?: number;
      environment?: NodeJS.ProcessEnv;
      isPackaged?: boolean;
    }
  ) {
    this.processFactory = input.processFactory ?? nodeOriaCoreProcessFactory;
    this.readinessTimeoutMs = input.readinessTimeoutMs ?? 45_000;
    // ORIA_CORE_DESKTOP must never leak in: it would enable the backend's own
    // cron ticker and desktop-dist paths. This sidecar is REST-only.
    const source = input.environment ?? process.env;
    this.desktopClientIds = resolveDesktopClientIds(source, input.isPackaged ?? false);
    const environment = sanitizeOriaCorePythonEnvironment(source, input.instance);
    delete environment.ORIA_CORE_DESKTOP;
    delete environment.ORIA_CORE_SERVE_HEADLESS;
    delete environment.ORIA_CORE_DASHBOARD_SESSION_TOKEN;
    // Parent-watchdog identity is never inherited: it must name the process
    // that spawned THIS sidecar. A stale half-specified marker/nonce pair
    // would disarm the watchdog; a stale complete one would arm it against
    // the wrong process (a healthy serve can self-exit on a conclusive
    // marker mismatch). start() injects the fresh identity per spawn.
    delete environment.ORIA_CORE_PARENT_PID;
    delete environment.ORIA_CORE_PARENT_START_MARKER;
    delete environment.ORIA_CORE_PARENT_NONCE;
    delete environment.ORIA_CORE_SPAWN;
    this.environment = environment;
  }

  getEndpoint(profile?: string | null): Promise<OriaCoreRestEndpoint> {
    if (this.shutdownSignal.aborted) return Promise.reject(this.shutdownSignal.reason);
    if (this.stopping) {
      return Promise.reject(new Error('Oria Core REST sidecar is stopping; refusing to spawn'));
    }
    if (!this.input.gatewayEndpoint) return this.fallbackEndpoint();
    const epoch = this.stopEpoch;
    return this.input.gatewayEndpoint(profile, this.shutdownSignal).then((endpoint) => {
      this.shutdownSignal.throwIfAborted();
      if (this.stopEpoch !== epoch || this.stopping) {
        throw new Error('Oria Core REST backend stopped during endpoint resolution');
      }
      return endpoint ?? this.fallbackEndpoint();
    });
  }

  private fallbackEndpoint(): Promise<OriaCoreRestEndpoint> {
    if (this.endpoint) return Promise.resolve(this.endpoint);
    if (!this.pending) {
      let releaseSettled!: () => void;
      const settled = new Promise<void>((resolve) => {
        releaseSettled = resolve;
      });
      this.startSettled = settled;
      const started = this.start();
      const wrapped = started.finally(() => {
        if (this.startSettled === settled) this.startSettled = null;
        releaseSettled();
        // Only clear OUR registration: a stop() may have already handed the
        // slot to a newer start, which must not be dropped on the floor.
        if (this.pending === wrapped) this.pending = null;
      });
      this.pending = wrapped;
    }
    return this.pending;
  }

  /**
   * Terminal stop (app shutdown / composition closing): after this resolves
   * no getEndpoint() may ever spawn again. Ordinary stop() stays resumable
   * because maintenance (import/restore) stops the runtime and later hub
   * reads must be able to pull the sidecar back up.
   */
  async close(options: { graceMs?: number } = {}): Promise<void> {
    // Abort Python ticket helpers before the composition waits for their callers.
    this.shutdown.abort(
      new OriaCoreShutdownError('Oria Core REST sidecar is stopping; refusing to spawn')
    );
    await this.stop(options);
  }

  async stop(options: { graceMs?: number } = {}): Promise<void> {
    this.stopping = true;
    this.stopEpoch += 1;
    this.endpoint = null;
    if (this.stopPromise) return this.stopPromise;
    const graceMs = options.graceMs ?? 3_000;
    const run = (async () => {
      const pending = this.pending;
      this.pending = null;
      // Own rejection handler: killing the child settles the start with a
      // failure the getEndpoint() caller handles; stop() must not add an
      // unhandled-rejection window of its own.
      if (pending) pending.catch(() => undefined);
      const reapAssigned = async () => {
        const child = this.child;
        if (!child) return;
        this.child = null;
        await this.killChild(child, graceMs);
      };
      // A child that already spawned is reaped immediately — never wait out
      // the readiness timeout for a process this stop() owns.
      await reapAssigned();
      // An in-flight start that had not reached spawn yet settles by failing
      // or by spawning across the stop epoch (it self-kills below), so no
      // unclaimed child can outlive this stop.
      if (this.startSettled) await this.startSettled;
      await reapAssigned();
      if (pending) await pending.catch(() => undefined);
    })();
    this.stopPromise = run;
    try {
      await run;
    } finally {
      this.stopPromise = null;
      if (!this.shutdownSignal.aborted) this.stopping = false;
    }
  }

  private killChild(child: ChildProcessWithoutNullStreams, graceMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
      timer.unref?.();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  private ownershipReap?: Promise<void>;

  private get ownershipDirectory(): string {
    return join(this.input.instance.controlDir, 'rest-sidecars');
  }

  private async ownershipHelper<T>(args: string[], signal: AbortSignal): Promise<T> {
    const { paths } = this.input;
    const { stdout } = await promisify(execFile)(
      paths.pythonExecutable,
      ['-I', '-m', 'gateway.desktop_daemon', ...args],
      {
        cwd: paths.workingDirectory,
        env: { ...this.environment, ORIA_CORE_PYTHON_SRC_ROOT: paths.sourceRoot },
        timeout: 2_000,
        signal,
        maxBuffer: 16 * 1024,
        windowsHide: true,
      }
    );
    return JSON.parse(stdout) as T;
  }

  private async start(): Promise<OriaCoreRestEndpoint> {
    const epoch = this.stopEpoch;
    if (!this.input.processFactory) {
      this.ownershipReap ??= reapPersistedSidecars(
        this.ownershipDirectory,
        (entry, signal) =>
          this.ownershipHelper<boolean>(['reap-sidecar', JSON.stringify(entry)], signal),
        this.shutdownSignal
      ).catch(() => console.warn('[OriaEngine] Could not read REST sidecar ownership records'));
      await this.ownershipReap;
      this.shutdownSignal.throwIfAborted();
      if (this.stopEpoch !== epoch || this.stopping)
        throw new Error('Oria Core REST sidecar stopped');
    }
    const { paths } = this.input;
    const token = randomBytes(32).toString('base64url');
    this.stderrTail = '';
    const child = this.processFactory.spawn(
      paths.pythonExecutable,
      ['-I', '-m', 'oria_core_cli.main', 'serve', '--host', '127.0.0.1', '--port', '0'],
      {
        cwd: paths.workingDirectory,
        env: {
          ...sanitizeOriaCorePythonEnvironment(this.environment, this.input.instance),
          ...this.desktopClientIds,
          ORIA_CORE_PYTHON_SRC_ROOT: paths.sourceRoot,
          ORIA_CORE_SERVE_HEADLESS: '1',
          ORIA_CORE_DASHBOARD_SESSION_TOKEN: token,
          // Official parent-death watchdog identity (R13-D01 F1): PID-only
          // on macOS/Linux, marker+nonce only where a `winms:` marker can
          // match the backend's own probe. Never a half-specified pair.
          ...parentWatchdogEnv(
            process.pid,
            currentProcessStartMarker(),
            randomBytes(16).toString('hex')
          ),
        },
        shell: false,
      }
    );
    this.child = child;
    recordOriaCoreSidecarPid(child.pid ?? 0);
    if (child.pid !== undefined && !this.input.processFactory) {
      let exited = false;
      let release: (() => Promise<void>) | undefined;
      child.once('exit', () => {
        exited = true;
        void release?.();
      });
      void this.ownershipHelper<SidecarOwnership | null>(
        ['record-sidecar', String(child.pid), String(process.pid)],
        this.shutdownSignal
      )
        .then(async (entry) => {
          if (entry === null || exited) return;
          release = await persistSidecarOwnership(this.ownershipDirectory, entry);
          if (exited) await release();
        })
        .catch(() => {});
    }
    return new Promise<OriaCoreRestEndpoint>((resolve, reject) => {
      let settled = false;
      let stdoutBuffer = '';
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimeout);
        // stop() detaches the child before SIGTERM and owns its escalation timer.
        if (this.child === child) {
          this.child = null;
          child.kill('SIGKILL');
        }
        // Every failure reason goes out through here — some embed raw stderr
        // or spawn-error text, so scrub credentials before rejecting.
        reject(
          this.shutdownSignal.aborted
            ? this.shutdownSignal.reason
            : new Error(redactSecrets(message))
        );
      };
      const readyTimeout = setTimeout(() => {
        fail(
          `Oria Core REST sidecar timed out after ${this.readinessTimeoutMs}ms${
            this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : ''
          }`
        );
      }, this.readinessTimeoutMs);
      readyTimeout.unref?.();

      const stopped = () =>
        this.child !== child ||
        this.stopEpoch !== epoch ||
        this.stopping ||
        this.shutdownSignal.aborted;
      if (stopped()) {
        // stop()/close() took over while this spawn was landing (a stop()
        // re-entered from the factory, or completed across our own spawn):
        // reap immediately instead of orphaning, then settle the start.
        releaseOriaCoreSidecarPid(child.pid ?? 0);
        fail('Oria Core REST sidecar was stopped before it became ready');
        return;
      }

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuffer = `${stdoutBuffer}${chunk.toString('utf8')}`.slice(-64 * 1024);
        const match = READY_RE.exec(stdoutBuffer);
        if (!match || settled) return;
        // Buffered stdout may still deliver READY between SIGTERM and exit.
        if (stopped()) {
          fail('Oria Core REST sidecar was stopped before it became ready');
          return;
        }
        const port = Number(match[1]);
        if (!Number.isInteger(port) || port <= 0) {
          fail('Oria Core REST sidecar announced an invalid port');
          return;
        }
        settled = true;
        clearTimeout(readyTimeout);
        this.endpoint = {
          baseUrl: `http://127.0.0.1:${port}`,
          token,
          assertCurrent: () => {
            this.shutdownSignal.throwIfAborted();
            if (stopped()) throw new Error('Oria Core REST sidecar stopped before dispatch');
          },
        };
        resolve(this.endpoint);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        this.stderrTail = `${this.stderrTail}${chunk.toString('utf8')}`.slice(-64 * 1024);
      });
      child.once('error', (error) => {
        fail(`Oria Core REST sidecar failed to spawn: ${error.message}`);
      });
      child.once('exit', (exitCode) => {
        releaseOriaCoreSidecarPid(child.pid ?? 0);
        // A failed boot can emit exit after its replacement is already ready.
        if (this.child === child) {
          this.child = null;
          this.endpoint = null;
        }
        fail(
          `Oria Core REST sidecar exited with code ${String(exitCode)}${
            this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : ''
          }`
        );
      });
    });
  }
}
