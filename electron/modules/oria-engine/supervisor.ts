import {
  GATEWAY_STARTUP_MS,
  GATEWAY_UPGRADE_MS,
  STARTUP_RECOVERY_MS,
} from '../../shared/startup-budgets';
import { OriaCoreShutdownError, OriaCoreTransportClosedError } from './shutdown-error';
import { StringDecoder } from 'node:string_decoder';
import type { VaultStreamRedactor } from '../secret-vault/redactor';
import { type OriaCoreInstance } from './instance';
import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import type { DaemonProcessIdentity } from '../daemon-sync/daemon-probe';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import {
  constants,
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import * as electron from 'electron';
import {
  registerComputerUseEmergencyStopListener,
  trackGatewayComputerUse,
} from '../computer-use/service';
import { decideGatewayStartupMode, type GatewayStartupDecision } from '../daemon-sync/daemon-probe';
import { publishDaemonSyncMode } from '../daemon-sync/runtime-mode';

import {
  appendCrashReport,
  buildCrashReport,
  readCrashReports,
  resolveCrashForensicsPath,
  type OriaCoreCrashReport,
} from './crash-forensics';
import { redactSecrets } from '../../shared/secret-redaction';
import { GATEWAY_FRAME_BYTES, GatewayWebSocket, type GatewayTransport } from './gateway-websocket';
import { mintGatewayHttpEndpoint } from './gateway-http';
import {
  OriaCoreJsonRpcClient,
  OriaCoreJsonRpcError,
  OriaCoreRpcTimeoutError,
  type OriaCoreServerRequest,
} from './json-rpc-client';
import { nodeOriaCoreProcessFactory, type OriaCoreProcessFactory } from './process-factory';
import { resolveOriaCoreCuaDriverCommand, sanitizeOriaCorePythonEnvironment } from './python-env';
import { resolveDesktopClientIds } from './desktop-oauth-clients';
import { OriaCoreMessagingSdkManager } from './messaging-sdk';
import type { OriaCoreGatewayEvent, OriaCoreRpcMethod } from './protocol';
import { decideRestart } from './restart-policy';
import { InFlightRpcDeduper } from './rpc-dedupe';
import type { OriaCoreRuntimeIdentity, OriaCoreRuntimePaths } from './types';

export type OriaCoreSupervisorState =
  'stopped' | 'starting' | 'ready' | 'stopping' | 'restarting' | 'crashed' | 'invalid';

/**
 * Why the gateway is durably stopped (session-only, never journaled):
 * - `restore-failed`: the last backup restore failed, so F-2 keeps the
 *   gateway down and the user needs an explicit start entry.
 * - `user`: the runtime was initialized and already stopped before
 *   maintenance (a deliberate user stop), so it must stay stopped.
 * - `import-failed`: an import/reimport failed after the gateway was stopped
 *   for it; the original instance is kept and the user starts manually.
 * Cleared on a successful explicit gateway start.
 */
export type OriaCoreRuntimeStopReason = 'restore-failed' | 'user' | 'import-failed';

export interface OriaCoreRuntimeStatus {
  state: OriaCoreSupervisorState;
  version: string;
  commit: string;
  pid?: number;
  failure?: { code: string; message: string; exitCode?: number | null };
  /** Attempts of the bounded automatic soft-restart ladder (0 outside one). */
  restartAttempt?: number;
  /** Forensics of the last crash that reached `crashed` (restarts exhausted). */
  lastCrash?: OriaCoreCrashReport;
  /** Session-only stop marker; see {@link OriaCoreRuntimeStopReason}. */
  stopReason?: OriaCoreRuntimeStopReason;
  /** Present only for a ready peer that advertised its application protocol. */
  wire?: {
    version: number;
    scopedRpeDeterministicRecovery?: boolean;
    fastPing: boolean;
    sessionEventsSince?: boolean;
    receiptByInput?: boolean;
    receiptScope?: string;
  };
  capabilities?: {
    perSessionExclusiveSubmit: boolean;
    declinesNotShown: boolean;
    canonicalClarifyBatch: boolean;
  };
}

const GATEWAY_WIRE_VERSION = 1;

/** An absent offer is a legacy gateway. A malformed or disjoint offer cannot downgrade to legacy. */
function selectGatewayWire(
  payload: unknown,
  websocket: boolean
): OriaCoreRuntimeStatus['wire'] | null {
  if (!payload || typeof payload !== 'object' || !('wire' in payload)) return undefined;
  const offer = payload.wire;
  if (!offer || typeof offer !== 'object' || Array.isArray(offer)) return null;
  const { min_version: min, max_version: max, features = [] } = offer as Record<string, unknown>;
  if (
    typeof min !== 'number' ||
    !Number.isSafeInteger(min) ||
    min < 1 ||
    min > GATEWAY_WIRE_VERSION ||
    typeof max !== 'number' ||
    !Number.isSafeInteger(max) ||
    max < GATEWAY_WIRE_VERSION ||
    !Array.isArray(features) ||
    !features.every((feature) => typeof feature === 'string')
  )
    return null;
  const canonical =
    websocket && 'session_authority' in payload && payload.session_authority === true;
  const scope = 'receipt_scope' in offer ? offer.receipt_scope : undefined;
  const receipts = canonical && features.includes('prompt.receipt.by_input');
  if (receipts && (typeof scope !== 'string' || !/^[0-9a-f]{64}$/.test(scope))) return null;
  return {
    version: GATEWAY_WIRE_VERSION,
    ...(canonical &&
      features.includes('oria.rpe.deterministic_recovery') && {
        scopedRpeDeterministicRecovery: true,
      }),
    fastPing: websocket && features.includes('gateway.ping'),
    ...(canonical && features.includes('session.events.since') && { sessionEventsSince: true }),
    ...(receipts && typeof scope === 'string' && { receiptByInput: true, receiptScope: scope }),
  };
}

/**
 * One sanitized spawn error for every sink (client.close, the start()
 * rejection): a raw spawn error can embed credentials (an env echo, a path
 * with a token), so only the redacted message and safe structured
 * properties (`code`) survive — never the original error object.
 */
function sanitizeSpawnError(error: unknown): Error {
  const source = error instanceof Error ? error : new Error(String(error));
  const safe = new Error(redactSecrets(source.message));
  const code = (source as NodeJS.ErrnoException).code;
  if (typeof code === 'string') {
    (safe as NodeJS.ErrnoException).code = redactSecrets(code);
  }
  return safe;
}

/** How long a ready gateway must stay up before the crash-loop ladder resets. */
const STABLE_MS = 60_000;
export const ORIA_CORE_RPC_TIMEOUT_MS = 60_000;
const TERMINATE_GRACE_MS = 2_000;
// These operations can legitimately await inference, user auth or downloads.
const LONG_RUNNING_RPC_METHODS = new Set([
  'prompt.submit',
  'session.submit',
  'session.create',
  'session.resume',
  'session.branch',
  'session.workspace.move',
  'composer.rewrite',
  'command.dispatch',
  'model.provider.test',
  'model.custom.test',
  'model.session.repair',
]);
const LONG_RUNNING_RPC_PREFIXES = [
  'turn.',
  'hub.',
  'install',
  'model.auth',
  'skills.install',
  'session.semantic_archive.',
];
export function isOriaCoreRpcTimeoutExempt(method: string): boolean {
  return (
    LONG_RUNNING_RPC_METHODS.has(method) ||
    LONG_RUNNING_RPC_PREFIXES.some((prefix) => method.startsWith(prefix))
  );
}
// The transport has its own timer and cannot disable it. Keep that safety bound
// at Node's maximum timer delay; the supervisor owns the ordinary request fuse.
const TRANSPORT_LONG_REQUEST_TIMEOUT_MS = 2_147_483_647;
const WAKE_GRACE_MS = 15_000;
const WAKE_PROBE_TIMEOUT_MS = 8_000;
const KEEPALIVE_MS = 15_000;
const RECONNECT_READY_TIMEOUT_MS = 8_000;
// Direct attachment includes discovery, HTTP upgrade and a bounded Vault handshake.
const DIRECT_ATTACH_TIMEOUT_MS = RECONNECT_READY_TIMEOUT_MS + GATEWAY_UPGRADE_MS + 10_000;
const MANAGED_WORKTREE_AUTH_ENV = 'ORIA_CORE_DESKTOP_WORKTREE_SECRET';

interface OriaCoreReadyConnection {
  client: OriaCoreJsonRpcClient;
  epoch: number;
}

/** A cancelled HTTP caller must not cancel other callers' shared readiness wait. */
async function waitForGrantConnection(pending: Promise<unknown>, signal?: AbortSignal) {
  if (!signal) return pending;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

interface OriaCoreReadinessBarrier {
  promise: Promise<OriaCoreReadyConnection>;
  resolve: (connection: OriaCoreReadyConnection) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
}

interface OriaCoreChildLifecycle {
  exited: boolean;
  waitForExit: Promise<void>;
  terminationTimer: NodeJS.Timeout | null;
  terminationDeadline: number | null;
  termSent: boolean;
}

function readOrCreateWorktreeKey(controlDir: string): string {
  mkdirSync(controlDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(controlDir, 'managed-worktree.key');
  const temporary = path.join(controlDir, `worktree-key-${randomUUID()}.tmp`);
  function readKey() {
    const fd = openSync(keyPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const key = readFileSync(fd, 'utf8');
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('Invalid Oria Core worktree key');
      return key;
    } finally {
      closeSync(fd);
    }
  }
  try {
    return readKey();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try {
    writeFileSync(temporary, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
    try {
      linkSync(temporary, keyPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  return readKey();
}

const MANAGED_WORKTREE_AUTH_TTL_MS = 30_000;

interface ManagedWorktreeAuthorization {
  version: 1;
  nonce: string;
  expiresAt: number;
  profile: string | null;
  projectId: string;
  cwd: string;
  gitCommonDir: string;
  signature: string;
}

const legacyVaultMethods = new Set([
  'oria.vault.execution',
  'oria.vault.execution.release',
  'oria.vault.redact',
  'oria.vault.stream.open',
  'oria.vault.stream.push',
  'oria.vault.stream.close',
]);

export function usesStandardOriaCoreGateway(environment: NodeJS.ProcessEnv): boolean {
  const transport = environment.NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT;
  return transport === undefined || transport === 'canonical';
}

export class OriaCoreRuntimeSupervisor {
  private readonly processFactory: OriaCoreProcessFactory;
  private readonly readinessTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly desktopClientIds: NodeJS.ProcessEnv;
  private readonly useStandardGateway: boolean;
  private readonly forensicsPath: string;
  private readonly stableMs: number;
  private readonly autoRestart: boolean;
  private readonly identity: OriaCoreRuntimeIdentity;
  private readonly statusListeners = new Set<(status: OriaCoreRuntimeStatus) => void>();
  private serverRequestHandler?: (request: OriaCoreServerRequest) => boolean;
  private readonly eventListeners = new Set<(event: OriaCoreGatewayEvent) => void>();
  private readonly sessionProfiles = new Map<string, string>();
  private status: OriaCoreRuntimeStatus;
  private daemonStartupMode: GatewayStartupDecision['mode'] = 'embedded-fallback';
  private daemonProbe: AbortController | null = null;
  private daemonDrainPending = false;
  private daemonDrainAttempts = 0;
  private daemonPid: number | undefined;
  private child: ChildProcessWithoutNullStreams | null = null;
  private transport: GatewayTransport | null = null;
  private readonly childLifecycles = new WeakMap<
    ChildProcessWithoutNullStreams,
    OriaCoreChildLifecycle
  >();
  private client: OriaCoreJsonRpcClient | null = null;
  private readonly rpcDeduper = new InFlightRpcDeduper();
  private stderrTail = '';
  private restartPending = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartSchedule = 0;
  private stopping = false;
  private shutdownError?: OriaCoreShutdownError;
  private spawnEpoch = 0;
  private restartAttempt = 0;
  private recentRestarts: number[] = [];
  private lastCrash: OriaCoreCrashReport | null = null;
  private forensicsTail: Promise<void> = Promise.resolve();
  private managedWorktreeSecret: string | null = null;
  private readinessBarrier: OriaCoreReadinessBarrier | null = null;
  private messagingSdk: OriaCoreMessagingSdkManager | null = null;
  private wakeGraceUntil = 0;
  private suspended = false;
  private listeningForResume = false;
  private healthProbe: { waking: boolean } | null = null;
  // A reconnect may rejoin a running turn. A different desktop instance must
  // never inherit its private reverse RPCs, even for the same OS account.
  private vaultContinuity = randomBytes(32).toString('hex');

  private readonly wakeListeners = new Set<() => void>();

  get promptOutboxDirectory() {
    return this.useStandardGateway
      ? path.join(this.input.instance.controlDir, 'prompt-outbox')
      : undefined;
  }

  onValidatedWake(listener: () => void) {
    this.wakeListeners.add(listener);
    return () => this.wakeListeners.delete(listener);
  }

  private readonly handleSuspend = (): void => {
    if (
      this.useStandardGateway &&
      ['ready', 'starting', 'restarting'].includes(this.status.state)
    ) {
      this.suspended = true;
      this.healthProbe = null;
    }
  };

  private readonly handleResume = (): void => {
    this.suspended = false;
    if (!this.useStandardGateway || this.stopping) return;
    if (!['ready', 'starting', 'restarting'].includes(this.status.state)) return;
    this.wakeGraceUntil = Date.now() + WAKE_GRACE_MS;
    void this.checkConnection(true);
  };

  /** One probe per connection, shared by wake, periodic checks and RPC timeouts. */
  private async checkConnection(waking = false) {
    const client = this.client;
    const transport = this.transport;
    const epoch = this.spawnEpoch;
    if (!client || !transport || this.suspended || this.stopping || this.status.state !== 'ready')
      return;
    if (this.healthProbe) {
      // Resume can race an ordinary heartbeat. Share its result, including
      // the validated wake notification and attach-only recovery window.
      this.healthProbe.waking ||= waking;
      return;
    }
    const socket = transport instanceof GatewayWebSocket ? transport : null;
    const probe = { waking };
    this.healthProbe = probe;
    const currentBridge = () =>
      this.healthProbe === probe &&
      this.client === client &&
      this.transport === transport &&
      this.spawnEpoch === epoch &&
      this.status.state === 'ready' &&
      !this.stopping &&
      !this.suspended;
    try {
      for (let attempt = 0; attempt < 2 && currentBridge(); attempt++) {
        const revision = socket?.inboundRevision;
        try {
          // The canonical WS reader answers ping outside the serial method
          // queue. A capabilities request can sit behind an expensive list.
          await client.request(
            socket && (this.status.wire?.fastPing ?? true)
              ? 'gateway.ping'
              : 'gateway.capabilities',
            {},
            WAKE_PROBE_TIMEOUT_MS
          );
          if (probe.waking) {
            for (const listener of [...this.wakeListeners]) {
              if (!currentBridge()) break;
              try {
                listener();
              } catch {
                console.warn('[OriaEngine] Gateway wake subscriber failed');
              }
            }
          }
          return;
        } catch {
          if (socket && (socket.lifetime.signal.aborted || socket.inboundRevision !== revision))
            return;
        }
      }
      if (currentBridge()) {
        // Two probe timeouts can outlast the original attach-only grace.
        if (probe.waking) this.wakeGraceUntil = Date.now() + WAKE_GRACE_MS;
        console.warn('[OriaEngine] Gateway missed both health checks, reconnecting');
        if (socket) await socket.fail('heartbeat-timeout');
        else await transport.disconnect();
      }
    } catch {
      console.warn('[OriaEngine] Gateway transport could not disconnect cleanly');
    } finally {
      if (this.healthProbe === probe) this.healthProbe = null;
    }
  }

  constructor(
    private readonly input: {
      paths: OriaCoreRuntimePaths;
      instance: OriaCoreInstance;
      identity: OriaCoreRuntimeIdentity;
      /** A stdio JSON-RPC peer (legacy and test fixtures). */
      processFactory?: OriaCoreProcessFactory;
      profileVaultAvailable?: () => boolean;
      prepareGateway?: () => void;
      createStderrRedactor?: () => VaultStreamRedactor;
      readinessTimeoutMs?: number;
      /** Hang fuse for ordinary RPCs, independent of startup readiness. */
      requestTimeoutMs?: number;
      environment?: NodeJS.ProcessEnv;
      isPackaged?: boolean;
      /** Test hook overriding the restart ladder (window/count/backoff). */
      restartPolicy?: { maxRestarts?: number; windowMs?: number; backoffMs?: number[] };
      /** Test hook overriding the stable-ready window that resets the ladder. */
      stableMs?: number;
      /** Disable the bounded soft-restart ladder (used by tests of the raw crash path). */
      autoRestart?: boolean;
    }
  ) {
    this.identity = { ...input.identity };
    this.status = { state: 'stopped', ...this.identity };
    this.processFactory = input.processFactory ?? nodeOriaCoreProcessFactory;
    this.autoRestart = input.autoRestart ?? true;
    this.requestTimeoutMs = input.requestTimeoutMs ?? ORIA_CORE_RPC_TIMEOUT_MS;
    if (
      !Number.isFinite(this.requestTimeoutMs) ||
      this.requestTimeoutMs <= 0 ||
      this.requestTimeoutMs > TRANSPORT_LONG_REQUEST_TIMEOUT_MS
    ) {
      throw new Error('requestTimeoutMs must be a positive supported timer delay');
    }
    const source = input.environment ?? process.env;
    this.desktopClientIds = resolveDesktopClientIds(source, input.isPackaged ?? false);
    const environment = sanitizeOriaCorePythonEnvironment(source, input.instance);
    this.environment = environment;
    this.useStandardGateway = usesStandardOriaCoreGateway(environment);
    this.readinessTimeoutMs =
      input.readinessTimeoutMs ?? (this.useStandardGateway ? GATEWAY_STARTUP_MS : 30_000);
    this.forensicsPath = resolveCrashForensicsPath({
      instance: input.instance,
    });
    this.stableMs = input.stableMs ?? STABLE_MS;
  }

  getStatus(): OriaCoreRuntimeStatus {
    return structuredClone(this.status);
  }

  private profileVaultNegotiated = false;

  async hasProfileVault(): Promise<boolean> {
    if (this.readinessBarrier) await this.readinessBarrier.promise;
    return this.status.state === 'ready' && this.profileVaultNegotiated;
  }

  getDaemonStartupMode(): GatewayStartupDecision['mode'] {
    return this.daemonStartupMode;
  }

  async getGatewayRestEndpoint(profile?: string | null, shutdownSignal?: AbortSignal) {
    if (!this.useStandardGateway || this.input.processFactory) return null;
    if (this.readinessBarrier)
      await waitForGrantConnection(
        this.readinessBarrier.promise.catch(() => undefined),
        shutdownSignal
      );
    shutdownSignal?.throwIfAborted();
    const transport = this.transport;
    if (
      this.status.state !== 'ready' ||
      !(transport instanceof GatewayWebSocket) ||
      !transport.httpOwner
    ) {
      return null;
    }
    const owner = transport.httpOwner;
    const continuity = this.vaultContinuity;
    const issue = async (socket: GatewayWebSocket, current: typeof owner) => {
      const endpoint = await mintGatewayHttpEndpoint(
        this.input.paths,
        this.environment,
        current,
        profile,
        shutdownSignal
          ? AbortSignal.any([socket.lifetime.signal, shutdownSignal])
          : socket.lifetime.signal
      );
      shutdownSignal?.throwIfAborted();
      socket.lifetime.signal.throwIfAborted();
      if (this.transport !== socket || this.status.state !== 'ready') {
        throw new OriaCoreTransportClosedError('Gateway HTTP owner disconnected');
      }
      return endpoint;
    };
    // The gateway can drop again while the first replacement ticket is
    // being minted. Follow at most two reconnects before any HTTP is sent.
    // Every attempt must still address the original daemon, vault and profile.
    let socket = transport;
    for (let attempt = 0; ; attempt++) {
      try {
        return await issue(socket, owner);
      } catch (error) {
        shutdownSignal?.throwIfAborted();
        const lifetime = socket.lifetime.signal;
        if (!lifetime.aborted || error !== lifetime.reason || this.stopping || this.shutdownError)
          throw error;
        if (attempt >= 2) throw new OriaCoreTransportClosedError('Gateway HTTP owner disconnected');
        await waitForGrantConnection(socket.disconnect(), shutdownSignal);
        if (this.readinessBarrier)
          await waitForGrantConnection(this.readinessBarrier.promise, shutdownSignal);
        shutdownSignal?.throwIfAborted();
        const next = this.transport;
        if (
          this.status.state !== 'ready' ||
          this.stopping ||
          this.shutdownError ||
          this.vaultContinuity !== continuity ||
          !(next instanceof GatewayWebSocket) ||
          next === socket ||
          next.httpOwner?.instanceId !== owner.instanceId ||
          next.httpOwner.origin !== owner.origin
        ) {
          throw new OriaCoreTransportClosedError('Gateway HTTP owner disconnected');
        }
        socket = next;
      }
    }
  }

  private getMessagingSdk(): OriaCoreMessagingSdkManager {
    this.messagingSdk ??= new OriaCoreMessagingSdkManager({
      paths: this.input.paths,
      instance: this.input.instance,
      environment: this.environment,
    });
    return this.messagingSdk;
  }

  getMessagingDependencies(platformIds: string[]) {
    return this.getMessagingSdk().detect(platformIds);
  }

  installMessagingDependencies(platformId: string) {
    return this.getMessagingSdk().install(platformId);
  }

  /**
   * Persisted forensics for the repair gate (newest last). Reads are capped
   * and tolerate a missing/corrupt log.
   */
  readCrashForensics(limit?: number): Promise<OriaCoreCrashReport[]> {
    return readCrashReports(this.forensicsPath, limit);
  }

  async start(): Promise<OriaCoreRuntimeStatus> {
    if (this.shutdownError) throw this.shutdownError;
    if (this.status.state === 'ready') return this.getStatus();
    if (
      this.status.state === 'starting' ||
      this.status.state === 'stopping' ||
      this.status.state === 'restarting'
    ) {
      throw new Error(`Cannot start Oria Core while ${this.status.state}`);
    }

    // A fresh user-initiated start ends any crash loop: clear the ladder and
    // the last-crash evidence before spawning.
    this.restartAttempt = 0;
    this.recentRestarts = [];
    this.lastCrash = null;
    this.listenForResume();

    this.daemonStartupMode = 'embedded-fallback';
    this.daemonPid = undefined;
    this.daemonDrainPending = false;
    this.daemonDrainAttempts = 0;
    let reconnectOnly = false;
    const instanceDir = this.input.instance.userDataPath;
    const descriptorPath = path.join(instanceDir, 'daemon.json');
    if (this.useStandardGateway) {
      let hasDescriptor = false;
      try {
        hasDescriptor = lstatSync(descriptorPath, { throwIfNoEntry: false })?.isFile() ?? false;
      } catch {
        // An inaccessible descriptor must never prevent ordinary startup.
      }
      if (hasDescriptor) {
        const probe = new AbortController();
        this.daemonProbe = probe;
        this.setStatus({ state: 'starting' });
        try {
          const decision = await decideGatewayStartupMode({
            descriptorPath,
            expectedInstanceDir: instanceDir,
            appEngineVersion: this.identity.version,
            appCodeSha: this.identity.commit,
            processIdentity: (pid) =>
              this.runDaemonHelper<DaemonProcessIdentity>(
                ['identity', String(pid)],
                probe.signal,
                2_000
              ).catch(() => ({})),
            isPidAlive(pid) {
              try {
                process.kill(pid, 0);
                return true;
              } catch {
                return false;
              }
            },
            async isHealthOk({ apiOrigin }) {
              const response = await fetch(new URL('/health', apiOrigin), {
                redirect: 'error',
                signal: AbortSignal.any([probe.signal, AbortSignal.timeout(200)]),
              });
              void response.body?.cancel().catch(() => {});
              return response.ok;
            },
          });
          if (this.daemonProbe === probe) {
            this.daemonStartupMode = decision.mode;
            reconnectOnly = decision.mode !== 'embedded-fallback';
            if (decision.mode !== 'embedded-fallback') this.daemonPid = decision.descriptor.pid;
            if (decision.mode === 'drain-and-restart') {
              const { pid, instanceId, startTime, bootEpoch } = decision.descriptor;
              const result = await this.runDaemonHelper<'ensure' | 'attach' | 'draining'>(
                ['coordinate', String(pid), instanceId, JSON.stringify([startTime, bootEpoch])],
                probe.signal,
                9_000
              ).catch(() => 'attach' as const);
              // The private discovery check is the authority for whether an owner is absent.
              reconnectOnly = result !== 'ensure';
              if (this.daemonProbe === probe) this.daemonDrainPending = result === 'draining';
            }
          }
        } catch {
          // An unavailable health endpoint is equivalent to an unhealthy daemon.
        }
        if (this.daemonProbe !== probe)
          throw this.shutdownError ?? new Error('Oria Engine startup cancelled');
        this.daemonProbe = null;
      }
    }
    console.info(`[OriaEngine] startupMode=${this.daemonStartupMode}`);
    return this.spawnGateway(reconnectOnly ? 'attach' : 'bootstrap');
  }

  private async runDaemonHelper<T>(
    args: string[],
    signal: AbortSignal,
    timeout: number
  ): Promise<T> {
    const { paths, instance } = this.input;
    const { stdout } = await promisify(execFile)(
      paths.pythonExecutable,
      ['-I', '-m', 'gateway.desktop_daemon', ...args],
      {
        cwd: paths.workingDirectory,
        env: {
          ...sanitizeOriaCorePythonEnvironment(this.environment, instance),
          ORIA_CORE_PYTHON_SRC_ROOT: paths.sourceRoot,
        },
        signal,
        timeout,
        maxBuffer: 32 * 1024,
        windowsHide: true,
      }
    );
    return JSON.parse(stdout) as T;
  }

  request<T>(method: OriaCoreRpcMethod, params: Record<string, unknown>): Promise<T> {
    return this.rpcDeduper.run(method, params, () => this.dispatchRequest<T>(method, params));
  }

  private async dispatchRequest<T>(
    method: OriaCoreRpcMethod,
    params: Record<string, unknown>
  ): Promise<T> {
    if (this.status.state === 'starting' || this.status.state === 'restarting') {
      const connection = await this.readinessBarrier!.promise;
      // Ready can be followed by stop or another restart before this caller's
      // continuation runs. Never send its request to a replacement connection.
      if (this.client !== connection.client || this.spawnEpoch !== connection.epoch) {
        throw this.shutdownError ?? new Error(`Oria Engine is not ready (${this.status.state})`);
      }
    }
    if (this.status.state !== 'ready' || !this.client || this.stopping) {
      throw this.shutdownError ?? new Error(`Oria Engine is not ready (${this.status.state})`);
    }
    if (
      !this.useStandardGateway &&
      method === 'prompt.submit' &&
      params.attachments !== undefined
    ) {
      return Promise.reject(new Error('Images require the standard Oria Engine.'));
    }
    const issuedAt = new Date();
    this.lastRpc = { method, at: issuedAt.toISOString() };
    // An explicit archive filter includes resumable history in the standard owner's list.
    if (
      this.useStandardGateway &&
      method === 'session.list' &&
      params.archived === undefined &&
      params.title === undefined &&
      params.scope === undefined
    ) {
      params = { ...params, archived: 'exclude' };
    }

    if (method === 'prompt.submit') {
      const { submission_id, ...prompt } = params;
      // The standard owner admits by input_id. Legacy stdio has a closed schema
      // and does not implement durable admission IDs.
      params = this.useStandardGateway
        ? {
            ...prompt,
            input_id: prompt.input_id ?? submission_id ?? randomBytes(16).toString('hex'),
          }
        : prompt;
    }
    if (typeof params.session_id === 'string' && typeof params.profile === 'string') {
      this.sessionProfiles.set(params.session_id, params.profile);
    }
    const client = this.client;
    const transport = this.transport;
    const epoch = this.spawnEpoch;
    // A durable submit only waits for admission. Bound its RPC lifetime even if
    // a receipt wins the race. A legacy submit can still span the entire turn.
    const tracksAdmission =
      method === 'prompt.submit' &&
      this.status.wire?.receiptByInput === true &&
      typeof params.oria_input_digest === 'string';
    if (
      transport instanceof GatewayWebSocket &&
      (tracksAdmission || !isOriaCoreRpcTimeoutExempt(method))
    ) {
      // Expire this ID in the RPC client so a late response cannot poison
      // another turn. Only the independent health check can detach the socket.
      try {
        return await client.request<T>(method, params, this.requestTimeoutMs);
      } catch (error) {
        if (
          error instanceof OriaCoreRpcTimeoutError &&
          this.client === client &&
          this.spawnEpoch === epoch
        ) {
          void this.checkConnection();
        }
        throw error;
      }
    }
    let timeout: NodeJS.Timeout | undefined;
    try {
      const response = client.request<T>(method, params, TRANSPORT_LONG_REQUEST_TIMEOUT_MS);
      if (isOriaCoreRpcTimeoutExempt(method)) return await response;
      return await Promise.race([
        response,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            const error = new Error(
              `Oria Engine RPC ${method} timed out after ${this.requestTimeoutMs}ms; recovering gateway`
            );
            reject(error);
            if (
              this.client === client &&
              this.transport === transport &&
              this.spawnEpoch === epoch &&
              this.status.state === 'ready' &&
              !this.stopping
            ) {
              // Close pending requests immediately, then let handleExit use the
              // existing bounded backoff ladder. Never kill a newer generation.
              client.close(error);
            }
          }, this.requestTimeoutMs);
          timeout.unref?.();
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  async authorizeManagedWorktree(input: {
    cwd: string;
    gitCommonDir: string;
    profile: string | null;
    projectId: string;
  }): Promise<ManagedWorktreeAuthorization> {
    const secret = this.managedWorktreeSecret;
    if (this.status.state !== 'ready' || !secret) {
      throw this.shutdownError ?? new Error(`Oria Engine is not ready (${this.status.state})`);
    }
    const profile = input.profile === null ? null : input.profile.trim().toLowerCase();
    if (profile !== null && !/^(?:default|[a-z0-9][a-z0-9_-]{0,63})$/.test(profile)) {
      throw new Error('Invalid Oria Core managed-worktree Profile');
    }
    if (!input.projectId || /[\0\r\n]/.test(input.projectId)) {
      throw new Error('Invalid Oria Core managed-worktree project id');
    }
    const [cwd, gitCommonDir] = await Promise.all([
      realpath(input.cwd),
      realpath(input.gitCommonDir),
    ]);
    const payload = {
      version: 1 as const,
      nonce: randomUUID(),
      expiresAt: Date.now() + MANAGED_WORKTREE_AUTH_TTL_MS,
      profile,
      projectId: input.projectId,
      cwd,
      gitCommonDir,
    };
    return {
      ...payload,
      signature: createHmac('sha256', secret).update(JSON.stringify(payload)).digest('base64url'),
    };
  }

  /**
   * Terminal quit only. A readiness wait or a long RPC can itself be keeping
   * the call drain open. Give already-dispatched work a chance to finish,
   * then close this connection so the blocked callers can unwind. Keep the
   * remaining time inside the app's 5s deadline for actual transport exit.
   */
  async closeAfterCalls(drained: Promise<void>): Promise<void> {
    this.shutdownError ??= new OriaCoreShutdownError();
    this.cancelPendingRestart();
    if (this.status.state === 'ready') {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          drained,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1_500);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    await this.stop({ graceMs: TERMINATE_GRACE_MS });
  }

  async stop(options: { graceMs?: number } = {}): Promise<void> {
    const probe = this.daemonProbe;
    this.daemonProbe = null;
    probe?.abort();
    this.rpcDeduper.clear();
    this.removeResumeListener();
    this.wakeGraceUntil = 0;
    this.suspended = false;
    this.healthProbe = null;
    this.cancelPendingRestart();
    this.clearStableTimer();
    this.stopping = true;
    this.vaultContinuity = randomBytes(32).toString('hex');
    try {
      const transport = this.transport;
      if (!transport) {
        this.managedWorktreeSecret = null;
        this.setStatus({ state: 'stopped' });
        return;
      }
      if (this.status.state !== 'invalid')
        this.setStatus({ state: 'stopping', pid: transport.pid });
      const graceMs = options.graceMs ?? 5_000;
      await transport.disconnect({ closeStdin: true, graceMs });
      // handleExit may already have published stopped. A subscriber can
      // synchronously start another connection before this await resumes.
      if (this.transport !== transport) return;
      this.client?.close(this.shutdownError ?? new Error('Oria Engine stopped'));
      this.client = null;
      this.transport = null;
      this.managedWorktreeSecret = null;
      this.setStatus({ state: 'stopped' });
    } finally {
      this.stopping = false;
    }
  }

  onStatus(listener: (status: OriaCoreRuntimeStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onGatewayEvent(listener: (event: OriaCoreGatewayEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onServerRequest(handler: (request: OriaCoreServerRequest) => boolean): () => void {
    this.serverRequestHandler = handler;
    return () => {
      if (this.serverRequestHandler === handler) this.serverRequestHandler = undefined;
    };
  }

  replayServerRequests(sessionId: string, snapshot: unknown): void {
    if (this.useStandardGateway) this.client?.replayServerRequests(sessionId, snapshot);
  }

  private lastRpc: { method?: string; at?: string } | null = null;
  private readyAt: number | null = null;
  private stableTimer: NodeJS.Timeout | null = null;

  private clearStableTimer(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  private trackChild(child: ChildProcessWithoutNullStreams): OriaCoreChildLifecycle {
    const existing = this.childLifecycles.get(child);
    if (existing) return existing;
    let resolveExit!: () => void;
    const lifecycle: OriaCoreChildLifecycle = {
      exited: false,
      waitForExit: new Promise<void>((resolve) => {
        resolveExit = resolve;
      }),
      terminationTimer: null,
      terminationDeadline: null,
      termSent: false,
    };
    const onExit = () => {
      if (this.child === child) this.child = null;
      lifecycle.exited = true;
      if (lifecycle.terminationTimer) clearTimeout(lifecycle.terminationTimer);
      lifecycle.terminationTimer = null;
      lifecycle.terminationDeadline = null;
      child.removeListener('exit', onExit);
      child.removeListener('close', onExit);
      resolveExit();
    };
    this.childLifecycles.set(child, lifecycle);
    child.once('exit', onExit);
    // A failed spawn can emit error + close without ever emitting exit.
    child.once('close', onExit);
    if (child.exitCode != null || child.signalCode != null) onExit();
    return lifecycle;
  }

  /** Terminate this exact child; signal delivery (`killed`) is not an exit. */
  private terminateChild(
    child: ChildProcessWithoutNullStreams,
    options: { closeStdin?: boolean; graceMs?: number } = {}
  ): Promise<void> {
    const lifecycle = this.trackChild(child);
    if (lifecycle.exited || child.exitCode != null || child.signalCode != null) {
      return Promise.resolve();
    }
    const graceMs = options.graceMs ?? TERMINATE_GRACE_MS;
    const deadline = Date.now() + graceMs;
    // A concurrent stop can shorten an existing fuse, but never postpone it.
    if (lifecycle.terminationDeadline === null || deadline < lifecycle.terminationDeadline) {
      if (lifecycle.terminationTimer) clearTimeout(lifecycle.terminationTimer);
      lifecycle.terminationDeadline = deadline;
      lifecycle.terminationTimer = setTimeout(() => {
        lifecycle.terminationTimer = null;
        lifecycle.terminationDeadline = null;
        if (!lifecycle.exited && child.exitCode == null && child.signalCode == null) {
          child.kill('SIGKILL');
        }
      }, graceMs);
      lifecycle.terminationTimer.unref?.();
    }
    if (options.closeStdin) {
      // Preserve normal shutdown's stdin-close grace period. Its deadline is
      // already the final fallback; an RPC/wake failure gets SIGTERM first.
      child.stdin.end();
    } else if (!lifecycle.termSent) {
      lifecycle.termSent = true;
      // Arm the fallback first because fixtures and fast children can exit
      // synchronously while kill() is delivering this signal.
      child.kill('SIGTERM');
    }
    return lifecycle.waitForExit;
  }

  private listenForResume(): void {
    // Node-based tests may expose only Electron's executable path, and some
    // hosts do not provide powerMonitor. Do not require an Electron runtime.
    if (this.listeningForResume || typeof electron.powerMonitor?.on !== 'function') return;
    electron.powerMonitor.on('resume', this.handleResume);
    electron.powerMonitor.on('suspend', this.handleSuspend);
    this.listeningForResume = true;
  }

  private removeResumeListener(): void {
    if (!this.listeningForResume) return;
    electron.powerMonitor?.removeListener('resume', this.handleResume);
    electron.powerMonitor?.removeListener('suspend', this.handleSuspend);
    this.listeningForResume = false;
  }

  private remainingWakeGraceMs(): number {
    return this.suspended ? WAKE_GRACE_MS : Math.max(0, this.wakeGraceUntil - Date.now());
  }

  private cancelPendingRestart(): void {
    // Invalidate the schedule first, then drop its timer: a cancelled backoff
    // callback must never fire at all — and if a stale one somehow still runs,
    // its generation check makes it unable to consume a newer request (which
    // re-arms `restartPending` and would otherwise be spawned early).
    this.restartSchedule += 1;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.restartPending = false;
  }

  /** Serialize forensics appends so concurrent crashes cannot interleave. */
  private persistForensics(report: OriaCoreCrashReport): Promise<void> {
    this.forensicsTail = this.forensicsTail.then(
      () => appendCrashReport(this.forensicsPath, report),
      () => appendCrashReport(this.forensicsPath, report)
    );
    return this.forensicsTail;
  }

  private invalidateStartup(code: string, error: Error, pid?: number) {
    const failure = { code, message: error.message };
    const client = this.client;
    this.transport = null;
    this.client = null;
    this.managedWorktreeSecret = null;
    client?.close(error);
    this.setStatus({ state: 'invalid', failure });
    void this.recordFailure('invalid', failure, pid);
  }

  /**
   * Spawn one gateway child and wait for `gateway.ready`. Resolves with the
   * status when ready, when a restartable crash lands (state `restarting`,
   * the backoff respawn is already scheduled), and — for the E2E fake
   * gateway — when a clean exit(0) lands (state `stopped`). Rejects for
   * spawn/readiness failures and for exhausted restart ladders.
   */
  private spawnGateway(
    mode: 'bootstrap' | 'attach' | 'recovery-probe'
  ): Promise<OriaCoreRuntimeStatus> {
    const reconnectOnly = mode !== 'bootstrap';
    const startupStartedAt = performance.now();
    const schedule = this.restartSchedule;
    this.stderrTail = '';
    this.lastRpc = null;
    this.readyAt = null;
    this.sessionProfiles.clear();
    try {
      this.input.prepareGateway?.();
    } catch {
      console.warn('[OriaEngine] Bundled Ponytail skill could not be installed');
    }
    if (!this.restartPending && this.status.state !== 'starting') {
      this.setStatus({ state: 'starting' });
    }
    if (this.restartSchedule !== schedule || this.shutdownError) {
      return Promise.reject(this.shutdownError ?? new Error('Oria Engine startup cancelled'));
    }
    const { paths } = this.input;
    let managedWorktreeSecret: string;
    try {
      // The detached owner survives a desktop restart and must verify the
      // next window's authorization with the same instance key.
      managedWorktreeSecret = this.useStandardGateway
        ? readOrCreateWorktreeKey(this.input.instance.controlDir)
        : randomBytes(32).toString('base64url');
    } catch (error) {
      const failure = new Error('Cannot load the Oria Core worktree signing key', { cause: error });
      this.invalidateStartup('ORIA_CORE_WORKTREE_KEY', failure);
      return Promise.reject(failure);
    }
    this.managedWorktreeSecret = managedWorktreeSecret;
    // Recovery first discovers the existing owner without ensure's cold-start
    // or stale-owner replacement behavior. Both transports mint a fresh attach ticket.
    const direct = this.useStandardGateway && !this.input.processFactory;
    const legacyVaultToken = !this.useStandardGateway ? randomBytes(32).toString('base64url') : '';
    const spawnStartedAt = performance.now();
    const args =
      direct && reconnectOnly
        ? [
            '-I',
            '-m',
            'gateway.desktop_daemon',
            this.daemonDrainPending ? 'attach-after-drain' : 'attach',
          ]
        : ['-I', '-m', 'oria_desktop_gateway'];
    if (direct && !reconnectOnly) args.push('--bootstrap-only');
    if (!direct && reconnectOnly) args.push('--discover-only');
    else if (!this.useStandardGateway) args.push('--stdio');
    const driverCommand = resolveOriaCoreCuaDriverCommand(
      this.environment,
      this.input.instance.userDataPath
    );
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.processFactory.spawn(paths.pythonExecutable, args, {
        cwd: paths.workingDirectory,
        env: {
          ...sanitizeOriaCorePythonEnvironment(this.environment, this.input.instance),
          ...this.desktopClientIds,
          ...(driverCommand !== undefined ? { ORIA_CORE_CUA_DRIVER_CMD: driverCommand } : {}),
          ORIA_CORE_PYTHON_SRC_ROOT: paths.sourceRoot,
          NEW_CC_ORIA_CORE_STARTUP_TIMING: '1',
          NEW_CC_GLOBAL_MODEL_LIBRARY: '1',
          ORIA_PRIVATE_STDIO_VAULT: legacyVaultToken,
          [MANAGED_WORKTREE_AUTH_ENV]: managedWorktreeSecret,
        },
        shell: false,
      });
    } catch (error) {
      // Node can throw before it returns a child with an 'error' listener.
      const safeError = sanitizeSpawnError(error);
      this.invalidateStartup('ORIA_CORE_SPAWN_FAILED', safeError);
      return Promise.reject(safeError);
    }
    this.child = child;
    this.trackChild(child);
    const socket = direct
      ? new GatewayWebSocket(
          () => this.terminateChild(child),
          this.input.profileVaultAvailable?.(),
          this.vaultContinuity
        )
      : null;
    const transport: GatewayTransport = socket ?? {
      pid: child.pid,
      write(line) {
        if (!child.stdin.writable) throw new Error('Oria Engine stdin is closed');
        child.stdin.write(line);
      },
      disconnect: (options) => this.terminateChild(child, options),
    };
    this.transport = transport;
    this.status = { ...this.status, pid: transport.pid };
    const epoch = ++this.spawnEpoch;
    let disconnectReason: string | undefined;
    const client = new OriaCoreJsonRpcClient({
      maxFrameBytes: GATEWAY_FRAME_BYTES,
      writeLine: (line) => {
        try {
          transport.write(line);
        } catch {
          // A synchronous send failure is terminal for this transport. JSON
          // serialization happens before writeLine and cannot trigger teardown.
          const error = socket
            ? new OriaCoreTransportClosedError('Gateway socket is closed')
            : new Error('Oria Engine stdin is closed');
          client.close(error);
          throw error;
        }
      },
      onClose: () => {
        // A protocol failure closes the RPC client even when its pipe stays
        // open. Retire only that transport and let exit arbitrate recovery.
        if (this.transport !== transport || this.stopping) return;
        if (socket) void socket.fail('rpc-closed');
        else {
          disconnectReason ??= 'Oria Engine JSON-RPC pipe closed';
          void transport.disconnect();
        }
        // SIGTERM and socket termination are asynchronous. New requests
        // must join readiness until exit schedules the actual replacement.
        if (
          this.transport === transport &&
          this.status.state === 'ready' &&
          this.autoRestart &&
          !this.shutdownError
        ) {
          this.clearStableTimer();
          this.healthProbe = null;
          this.setStatus({
            state: 'restarting',
            failure: {
              code: socket ? 'ORIA_CORE_TRANSPORT_CLOSED' : 'ORIA_CORE_PROCESS_EXIT',
              message: disconnectReason ?? 'Oria Engine WebSocket closed',
            },
            restartAttempt: this.restartAttempt,
          });
        }
      },
    });
    this.client = client;
    const activeScreenTools = new Map<
      string,
      { generation: number | undefined; tools: Set<string> }
    >();
    let stopTrackingScreenTools: (() => void) | undefined;
    const clearScreenTools = () => {
      activeScreenTools.clear();
      stopTrackingScreenTools?.();
      stopTrackingScreenTools = undefined;
    };
    const observeScreenTools = (event: OriaCoreGatewayEvent) => {
      const sessionId = event.session_id;
      if (!sessionId) return;
      const current = activeScreenTools.get(sessionId);
      const generation = event.execution_generation;
      if (
        current?.generation !== undefined &&
        generation !== undefined &&
        generation < current.generation
      )
        return;
      if (
        ['message.complete', 'turn.complete', 'turn.completed', 'turn.error', 'error'].includes(
          event.type
        )
      ) {
        activeScreenTools.delete(sessionId);
      } else if (event.type === 'tool.start' || event.type === 'tool.complete') {
        const payload = event.payload as { name?: unknown; tool_id?: unknown } | undefined;
        if (typeof payload?.name !== 'string' || typeof payload.tool_id !== 'string') return;
        if (
          payload.name !== 'computer_use' &&
          !payload.name.startsWith('computer_use_') &&
          !payload.name.startsWith('browser_')
        )
          return;
        if (event.type === 'tool.start') {
          if (!stopTrackingScreenTools) {
            const stopShortcuts = trackGatewayComputerUse();
            const removeListener = registerComputerUseEmergencyStopListener(async () => {
              if (this.client !== client || this.spawnEpoch !== epoch) return;
              const results = await Promise.allSettled(
                [...activeScreenTools].map(async ([id, activity]) => {
                  const profile = this.sessionProfiles.get(id);
                  try {
                    const result = await client.request<{ status?: string }>(
                      'session.interrupt',
                      {
                        session_id: id,
                        ...(activity.generation !== undefined
                          ? {
                              execution_generation: activity.generation,
                              pause_desktop_queue: true,
                              ...(profile ? { profile } : {}),
                            }
                          : {}),
                      },
                      this.requestTimeoutMs
                    );
                    if (result?.status === 'rejected')
                      throw new Error('Oria Engine rejected the interrupt.');
                  } catch (error) {
                    // The renderer can also request Stop, or the captured execution may have settled.
                    if (
                      !(error instanceof OriaCoreJsonRpcError) ||
                      error.message !== 'stale_generation'
                    )
                      throw error;
                  }
                })
              );
              if (results.some((result) => result.status === 'rejected'))
                throw new Error('Oria Engine could not interrupt every active screen session.');
            });
            stopTrackingScreenTools = () => {
              removeListener();
              stopShortcuts();
            };
          }
          const activity =
            current?.generation === generation && current
              ? current
              : { generation, tools: new Set<string>() };
          activity.tools.add(payload.tool_id);
          activeScreenTools.set(sessionId, activity);
        } else if (current?.generation === generation && current) {
          current.tools.delete(payload.tool_id);
          if (!current.tools.size) activeScreenTools.delete(sessionId);
        }
      }
      if (!activeScreenTools.size) clearScreenTools();
    };
    client.onServerRequest((request) => {
      if (!this.useStandardGateway) {
        if (
          !legacyVaultMethods.has(request.method) ||
          request.params.stdio_token !== legacyVaultToken
        ) {
          return false;
        }
        // The per-child proof is local to this connection.
        const { stdio_token: _proof, ...params } = request.params;
        request = { ...request, params };
      }
      const handler = this.serverRequestHandler;
      if (!handler || this.client !== client || this.spawnEpoch !== epoch) return false;
      return handler({
        ...request,
        respond: (result) =>
          this.client === client &&
          this.spawnEpoch === epoch &&
          this.serverRequestHandler === handler &&
          request.respond(result),
      });
    });
    if (!socket) {
      child.stdin.on?.('error', () => {
        if (this.transport === transport && !this.stopping) {
          client.close(new Error('Oria Engine stdin is closed'));
        }
      });
      child.stdout.on('error', () => {
        if (this.transport === transport && !this.stopping) {
          client.close(new Error('Oria Engine stdout is closed'));
        }
      });
      child.stdout.on('data', (chunk: Buffer) => {
        if (this.spawnEpoch !== epoch) return;
        client.acceptStdoutChunk(chunk);
      });
    }
    const stderrDecoder = new StringDecoder();
    let stderrRedactor: VaultStreamRedactor | undefined;
    child.stderr.on('error', () => {
      // Losing diagnostics alone does not invalidate a responsive RPC peer.
      if (this.transport === transport) this.stderrTail = '[Gateway diagnostics unavailable]';
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (this.spawnEpoch !== epoch) return;
      try {
        stderrRedactor ??= this.input.createStderrRedactor?.();
        const decoded = stderrDecoder.write(chunk);
        this.stderrTail = (this.stderrTail + (stderrRedactor?.push(decoded) ?? decoded)).slice(
          -64 * 1024
        );
      } catch {
        this.stderrTail = '[REDACTED]';
      }
    });

    return new Promise<OriaCoreRuntimeStatus>((resolve, reject) => {
      let settled = false;
      const timeoutMs =
        reconnectOnly && !this.daemonDrainPending
          ? Math.min(
              this.readinessTimeoutMs,
              socket ? DIRECT_ATTACH_TIMEOUT_MS : RECONNECT_READY_TIMEOUT_MS
            )
          : this.readinessTimeoutMs;
      const onReadyTimeout = () => {
        if (settled || this.stopping || this.transport !== transport) return;
        // A startup timer queued before sleep must not make recovery invalid
        // immediately on wake. Attach-only attempts remain short and retryable.
        const graceMs = this.remainingWakeGraceMs();
        if (!reconnectOnly && graceMs > 0) {
          readyTimeout = setTimeout(onReadyTimeout, graceMs);
          readyTimeout.unref?.();
          return;
        }
        const error = new Error(`Oria Engine gateway.ready timed out after ${timeoutMs}ms`);
        if (reconnectOnly) {
          // Initial daemon discovery can select attach too. Its timeout is a
          // pre-ready disconnect; settle start() with the actual exit decision.
          disconnectReason = error.message;
          client.close(error);
          return;
        }
        settled = true;
        this.invalidateStartup('ORIA_CORE_READY_TIMEOUT', error, this.child?.pid ?? transport.pid);
        void transport.disconnect();
        reject(error);
      };
      let readyTimeout = setTimeout(onReadyTimeout, timeoutMs);
      readyTimeout.unref?.();

      const unsubscribe = client.onEvent((event) => {
        if (this.client !== client || this.spawnEpoch !== epoch) return;
        let wire: OriaCoreRuntimeStatus['wire'];
        if (event.type === 'gateway.ready') {
          if (settled || this.stopping) return;
          const selection = selectGatewayWire(event.payload, !!socket);
          if (selection === null) {
            // Fail before publishing ready or releasing queued work. Never echo a rejected frame.
            settled = true;
            clearTimeout(readyTimeout);
            unsubscribe();
            const error = new Error(
              'Incompatible Oria Engine gateway protocol. Update or repair Oria and its runtime together.'
            );
            this.invalidateStartup('ORIA_CORE_WIRE_INCOMPATIBLE', error, transport.pid);
            void transport.disconnect();
            reject(error);
            return;
          }
          wire = selection;
        }
        try {
          observeScreenTools(event);
        } catch {
          console.warn('[OriaEngine] Could not track screen activity');
        }
        for (const listener of [...this.eventListeners]) {
          try {
            listener(event);
          } catch {
            console.warn('[OriaEngine] Gateway event subscriber failed');
          }
        }
        if (this.client !== client || this.spawnEpoch !== epoch || this.stopping) return;
        if (!settled && event.type === 'gateway.ready') {
          this.profileVaultNegotiated =
            !!socket &&
            (event.payload as { profile_vault?: boolean } | undefined)?.profile_vault === true;
          settled = true;
          clearTimeout(readyTimeout);
          this.readyAt = Date.now();
          if (this.spawnEpoch === epoch) {
            // Version fingerprint check: verify Oria Core runtime matches manifest
            const runtimeVersion = this.parseOriaCoreVersionFromStderr();
            if (runtimeVersion && runtimeVersion !== this.identity.version) {
              console.warn(
                `[OriaEngine] Version mismatch detected: manifest=${this.identity.version}, ` +
                  `runtime=${runtimeVersion}. This may indicate a stale or corrupted installation.`
              );
            }
            if (this.daemonDrainPending && transport.pid !== this.daemonPid)
              this.daemonDrainPending = false;
            const mode =
              this.daemonStartupMode === 'attach' && transport.pid !== this.daemonPid
                ? 'embedded-fallback'
                : this.daemonStartupMode;
            publishDaemonSyncMode(this.input.instance.userDataPath, mode);
            if (socket) {
              const ping = setInterval(() => {
                if (this.transport === socket) void this.checkConnection();
              }, KEEPALIVE_MS);
              ping.unref?.();
              socket.lifetime.signal.addEventListener('abort', () => clearInterval(ping), {
                once: true,
              });
            }
            this.setStatus({
              state: 'ready',
              wire,
              pid: transport.pid,
              restartAttempt: this.restartAttempt,
            });
            if (this.transport !== transport || this.status.state !== 'ready' || this.stopping)
              return resolve(this.getStatus());
            console.log(
              `[OriaEngine] Gateway ready — pid=${transport.pid}, version=${this.identity.version}`
            );
            console.info(
              `[OriaEngine] supervisor ready=${Math.round(performance.now() - startupStartedAt)}ms ` +
                `prepare=${Math.round(spawnStartedAt - startupStartedAt)}ms ` +
                `child=${Math.round(performance.now() - spawnStartedAt)}ms`
            );
            // Stable for stableMs → the crash loop is over; reset the ladder.
            this.clearStableTimer();
            this.stableTimer = setTimeout(() => {
              this.stableTimer = null;
              this.recentRestarts = [];
              this.restartAttempt = 0;
              if (this.status.state === 'ready' && this.status.restartAttempt) {
                this.status = { ...this.status, restartAttempt: 0 };
                this.notifyStatus();
              }
            }, this.stableMs);
            this.stableTimer.unref?.();
            void this.negotiateCapabilities(client, epoch);
          }
          resolve(this.getStatus());
        }
      });

      child.once('error', (error) => {
        clearScreenTools();
        if (!settled) {
          settled = true;
          clearTimeout(readyTimeout);
          unsubscribe?.();
          // Build one sanitized error before either use: the raw spawn error
          // must not reach pending JSON-RPC requests or the start() caller.
          const safeError = sanitizeSpawnError(error);
          if (this.transport === transport && !this.stopping)
            this.invalidateStartup('ORIA_CORE_SPAWN_FAILED', safeError, transport.pid);
          else client.close(safeError);
          void transport.disconnect();
          reject(safeError);
        }
      });
      const onExit = (exitCode: number | null, signal: NodeJS.Signals | null, reason?: string) => {
        clearScreenTools();
        clearTimeout(readyTimeout);
        this.handleExit(
          epoch,
          transport,
          exitCode,
          signal,
          mode === 'recovery-probe',
          disconnectReason ?? reason
        ).then(
          () => {
            if (!settled) {
              settled = true;
              unsubscribe?.();
              const failureMessage =
                this.status.failure?.message ?? 'Oria Engine exited before ready';
              if (this.status.state === 'restarting') {
                // A restartable crash before ready: the respawn is already
                // scheduled; report the ladder state instead of rejecting.
                resolve(this.getStatus());
              } else {
                reject(this.shutdownError ?? new Error(failureMessage));
              }
            }
          },
          () => {
            // Forensics persistence is best-effort; the state machine already
            // moved inside handleExit.
            if (!settled) {
              settled = true;
              unsubscribe?.();
              reject(new Error(this.status.failure?.message ?? 'Oria Engine exited'));
            }
          }
        );
      };
      if (socket) socket.attach(child, client, onExit);
      else child.once('exit', onExit);
    });
  }

  private async handleExit(
    epoch: number,
    transport: GatewayTransport,
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    recoveryProbe: boolean,
    reason?: string
  ): Promise<void> {
    if (this.spawnEpoch !== epoch || this.transport !== transport) return;
    const lostSocket = this.transport instanceof GatewayWebSocket && this.readyAt !== null;
    this.healthProbe = null;
    this.rpcDeduper.clear();
    this.transport = null;
    this.managedWorktreeSecret = null;
    this.clearStableTimer();
    if (this.status.state === 'stopping' || this.stopping || this.shutdownError) {
      this.client?.close(this.shutdownError ?? new Error('Oria Engine stopped'));
      this.client = null;
      this.setStatus({ state: 'stopped' });
      return;
    }
    if (this.status.state === 'invalid') return;

    const wasReady = this.readyAt !== null;
    // The live failure message embeds the stderr tail and rides on the status
    // to the renderer and into client.close — scrub it at construction.
    const failure = {
      code: lostSocket ? 'ORIA_CORE_TRANSPORT_CLOSED' : 'ORIA_CORE_PROCESS_EXIT',
      message: lostSocket
        ? (reason ?? 'Oria Engine WebSocket closed')
        : redactSecrets(
            (reason ?? `Oria Engine exited with code ${String(exitCode ?? signal ?? 'unknown')}`) +
              (this.stderrTail.trim() ? `: ${this.stderrTail.trim()}` : '')
          ),
      exitCode,
      signal: signal ?? null,
    };
    this.client?.close(
      lostSocket ? new OriaCoreTransportClosedError(failure.message) : new Error(failure.message)
    );
    this.client = null;

    // Clean exit(0) while never ready happens with the E2E fake gateway
    // (`exit 0` marker mode); treat it as stopped, not as a crash.
    if (exitCode === 0 && !reason && !wasReady && !this.daemonDrainPending) {
      this.setStatus({ state: 'stopped' });
      return;
    }

    const report = buildCrashReport({
      state: 'crashed',
      failure,
      now: new Date(),
      stderrTail: this.stderrTail,
      pid: this.status.pid,
      readyAt: this.readyAt,
      lastRpc: this.lastRpc,
      restartAttempt: this.restartAttempt,
      recentRestarts: this.recentRestarts,
    });
    const decision = decideRestart({
      recentRestarts: this.recentRestarts,
      now: Date.now(),
      ...(this.input.restartPolicy ?? {}),
    });

    const waking = this.useStandardGateway && this.remainingWakeGraceMs() > 0;
    const plannedDrain = this.daemonDrainPending && this.daemonDrainAttempts < 3;
    // A charged reconnect first probes the detached owner. A nonzero helper
    // exit before a handshake can mean the owner died. Let the normal bootstrap
    // perform its own private discovery once, even on the last allowed attempt.
    // Upgrade failures, wake probes and unsuccessful bootstraps stay bounded.
    const finishAttempt =
      recoveryProbe && !wasReady && !waking && !reason && exitCode === 1 && !signal;
    if (plannedDrain) this.daemonDrainAttempts += 1;
    if (
      plannedDrain ||
      (!this.daemonDrainPending &&
        this.autoRestart &&
        (waking || finishAttempt || decision.restart))
    ) {
      // Brief transport failures during resume do not consume the crash budget.
      if (!waking && !plannedDrain && !finishAttempt) {
        this.recentRestarts.push(Date.now());
        this.restartAttempt += 1;
      }
      this.restartPending = true;
      const attempt = this.restartAttempt;
      // Every crash is evidence — persist it, not just the exhausting one.
      void this.persistForensics(report).catch(() => undefined);
      // Visible, bounded recovery: dedicated state plus the attempt counter.
      this.setStatus({ state: 'restarting', failure, restartAttempt: attempt });
      if (!this.restartPending || this.spawnEpoch !== epoch) return;
      // A new schedule supersedes any stale one: drop its timer and bump the
      // generation, so an old callback can never consume this newer request.
      this.restartSchedule += 1;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      const schedule = this.restartSchedule;
      const timer = setTimeout(
        () => {
          if (schedule !== this.restartSchedule) return;
          if (!this.restartPending) return;
          this.restartPending = false;
          this.restartTimer = null;
          const attachOnly =
            plannedDrain ||
            (lostSocket && waking) ||
            (this.useStandardGateway && this.remainingWakeGraceMs() > 0);
          const mode = attachOnly ? 'attach' : lostSocket ? 'recovery-probe' : 'bootstrap';
          void this.spawnGateway(mode).catch(() => {
            // Exhausted ladder or spawn failure: recordFailure already landed
            // the terminal state (crashed/invalid) with forensics.
          });
        },
        plannedDrain
          ? 250
          : waking
            ? Math.min(1_000, decision.delayMs || 1_000)
            : finishAttempt
              ? 0
              : decision.delayMs
      );
      timer.unref?.();
      this.restartTimer = timer;
      return;
    }

    this.daemonDrainPending = false;
    this.lastCrash = report;
    this.setStatus({ state: 'crashed', failure, restartAttempt: 0 });
    void this.persistForensics(report).catch(() => undefined);
  }

  /** Build (or reuse) + surface forensics on the status, then persist it. */
  private async recordFailure(
    state: 'crashed' | 'invalid',
    failure: OriaCoreCrashReport['failure'],
    pid: number | undefined,
    report?: OriaCoreCrashReport
  ): Promise<void> {
    const record =
      report ??
      buildCrashReport({
        state,
        failure,
        now: new Date(),
        stderrTail: this.stderrTail,
        pid,
        readyAt: this.readyAt,
        lastRpc: this.lastRpc,
        restartAttempt: this.restartAttempt,
        recentRestarts: this.recentRestarts,
      });
    this.lastCrash = record;
    if (this.status.state === state) {
      this.status = { ...this.status, lastCrash: record };
      this.notifyStatus();
    }
    try {
      await this.persistForensics(record);
    } catch {
      // Forensics persistence is best-effort; the status still carries it.
    }
  }

  /**
   * Parse Oria Core version from captured stderr output.
   * Looks for patterns like "Oria Core v0.20.5" or "hermes-cli 0.20.5".
   * Returns undefined if version cannot be parsed.
   */
  private parseOriaCoreVersionFromStderr(): string | undefined {
    const versionPatterns = [
      /Oria Core v?(\d+\.\d+\.\d+)/i,
      /(?:Oria Core|Hermes) v?(\d+\.\d+\.\d+)/i,
      /(?:oria-core-cli|hermes-cli) (\d+\.\d+\.\d+)/i,
      /version[:\s]+(\d+\.\d+\.\d+)/i,
    ];
    for (const pattern of versionPatterns) {
      const match = this.stderrTail.match(pattern);
      if (match?.[1]) return match[1];
    }
    return undefined;
  }

  private async negotiateCapabilities(client: OriaCoreJsonRpcClient, epoch: number): Promise<void> {
    try {
      const [gateway, peer] = await Promise.all([
        client.request<{ per_session_exclusive_submit?: unknown }>('gateway.capabilities', {}),
        client.request<{ declines_not_shown?: unknown; canonical_clarify_batch?: unknown }>(
          'client.capabilities',
          {
            server_requests: this.useStandardGateway && Boolean(this.serverRequestHandler),
            desktop_local: false,
            ...(this.status.wire && { wire_version: this.status.wire.version }),
          }
        ),
      ]);
      if (
        this.spawnEpoch !== epoch ||
        this.client !== client ||
        this.status.state !== 'ready' ||
        typeof gateway?.per_session_exclusive_submit !== 'boolean'
      )
        return;
      // A capability refresh is not another runtime start notification.
      this.status = {
        ...this.status,
        capabilities: {
          perSessionExclusiveSubmit: gateway.per_session_exclusive_submit,
          declinesNotShown: peer?.declines_not_shown === true,
          canonicalClarifyBatch: peer?.canonical_clarify_batch === true,
        },
      };
    } catch {
      // Older or restarted gateways keep their existing event/RPC contract.
    }
  }

  private setStatus(
    patch: Pick<OriaCoreRuntimeStatus, 'state'> & Partial<Omit<OriaCoreRuntimeStatus, 'state'>>
  ): void {
    if (this.status.state === 'ready' && patch.state !== 'ready') {
      publishDaemonSyncMode(this.input.instance.userDataPath, 'embedded-fallback');
    }
    const wasWaiting = this.status.state === 'starting' || this.status.state === 'restarting';
    // Restart invalidates the old connection in handleExit. Reads submitted
    // during its backoff still belong to the same replacement readiness wait.
    if (patch.state !== 'ready' && !(wasWaiting && patch.state === 'starting')) {
      this.rpcDeduper.clear();
    }
    this.status = {
      state: patch.state,
      ...this.identity,
      ...('pid' in patch && patch.pid !== undefined ? { pid: patch.pid } : {}),
      ...('failure' in patch && patch.failure ? { failure: patch.failure } : {}),
      ...(patch.state === 'ready' && patch.wire ? { wire: patch.wire } : {}),
      ...(patch.state === 'ready' && patch.capabilities
        ? { capabilities: patch.capabilities }
        : {}),
      ...('restartAttempt' in patch && patch.restartAttempt !== undefined
        ? { restartAttempt: patch.restartAttempt }
        : {}),
      ...(patch.state === 'crashed' && this.lastCrash ? { lastCrash: this.lastCrash } : {}),
    };
    if (patch.state === 'starting' || patch.state === 'restarting') {
      if (!wasWaiting) {
        let resolve!: OriaCoreReadinessBarrier['resolve'];
        let reject!: OriaCoreReadinessBarrier['reject'];
        const promise = new Promise<OriaCoreReadyConnection>((onReady, onFailure) => {
          resolve = onReady;
          reject = onFailure;
        });
        // A period can fail without any request waiting on it.
        void promise.catch(() => undefined);
        const barrier: OriaCoreReadinessBarrier = { promise, resolve, reject, timer: null };
        const timeoutMs = this.readinessTimeoutMs + STARTUP_RECOVERY_MS;
        const onReadyWaitTimeout = () => {
          const graceMs = this.remainingWakeGraceMs();
          if (graceMs > 0) {
            barrier.timer = setTimeout(onReadyWaitTimeout, graceMs);
            barrier.timer.unref?.();
            return;
          }
          barrier.timer = null;
          barrier.reject(
            new Error(
              `Oria Engine ready wait timed out after ${timeoutMs}ms (${this.status.state})`
            )
          );
          // Retain the rejected barrier for this period: later callers must
          // not extend its deadline while the same startup is still pending.
        };
        barrier.timer = setTimeout(onReadyWaitTimeout, timeoutMs);
        barrier.timer.unref?.();
        this.readinessBarrier = barrier;
      }
    } else if (this.readinessBarrier) {
      const barrier = this.readinessBarrier;
      this.readinessBarrier = null;
      if (barrier.timer) clearTimeout(barrier.timer);
      if (patch.state === 'ready' && this.client) {
        barrier.resolve({ client: this.client, epoch: this.spawnEpoch });
      } else {
        barrier.reject(
          this.shutdownError ??
            new Error(
              `Oria Engine is not ready (${patch.state})${patch.failure ? `: ${patch.failure.message}` : ''}`
            )
        );
      }
    }
    this.notifyStatus();
  }

  private notifyStatus() {
    for (const listener of [...this.statusListeners]) {
      try {
        listener(this.getStatus());
      } catch {
        // A disposed renderer must not prevent the restart timer being armed.
        console.warn('[OriaEngine] Gateway status subscriber failed');
      }
    }
  }
}

export type { OriaCoreCrashReport } from './crash-forensics';
export type { RestartDecision } from './restart-policy';
export type { OriaCoreProcessFactory } from './process-factory';

export { OriaCoreRuntimeSupervisor as OriaEngineSupervisor };
