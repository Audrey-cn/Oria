import { cliAgentBotService } from '../modules/cli-agent-bot';
import { getRpeWorkflowService } from '../modules/rpe-workflow/default-service';
import { profileSecretVault } from '../modules/oria-engine/profile-secret-vault';
import {
  coreMarkers,
  previousMarkers,
  markerCandidates,
} from '../modules/oria-engine/instance-layout';
import { redactSecrets } from '../shared/secret-redaction';
import { adoptCoreInstanceLayout } from '../modules/oria-engine/instance-layout-migration';
import { hasOriaEnvFlag, readOriaEnv } from '../shared/oria-env';
import { startSettingsBridge } from '../modules/session-store/settings-bridge';
import { getAgentTaskPort } from '../modules/bot-task-ledger/agent-tasks';
import { sessionStore } from '../modules/session-store/service';
import { publishPonytailSkill } from '../modules/oria-engine/ponytail-skill';
import {
  loadOriaCoreInstanceSelection,
  listOriaCoreInstances,
  selectOriaCoreInstance,
} from '../modules/oria-engine/instance-selection';
import {
  prepareOriaCoreUpgrade,
  setOriaCoreBackupPinned,
  type UpgradeReport,
} from '../modules/oria-engine/instance-upgrade';
import { OriaCoreInstanceImport, describeFailure } from '../modules/oria-engine/instance-import';
import { quiesceInstanceDb } from '../modules/oria-engine/quiesce-instance-db';
import { windowRegistryService } from '../modules/window-registry';
import { ch } from '../shared/ipc-channels';
import {
  gateOriaCoreInitialization,
  waitForOriaCoreCalls,
} from '../modules/oria-engine/initialization-gate';
import type {
  OriaCoreInitializationApi,
  OriaCoreInitializationErrorCode,
  OriaCoreImportDiagnostic,
  OriaCoreImportDiagnosticStage,
  OriaCoreImportSummary,
  OriaCoreBackupPinErrorCode,
} from '../shared/oria-initialization';
import { resolveOriaCoreInstance } from '../modules/oria-engine/instance';
import {
  getChangeTrackerService,
  getContextEngineService,
  getDatabaseService,
  getModelSettingsService,
  getUsageTrackerService,
} from '../modules/container';
import { agentBridgeService } from '../modules/agent-bridge/service';
import { subAgentCoordinator } from '../modules/agent-bridge/sub-agent/coordinator';
import { getSecretVaultService } from '../modules/secret-vault';
import {
  commandExecutorService,
  configureCommandOutputRedaction,
} from '../modules/command-executor/service';
import { toolRegistryService } from '../modules/tool-registry/service';
import { buildAgentWorkspaceCompatHandler } from '../modules/oria-engine/agentCompatBridge';
import type { RuntimeAuthority } from '../shared/runtime-authority';
import { releaseCuaDriverRunSession } from '../modules/tool-registry/tool-builder';
import type { RunOrchestratorPorts } from '../modules/agent-bridge/run-orchestrator';
import { access, lstat, open, opendir, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { sanitizeOriaCorePythonEnvironment } from '../modules/oria-engine/python-env';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveE2EOriaCoreRestBackend } from './e2e-oria-core-rest-backend';
import { BRAND } from '../shared/brand';

import {
  createOriaCoreRuntimeService,
  createInvalidOriaCoreRuntimeService,
  OriaCoreOpsRunner,
  OriaCoreRestSidecar,
  OriaCoreRuntimeSupervisor,
  usesStandardOriaCoreGateway,
  readOriaCoreRuntimeManifest,
  resolveOriaCoreRuntimePaths,
  resolveOriaCoreRuntimeTarget,
  type GatedOriaCoreRuntimeService,
  type OriaCoreOpsRunnerPort,
  type OriaCoreProcessFactory,
  type OriaCoreRestBackendPort,
  type OriaCoreRuntimeStatus,
  type OriaCoreRuntimeStopReason,
} from '../modules/oria-engine';

const initializationApis = new WeakMap<GatedOriaCoreRuntimeService, OriaCoreInitializationApi>();

export function getOriaCoreInitializationApi(
  service: GatedOriaCoreRuntimeService
): OriaCoreInitializationApi | undefined {
  return initializationApis.get(service);
}

function createProductionRunPorts(): RunOrchestratorPorts {
  return {
    changeTracker: getChangeTrackerService(),
    contextEngine: getContextEngineService(),
    database: getDatabaseService(),
    usageTracker: getUsageTrackerService(),
    modelSettings: getModelSettingsService(),
    toolRegistry: toolRegistryService,
    commandExecutor: commandExecutorService,
    subAgents: subAgentCoordinator,
    releaseCuaDriverRunSession,
  };
}

export function configureRunModeWorkspacePort(authority: RuntimeAuthority) {
  const workspace = buildAgentWorkspaceCompatHandler();
  toolRegistryService.setRunModeWorkspaceCompatibilityPort(
    authority === 'legacy-dev'
      ? (mode) => agentBridgeService.setWorkspaceMode(mode)
      : async (mode) => ({ workspaceMode: (await workspace.set(mode)).mode })
  );
  return workspace;
}

/** Bind main-process runtime services before any IPC-triggered agent run can start. */
export function configureAgentRuntimePorts(): void {
  configureCommandOutputRedaction(() => getSecretVaultService().createStreamRedactor());
  agentBridgeService.setRunOrchestratorPorts(createProductionRunPorts());
  toolRegistryService.setApprovalOwnerRunCancellationPort(async ({ kind, sessionId, runId }) => {
    return kind === 'subagent'
      ? agentBridgeService.cancelSubAgentRun(sessionId, runId)
      : agentBridgeService.cancelActiveRun(sessionId, runId);
  });
}

function fakeOriaCoreProcessFactory(env: NodeJS.ProcessEnv): OriaCoreProcessFactory {
  return {
    spawn(_command, _args, options) {
      return spawn(
        process.execPath,
        [path.join(process.cwd(), 'tests/fixtures/oria-core/fake-tui-gateway.mjs')],
        {
          ...options,
          env: {
            ...options.env,
            ELECTRON_RUN_AS_NODE: '1',
            FAKE_ORIA_CORE_MODE: env.NEW_CC_E2E_ORIA_CORE_MODE ?? 'ready',
            ...(env.NEW_CC_E2E_ORIA_CORE_EXIT_MARKER
              ? { FAKE_ORIA_CORE_EXIT_MARKER: env.NEW_CC_E2E_ORIA_CORE_EXIT_MARKER }
              : {}),
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        }
      );
    },
  };
}

// Keep the offline worker's downgrade and link checks on the warm path. These
// bounded reads avoid starting Python or enumerating history and backup trees.
async function compatibleWarmHome(home: string, identity: Record<string, string | number>) {
  const file = (name: string) => path.join(home, name);
  const optionalStat = (name: string) =>
    lstat(file(name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
  try {
    const markerName = coreMarkers.compatibility;
    const [dir, marker, legacyCompatibility, legacyInit, profiles] = await Promise.all([
      lstat(home),
      optionalStat(markerName),
      optionalStat(previousMarkers.compatibility),
      optionalStat(previousMarkers.initialized),
      optionalStat('profiles'),
    ]);
    if (
      !dir.isDirectory() ||
      legacyCompatibility ||
      legacyInit ||
      !marker?.isFile() ||
      marker.nlink !== 1 ||
      marker.size > 1024 * 1024
    )
      return false;
    // The worker checks each named profile's DB and sidecars. Do not skip it
    // based on the root DB alone, or enumerate user history during startup.
    if (profiles) {
      if (!profiles.isDirectory()) return false;
      const handle = await opendir(file('profiles'));
      try {
        if (await handle.read()) return false;
      } finally {
        await handle.close();
      }
    }
    // Match the offline worker's bounded checks for root config, marker and
    // ecosystem slots. Unknown entries and recursive trees belong to the worker.
    const strictFiles = [
      'config.yaml',
      'profile.yaml',
      'auth.json',
      '.env',
      'SOUL.md',
      'USER.md',
      'MEMORY.md',
      coreMarkers.initialized,
      ...markerCandidates('backup'),
      ...markerCandidates('recovery'),
    ];
    const strictDirs = [
      'sessions',
      'memories',
      'cron',
      'state',
      'skills',
      'hooks',
      'scripts',
      'plugins',
    ];
    const [files, dirs] = await Promise.all([
      Promise.all(strictFiles.map(optionalStat)),
      Promise.all(strictDirs.map(optionalStat)),
    ]);
    if (
      files.some((info) => info && (!info.isFile() || info.nlink !== 1)) ||
      dirs.some((info) => info && !info.isDirectory())
    )
      return false;
    if (dirs[strictDirs.indexOf('state')]) {
      const state = await opendir(file('state'));
      let inspected = 0;
      for await (const entry of state) {
        if (++inspected > 256) return false;
        if (/^gateway\.loop-tick\.[0-9]+\.sock$/.test(entry.name) && !entry.isSocket())
          return false;
      }
    }
    const handle = await open(
      file(markerName),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    );
    let record;
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        opened.dev !== marker.dev ||
        opened.ino !== marker.ino ||
        opened.size !== marker.size
      )
        return false;
      const buffer = Buffer.alloc(marker.size + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const current = await optionalStat(markerName);
      if (
        bytesRead !== marker.size ||
        current?.dev !== marker.dev ||
        current.ino !== marker.ino ||
        current.ctimeMs !== marker.ctimeMs ||
        current.nlink !== 1
      )
        return false;
      record = JSON.parse(buffer.toString('utf8', 0, bytesRead));
    } finally {
      await handle.close();
    }
    if (
      record?.schema !== 32 ||
      record.ftsStorageVersion !== 3 ||
      !Object.entries(identity).every(([key, value]) => record[key] === value)
    )
      return false;

    const [db, wal, shm, journal, socket] = await Promise.all(
      ['state.db', 'state.db-wal', 'state.db-shm', 'state.db-journal', 'gateway.sock'].map(
        optionalStat
      )
    );
    if (
      [db, wal, shm, journal].some((info) => info && (!info.isFile() || info.nlink !== 1)) ||
      (socket && !socket.isSocket() && !(socket.isFile() && socket.nlink === 1))
    )
      return false;
    if (!db) return !wal && !shm && !journal;
    if (journal?.size || (wal?.size && !shm?.size)) return false;

    // Immutable reads never create sidecars. A live owner with a WAL needs a
    // normal read-only snapshot to see commits that have not been checkpointed.
    const sqliteModule = 'node:sqlite';
    const { DatabaseSync } = (await import(
      /* @vite-ignore */ sqliteModule
    )) as typeof import('node:sqlite');
    const url = pathToFileURL(file('state.db'));
    url.search = wal?.size ? 'mode=ro' : 'mode=ro&immutable=1';
    const reader = new DatabaseSync(url.href, { readOnly: true });
    try {
      const versions = reader.prepare('SELECT version FROM schema_version LIMIT 2').all();
      const storage = reader
        .prepare("SELECT value FROM state_meta WHERE key='fts_storage_version' LIMIT 2")
        .all();
      return (
        versions.length === 1 &&
        versions[0].version === record.schema &&
        storage.length === 1 &&
        String(storage[0].value) === String(record.ftsStorageVersion)
      );
    } finally {
      reader.close();
    }
  } catch {
    return false;
  }
}

export async function createOriaCoreRuntimeComposition(input: {
  userDataPath: string;
  appVersion?: string;
  windowReady?: Promise<void>;
  appPath: string;
  resourcesPath: string;
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  env?: NodeJS.ProcessEnv;
}): Promise<GatedOriaCoreRuntimeService> {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const paths = resolveOriaCoreRuntimePaths({
    appPath: input.appPath,
    resourcesPath: input.resourcesPath,
    isPackaged: input.isPackaged,
    platform,
    arch,
  });
  // Reject a mixed installation before migrating or starting the selected instance.
  const manifest = await readOriaCoreRuntimeManifest(
    paths.manifestPath,
    input.isPackaged ? resolveOriaCoreRuntimeTarget(platform, arch) : undefined
  );
  await adoptCoreInstanceLayout(
    input.userDataPath,
    { paths, environment: env },
    readOriaEnv('ENGINE_HOME', env)
  );
  const instance = await loadOriaCoreInstanceSelection(
    resolveOriaCoreInstance({
      userDataPath: input.userDataPath,
      platform: input.platform,
      environment: env,
    })
  );
  const identity = {
    version: manifest.oriaCore.version,
    commit: manifest.oriaCore.commit,
  };
  const upgradeIdentity = { protocol: 1, ...identity, appVersion: input.appVersion ?? '1.0.0' };
  if (!(await stat(paths.sourceRoot)).isDirectory()) {
    throw new Error(
      `${BRAND.engineDisplayName.en} source root is not a directory: ${paths.sourceRoot}`
    );
  }

  const requireRealGateway =
    readOriaEnv('E2E', env) === '0' || env.NEW_CC_ORIA_CORE_REQUIRE_REAL === '1';
  let useFakeGateway = hasOriaEnvFlag('E2E', env) && !input.isPackaged && !requireRealGateway;
  if (!useFakeGateway) {
    try {
      await access(paths.pythonExecutable, constants.X_OK);
    } catch (error) {
      // A source checkout can boot its shell before the ignored 500MB Linux
      // Python runtime has been prepared. Keep that development path usable,
      // but never hide the fallback from the developer.
      if (requireRealGateway) {
        throw new Error(
          `${BRAND.engineDisplayName.en} Python executable is missing or not executable: ${paths.pythonExecutable}; NEW_CC_ORIA_CORE_REQUIRE_REAL=1 / ORIA_E2E=0 forbids the fake gateway`,
          { cause: error }
        );
      }
      if (input.isPackaged || platform !== 'linux' || arch !== 'x64') throw error;
      console.warn('[Oria Core] Linux x64 dev Python runtime missing; using fake gateway');
      useFakeGateway = true;
    }
  }
  const useStandardGateway = !useFakeGateway && usesStandardOriaCoreGateway(env);
  const drainStandardOwner = async () => {
    if (useFakeGateway) return;
    // A long Unix socket path leaves a pointer in the selected home. Treat
    // links and lookup errors as possible owners for the authenticated probe.
    const markers = [
      'gateway.lock',
      'gateway.sock',
      'gateway.sock.path',
      'gateway.pid',
      'gateway_state.json',
    ];
    const present = await Promise.all(
      markers.map(async (name) => {
        try {
          await lstat(path.join(instance.home, name));
          return true;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code !== 'ENOENT';
        }
      })
    );
    if (!present.some(Boolean)) return;
    // Closing the desktop bridge leaves cron and background work in its
    // detached owner. An operation that can replace state must drain it.
    try {
      await promisify(execFile)(
        paths.pythonExecutable,
        ['-I', '-m', 'oria_desktop_gateway', '--drain'],
        {
          env: sanitizeOriaCorePythonEnvironment(env, instance),
          windowsHide: true,
          timeout: 47_000,
        }
      );
    } catch {
      throw Object.assign(
        new Error(`${BRAND.engineDisplayName.en} Gateway is still serving the instance`),
        {
          code: 'INSTANCE_BUSY',
        }
      );
    }
  };
  const importer = new OriaCoreInstanceImport(instance, { paths, environment: env });
  let initializationStatus = await importer.status();
  let upgradeFailure: { code: string; message: string } | undefined;
  let upgradeReport: UpgradeReport = { formatVersion: 1, backups: [] };
  /** Returns the sanitized failure code token when a restore request failed. */
  const prepareUpgrade = async (
    restoreId?: string,
    drainOwner = false
  ): Promise<string | undefined> => {
    try {
      if (drainOwner) await drainStandardOwner();
      upgradeReport = await prepareOriaCoreUpgrade(
        instance,
        { paths, environment: env },
        upgradeIdentity,
        restoreId
      );
      if (!restoreId) upgradeFailure = undefined;
      return undefined;
    } catch (error) {
      const diagnostic = describeFailure(error, 'upgrade');
      // The worker emits this exact prefix for rejected entries. All other
      // errors may carry absolute OS paths, config content or child output.
      let detail = diagnostic.errno ?? diagnostic.reason;
      if (diagnostic.reason === 'UNSAFE_PATH' && error instanceof Error) {
        const prefix = 'Unsafe instance path: ';
        const relative = error.message.startsWith(prefix) ? error.message.slice(prefix.length) : '';
        if (
          relative &&
          relative
            .split('/')
            .every(
              (part) => part && part !== '.' && part !== '..' && !/[^\p{L}\p{N}_. -]/u.test(part)
            )
        )
          detail = (prefix + redactSecrets(relative)).slice(0, 200);
      }
      console.error('[Oria Core] Instance upgrade check failed:', {
        code: diagnostic.reason,
        detail,
      });
      upgradeReport = await prepareOriaCoreUpgrade(
        instance,
        { paths, environment: env },
        upgradeIdentity,
        undefined,
        true
      ).catch(() => upgradeReport);
      // Restore errors belong to the request; preserve the existing repair gate.
      if (restoreId) return diagnostic.reason;
      upgradeFailure = {
        code: ['DOWNGRADE_BLOCKED', 'UNSUPPORTED_SCHEMA', 'INSUFFICIENT_SPACE'].includes(
          diagnostic.reason
        )
          ? diagnostic.reason
          : 'RECOVERY_REQUIRED',
        message:
          diagnostic.reason === 'INSUFFICIENT_SPACE'
            ? `升级备份空间不足，实例未启动。请释放空间后重启 ${BRAND.brandName}。当前数据已保留。`
            : `实例升级备份或兼容性检查未通过。请升级 ${BRAND.brandName}，或恢复兼容备份到独立实例。当前数据已保留。`,
      };
      return undefined;
    }
  };
  const hasInstanceData = async () => {
    for (const name of ['state.db', ...markerCandidates('compatibility')]) {
      try {
        await lstat(path.join(instance.home, name));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true;
      }
    }
    return false;
  };
  let refreshBackups = false;
  let upgradeRecoveryPending = false;
  try {
    await lstat(path.join(instance.controlDir, 'upgrade-journal.json'));
    upgradeRecoveryPending = true;
  } catch (error) {
    upgradeRecoveryPending = (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  if (
    upgradeRecoveryPending ||
    (!useFakeGateway && !useStandardGateway) ||
    (await hasInstanceData()) ||
    (initializationStatus.initialized && !useFakeGateway)
  ) {
    refreshBackups =
      !upgradeRecoveryPending &&
      !initializationStatus.busy &&
      !initializationStatus.error &&
      (await compatibleWarmHome(instance.home, upgradeIdentity));
    if (!refreshBackups) {
      await prepareUpgrade(undefined, !useFakeGateway);
      // Recovery may have restored the active home across a rename gap.
      initializationStatus = await importer.status();
    }
  }
  let restBackend: OriaCoreRestBackendPort | undefined;
  let closeGateway: ((drained: Promise<void>) => Promise<void>) | undefined;
  const rawService = upgradeFailure
    ? createInvalidOriaCoreRuntimeService(new Error(upgradeFailure.message), identity)
    : (() => {
        const supervisor = new OriaCoreRuntimeSupervisor({
          isPackaged: input.isPackaged,
          profileVaultAvailable: () => profileSecretVault.isAvailable(),
          createStderrRedactor: () => getSecretVaultService().createStreamRedactor(),
          paths,
          identity,
          ...(!useFakeGateway && {
            prepareGateway: () =>
              publishPonytailSkill(
                path.join(
                  input.isPackaged
                    ? input.resourcesPath
                    : path.resolve(paths.sourceRoot, '../../resources'),
                  'oria-core-skills',
                  'ponytail'
                ),
                instance.home
              ),
          }),
          ...(useFakeGateway ? { processFactory: fakeOriaCoreProcessFactory(env) } : {}),
          ...(useFakeGateway && env.NEW_CC_E2E_ORIA_CORE_READY_TIMEOUT_MS
            ? { readinessTimeoutMs: Number(env.NEW_CC_E2E_ORIA_CORE_READY_TIMEOUT_MS) }
            : {}),
          instance,
          environment: useFakeGateway
            ? { ...env, NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT: 'stdio' }
            : env,
        });
        closeGateway = (drained) => supervisor.closeAfterCalls(drained);
        // The fake gateway can supply a loopback REST fixture in unpackaged E2E runs.
        const e2eRestBackend = resolveE2EOriaCoreRestBackend({
          useFakeGateway,
          isPackaged: input.isPackaged,
          env,
        });
        restBackend = useFakeGateway
          ? e2eRestBackend
          : (() => {
              const sidecar = new OriaCoreRestSidecar({
                isPackaged: input.isPackaged,
                paths,
                instance,
                environment: env,
                gatewayEndpoint: (profile, signal) =>
                  supervisor.getGatewayRestEndpoint(profile, signal),
              });
              // Preheat is scheduled only after the first-run choice has committed.
              return {
                shutdownSignal: sidecar.shutdownSignal,
                resolveEndpoint: (profile) => sidecar.getEndpoint(profile),
                stop: (options) => sidecar.stop(options),
                close: (options) => sidecar.close(options),
              };
            })();
        // Maintenance ops (doctor / security-audit / backup) spawn `hermes <op>`
        // directly — never through the REST backend — so they stay available at
        // the runtime-repair gate, where the gateway is already down. The E2E fake
        // gateway has no Python runtime behind it, so ops stay unavailable there.
        const opsRunner: OriaCoreOpsRunnerPort | undefined = useFakeGateway
          ? undefined
          : new OriaCoreOpsRunner({ paths, instance, environment: env });
        return createOriaCoreRuntimeService(
          supervisor,
          restBackend,
          opsRunner,
          instance.home,
          getSecretVaultService(),
          useStandardGateway
            ? async () => {
                const { contextEngineService } = await import('../modules/context-engine/service');
                const settings = sessionStore.getSettings();
                const memoryPolicy =
                  settings && 'memoryEnabled' in settings && settings.memoryEnabled === false
                    ? 'disabled'
                    : undefined;
                return contextEngineService.prepareWorkbenchContextForGateway(memoryPolicy);
              }
            : undefined,
          cliAgentBotService,
          useStandardGateway && !useFakeGateway ? () => getRpeWorkflowService() : undefined
        );
      })();
  let restartRequired = false;
  let maintaining = false;
  let statusRead: Promise<void> | undefined;
  let closing = false;
  let maintenanceDone: Promise<void> = Promise.resolve();
  let finishMaintenance: (() => void) | undefined;
  /** F-2: a successful restore while the gateway was running restarts it exactly once. */
  let maintenanceRestartPending = false;
  let maintenanceRestartInFlight: Promise<void> | undefined;
  /** Abort handle of the import currently copying; cancel() aborts it. */
  let importAbort: AbortController | undefined;
  /** Import mode: background post-import start so the report returns immediately. */
  let postImportStart: Promise<void> | undefined;
  /**
   * Session-only reason the gateway is durably stopped (never journaled):
   * `'restore-failed'` after a failed restore (F-2 keeps the gateway down),
   * `'user'` when maintenance found the runtime deliberately stopped,
   * `'import-failed'` after a failed import kept the original instance (the
   * user starts manually). Cleared after a successful explicit gateway start;
   * see OriaCoreRuntimeStopReason.
   */
  let stopReason: OriaCoreRuntimeStopReason | undefined;
  /** Listeners registered via the wrapped onStatus; fed by synthetic broadcasts. */
  const runtimeStatusListeners = new Set<(status: OriaCoreRuntimeStatus) => void>();
  /**
   * Restart once when the maintenance critical sections go idle. Called from
   * every maintenance (initialize / setBackupPinned) finally: if a restore left
   * the marker, no maintenance is running, the app is neither closing nor
   * switched, the marker is consumed and one shared raw initialize runs
   * (in-flight promise kept so concurrent triggers can never spawn two
   * gateways). When another maintenance is still running the marker stays set
   * and that maintenance's finally triggers it instead.
   *
   * The raw initializer is invoked synchronously right after the state check:
   * supervisor.start() spawns before its first await, so no shutdown or new
   * maintenance can slip in between the check and the spawn (the gated
   * `service.initialize()` awaits its status snapshot first and would open
   * that window). Shutdown and new maintenance drain the in-flight restart.
   */
  const runMaintenanceRestart = (): Promise<void> | undefined => {
    if (!maintenanceRestartPending || maintaining || closing || restartRequired) return undefined;
    maintenanceRestartPending = false;
    if (!initializationStatus.initialized || upgradeFailure) return undefined;
    if (maintenanceRestartInFlight) return maintenanceRestartInFlight;
    const restart = rawService
      .initialize()
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        if (maintenanceRestartInFlight === restart) maintenanceRestartInFlight = undefined;
      });
    maintenanceRestartInFlight = restart;
    return restart;
  };
  let closeSettingsBridge: (() => Promise<void>) | undefined;
  const shutdownRuntime = rawService.shutdown.bind(rawService);
  let shutdown: Promise<void> | undefined;
  const closeRuntime = async () => {
    closing = true;
    const closeBridge = closeSettingsBridge;
    closeSettingsBridge = undefined;
    const bridgeClosed = closeBridge?.().catch(() => {
      console.error('[Oria Core] Could not clean up the settings bridge descriptor.');
    });
    // R13-D01 F3: reap the REST sidecar immediately, in parallel with the
    // drains below. A slow import follow-up initialize takes tens of seconds
    // while the quit budget is 5s — a sidecar stop that waits behind it never
    // runs before app.exit and the serve process gets reparented. close() is
    // terminal (F2): a late hub read can neither fetch nor respawn it.
    const sidecarClosed = restBackend
      ? (restBackend.close?.() ?? restBackend.stop())
      : Promise.resolve();
    // Keep the JavaScript and maintenance barriers intact. The transport
    // can release a stalled RPC even when that RPC is itself part of the drain.
    const drained = waitForOriaCoreCalls(service);
    const gatewayClosed = closeGateway?.(drained);
    const resources = await Promise.allSettled([
      drained,
      gatewayClosed,
      bridgeClosed,
      sidecarClosed,
    ]);
    await maintenanceDone;
    await statusRead;
    await maintenanceRestartInFlight;
    await postImportStart;
    await shutdownRuntime();
    for (const resource of resources) {
      if (resource.status === 'rejected') throw resource.reason;
    }
  };
  // The lifecycle emergency path must join an ongoing quit, not restart it.
  rawService.shutdown = () => (shutdown ??= closeRuntime());
  const runtimeStatus = rawService.getStatus.bind(rawService);
  /** Boot compat gate → invalid, plus the session stop reason overlay. */
  const overlayRuntimeStatus = (status: OriaCoreRuntimeStatus): OriaCoreRuntimeStatus => {
    const overlaid = upgradeFailure
      ? { ...status, state: 'invalid' as const, failure: upgradeFailure }
      : status;
    return stopReason ? { ...overlaid, stopReason } : overlaid;
  };
  rawService.getStatus = () => overlayRuntimeStatus(runtimeStatus());
  const runtimeOnStatus = rawService.onStatus.bind(rawService);
  rawService.onStatus = (listener) => {
    runtimeStatusListeners.add(listener);
    const unsubscribe = runtimeOnStatus((status) => listener(overlayRuntimeStatus(status)));
    return () => {
      runtimeStatusListeners.delete(listener);
      unsubscribe();
    };
  };
  /**
   * Push the current overlaid status to every onStatus listener. Supervisor
   * events alone cannot represent a stopReason change (a failed restore leaves
   * the supervisor state untouched), so the composition synthesizes exactly one
   * status event whenever the overlay changes. Works through the invalid stub
   * too, whose onStatus never emits.
   */
  const broadcastRuntimeStatus = () => {
    const status = overlayRuntimeStatus(runtimeStatus());
    for (const listener of [...runtimeStatusListeners]) listener(status);
  };
  const setStopReason = (next: OriaCoreRuntimeStopReason | undefined) => {
    if (stopReason === next) return;
    stopReason = next;
    broadcastRuntimeStatus();
  };
  const setMaintaining = (next: boolean) => {
    maintaining = next;
    // The stop-banner maintenance tip is driven by status.busy (this flag
    // or the importer's busy bit). A second failed reimport often keeps the
    // same stopReason ('import-failed'), so setStopReason would not broadcast
    // (R10B-D03). Push the overlaid runtime status whenever the flag changes
    // so the panel can refresh immediately instead of waiting for its 1s poll.
    broadcastRuntimeStatus();
  };
  const service = gateOriaCoreInitialization(rawService, {
    async status() {
      // Reading the journal takes an exclusive lock. Do not do it on every parallel RPC.
      return {
        initialized:
          initializationStatus.initialized &&
          !upgradeFailure &&
          !maintaining &&
          !closing &&
          !restartRequired,
      };
    },
  });
  const refreshWarmBackups = () => {
    if (!refreshBackups || maintaining || closing || statusRead) return;
    refreshBackups = false;
    statusRead = prepareOriaCoreUpgrade(
      instance,
      { paths, environment: env },
      upgradeIdentity,
      undefined,
      true
    )
      .then((report) => {
        upgradeReport = { ...upgradeReport, backups: report.backups };
      })
      .catch(() => {
        refreshBackups = true;
      })
      .finally(() => {
        statusRead = undefined;
      });
  };
  let canRefreshBackups = !input.windowReady;
  void input.windowReady?.then(() => {
    canRefreshBackups = true;
    refreshWarmBackups();
  });
  initializationApis.set(service, {
    async status(purpose) {
      // Without a window (e.g. a headless caller), defer until status is requested.
      if (canRefreshBackups) refreshWarmBackups();
      // A successful bootstrap already verified the instance. The background
      // backup scan still owns its lock. Recovery and settings need the full report.
      if (
        purpose === 'launch' &&
        initializationStatus.initialized &&
        !initializationStatus.busy &&
        !initializationStatus.error &&
        !maintaining &&
        !closing &&
        !restartRequired &&
        !upgradeFailure
      ) {
        return {
          initialized: true,
          busy: false,
          sourceAvailable: initializationStatus.sourceAvailable,
        };
      }
      if (!initializationStatus.initialized && !upgradeFailure && !maintaining && !closing) {
        // Status also takes the maintenance lock; share concurrent reads in this process.
        statusRead ??= importer
          .status()
          .then((status) => {
            initializationStatus = status;
          })
          .finally(() => {
            statusRead = undefined;
          });
      }
      if (!maintaining && !closing) await statusRead;
      return {
        ...initializationStatus,
        initialized: initializationStatus.initialized || !!upgradeFailure,
        backups: upgradeReport.backups,
        recoveredName: upgradeReport.recoveredName,
        instances: await listOriaCoreInstances(instance),
        restartRequired,
        busy: initializationStatus.busy || maintaining,
      };
    },
    async initialize({ mode, backupId, instanceId, ...selection }) {
      if (restartRequired)
        return { ok: false, code: 'RESTART_REQUIRED', error: '实例已切换，正在等待应用重启。' };
      if (closing) return { ok: false, code: 'CLOSING', error: '应用正在退出。' };
      if (maintaining) return { ok: false, code: 'BUSY', error: '导入正在进行中。' };
      if (mode === 'restore' && !backupId)
        return { ok: false, code: 'BACKUP_REQUIRED', error: '请选择备份。' };
      if (mode === 'switch' && !instanceId)
        return { ok: false, code: 'INSTANCE_REQUIRED', error: '请选择实例。' };
      setMaintaining(true);
      maintenanceDone = new Promise<void>((resolve) => {
        finishMaintenance = resolve;
      });
      let wasUserStopped = false;
      let ok = false;
      let report: OriaCoreImportSummary | undefined;
      let restoreResult:
        | { ok: true }
        | {
            ok: false;
            code?: OriaCoreInitializationErrorCode;
            error: string;
            diagnostic?: OriaCoreImportDiagnostic;
          }
        | undefined;
      let restartWait: Promise<void> | undefined;
      // Additive sanitized diagnostics; the public code/error pair is unchanged.
      let failurePhase: OriaCoreImportDiagnosticStage = 'stop';
      let failureDiagnostic: OriaCoreImportDiagnostic | undefined;
      try {
        // maintaining blocks new reads; drain the existing read before taking its lock.
        await statusRead;
        // Reject new RPC/REST/ops first, then await all managed child exits before copying.
        await waitForOriaCoreCalls(service);
        // The F-2 restart bypasses the call gate; drain it explicitly too.
        await maintenanceRestartInFlight;
        // F-2 restore policy: whether the supervisor was running before this
        // maintenance (ready / starting / restarting — including a pending
        // crash-restart backoff wait) decides if a successful restore restarts
        // it exactly once. Stopped, crashed and invalid (repair-gate and
        // upgradeFailure) stay stopped.
        const wasRunning = (['ready', 'starting', 'restarting'] as const).includes(
          rawService.getStatus().state as 'ready' | 'starting' | 'restarting'
        );
        wasUserStopped =
          initializationStatus.initialized &&
          !upgradeFailure &&
          rawService.getStatus().state === 'stopped';
        if ('stopForMaintenance' in rawService) await rawService.stopForMaintenance();
        if (!useFakeGateway) await drainStandardOwner();
        // A restart cancelled by maintenance is stale; never await it later.
        maintenanceRestartInFlight = undefined;
        if (mode === 'switch') {
          failurePhase = 'upgrade';
          await selectOriaCoreInstance(
            instance,
            instanceId!,
            (target) =>
              prepareOriaCoreUpgrade(
                target,
                { paths, environment: env },
                upgradeIdentity,
                undefined,
                false,
                true,
                true
              ),
            { paths, environment: env }
          );
          restartRequired = true;
          return { ok: true, restartRequired: true };
        }
        if (mode === 'restore') {
          upgradeReport = { ...upgradeReport, recoveredName: undefined };
          failurePhase = 'upgrade';
          const upgradeErrorCode = await prepareUpgrade(backupId);
          const restored = !!upgradeReport.recoveredName;
          // Successful restore schedules the idle restart only when the
          // gateway was running before the maintenance; a failed restore
          // never restarts and leaves a previously healthy runtime stopped,
          // without introducing an upgrade failure (F-2/F-8).
          if (restored && wasRunning) maintenanceRestartPending = true;
          restoreResult = restored
            ? { ok: true }
            : {
                ok: false,
                code: 'RESTORE_FAILED',
                error: '备份恢复失败，请检查兼容性与可用空间。',
                diagnostic: describeFailure({ code: upgradeErrorCode }, 'upgrade'),
              };
        } else if (upgradeFailure)
          return { ok: false, code: 'COMPATIBILITY', error: upgradeFailure.message };
        else {
          failurePhase = 'unknown';
          const abort = new AbortController();
          importAbort = abort;
          try {
            if (mode === 'import' && selection.reimport) {
              // Closeout M1: after our own stop (maintenance above awaits every
              // managed child's real exit — stdin EOF is never treated as
              // exit), leftover state.db WAL/SHM of a reader-last close or an
              // abrupt exit must not trip copyTarget's fail-closed sidecar
              // check. The helper proves exclusivity and lets SQLite
              // checkpoint/recover its own sidecars; it fails closed
              // (INSTANCE_BUSY) the moment any external holder shows up. The
              // no-marker/no-state.db cases return without spawning, so first
              // imports are untouched.
              failurePhase = 'stop';
              await quiesceInstanceDb(instance.home, {
                paths,
                environment: env,
                signal: abort.signal,
              });
              failurePhase = 'unknown';
            }
            const imported = await importer.initialize(mode, selection, {
              signal: abort.signal,
              // Progress may reach every registered window, like agent:run-event;
              // the initialize/cancel invokes stay main-window only.
              onProgress: (progress) =>
                windowRegistryService.broadcast(ch('oria-core-initialization:progress'), progress),
            });
            if (!useFakeGateway || (await hasInstanceData())) await prepareUpgrade();
            report = {
              copiedFiles: imported.copiedFiles,
              archivedFiles: imported.archivedFiles,
              keptConflicts: imported.keptConflicts,
              omittedCategories: imported.omittedCategories,
              // Skipped source entries are relative paths + reason tokens only;
              // link targets never cross IPC.
              ...(imported.skipped?.length
                ? {
                    skipped: imported.skipped,
                    skippedTotal: imported.skippedTotal ?? imported.skipped.length,
                  }
                : {}),
              ...(imported.largeFiles?.length ? { largeFiles: imported.largeFiles } : {}),
              ...(imported.largeFilesTotal ? { largeFilesTotal: imported.largeFilesTotal } : {}),
              ...(imported.history
                ? {
                    history: {
                      importedSessions: imported.history.importedSessions,
                      skippedSessions: imported.history.skippedSessions,
                      conflictSessions: imported.history.conflictSessions,
                      completeness: imported.history.completeness,
                    },
                  }
                : {}),
            };
            ok = true;
          } finally {
            if (importAbort === abort) importAbort = undefined;
          }
        }
      } catch (error) {
        // Files, paths and credentials from low-level errors must never reach IPC;
        // the failure keeps only a sanitized code-level diagnostic.
        failureDiagnostic = describeFailure(error, failurePhase);
      } finally {
        try {
          if (!restartRequired) initializationStatus = await importer.status();
        } finally {
          setMaintaining(false);
          finishMaintenance?.();
          // Record the session-only stop reason before the F-2 restart fires so
          // every event it emits already carries the final value. A failed
          // restore keeps the gateway down and marks 'restore-failed'; a
          // maintenance that found the runtime deliberately stopped keeps
          // 'user' (a deliberate stop outranks the import outcome); a failed
          // import marks 'import-failed' — the original instance is kept and
          // the user starts manually; anything else clears the marker.
          // Instance switches restart the whole app and skip this bookkeeping.
          if (!restartRequired && mode !== 'switch') {
            setStopReason(
              mode === 'restore' && restoreResult?.ok !== true
                ? 'restore-failed'
                : wasUserStopped
                  ? 'user'
                  : mode === 'import' && ok !== true
                    ? 'import-failed'
                    : undefined
            );
          }
          // Maintenance idle now: fire at most one pending F-2 restart.
          restartWait = runMaintenanceRestart();
        }
      }
      if (mode === 'restore') {
        // The restore caller awaits its own restart (same experience as the
        // import path below). If another maintenance is somehow still running
        // the marker stays set and its finally triggers the restart — not
        // awaited here.
        if (restartWait) await restartWait;
        return (
          restoreResult ?? {
            ok: false,
            code: 'RESTORE_FAILED',
            error: '备份恢复失败，请检查兼容性与可用空间。',
            ...(failureDiagnostic ? { diagnostic: failureDiagnostic } : {}),
          }
        );
      }
      // Both rollback and activation may leave a usable instance. Restart only after recovery.
      // Preserve a user stop after fresh/import, including rollback. First-run
      // instances are uninitialized and must still start.
      if (!closing && !wasUserStopped) {
        if (mode === 'import') {
          // Closeout M1: a failed import never silently restarts anything —
          // the original instance is kept behind the 'import-failed' stop
          // reason and the user starts manually. A successful import's report
          // must not wait for gateway/hub startup — its readiness and hub-start
          // timeouts are tens of seconds when a start is slow. Start in the
          // background and return now: shutdown drains this start, and the
          // next maintenance's call gate waits for it before stopping
          // children. Fresh and switch keep the awaited start (no completion
          // report to deliver).
          if (ok) {
            const start = service
              .initialize()
              .then(() => undefined)
              .catch(() => undefined)
              .finally(() => {
                if (postImportStart === start) postImportStart = undefined;
              });
            postImportStart = start;
          }
        } else {
          await service.initialize().catch(() => undefined);
        }
      }
      return ok
        ? { ok: true, report }
        : {
            ok: false,
            code: mode === 'switch' ? 'SWITCH_FAILED' : 'IMPORT_FAILED',
            error:
              mode === 'switch'
                ? '切换未完成。请检查目标实例兼容性、维护状态和可用空间，原实例已保留。'
                : '导入未完成。请检查源目录、兼容性和可用空间后重试。',
            ...(failureDiagnostic ? { diagnostic: failureDiagnostic } : {}),
          };
    },
    async cancel() {
      // Idempotent: with no import copying there is nothing to abort.
      const abort = importAbort;
      if (!abort) return { ok: true as const, cancelled: false };
      abort.abort();
      return { ok: true as const, cancelled: true };
    },
    async setBackupPinned({ backupId, pinned }) {
      // Pinning is metadata-only and never stops the runtime, but it must not
      // run concurrently with initialize(): the same maintaining gate applies.
      if (restartRequired || closing || maintaining)
        return { ok: false, code: 'BUSY' as OriaCoreBackupPinErrorCode };
      setMaintaining(true);
      maintenanceDone = new Promise<void>((resolve) => {
        finishMaintenance = resolve;
      });
      try {
        // maintaining blocks new reads; drain the existing read before taking its lock.
        await statusRead;
        const report = await setOriaCoreBackupPinned(
          instance,
          { paths, environment: env },
          upgradeIdentity,
          { id: backupId, pinned }
        );
        upgradeReport = { ...upgradeReport, ...report };
        return { ok: true };
      } catch (error) {
        const failure = (error as { code?: string }).code;
        return {
          ok: false,
          code: (failure === 'INSTANCE_BUSY'
            ? 'LOCK_FAILED'
            : failure === 'SOURCE_MISSING'
              ? 'NOT_FOUND'
              : failure === 'UNSAFE_PATH' || failure === 'INVALID_DATABASE'
                ? 'INVALID'
                : // A failure to take or hold the maintenance lock is never silent.
                  'LOCK_FAILED') as OriaCoreBackupPinErrorCode,
        };
      } finally {
        setMaintaining(false);
        finishMaintenance?.();
        // Same idle-restart hook as initialize: a pending F-2 restore restart
        // deferred past this maintenance fires here (never awaited by pinning).
        void runMaintenanceRestart();
      }
    },
    async startGateway() {
      if (restartRequired)
        return { ok: false, code: 'RESTART_REQUIRED', error: '实例已切换，正在等待应用重启。' };
      if (closing) return { ok: false, code: 'CLOSING', error: '应用正在退出。' };
      // Includes a maintenance-restart already spawning: never two gateways.
      if (maintaining || maintenanceRestartInFlight)
        return { ok: false, code: 'BUSY', error: '维护正在进行中。' };
      // Never start through the compat/upgrade gate (F-8): the repair page
      // keeps the original failure and no spawn happens.
      if (upgradeFailure)
        return { ok: false, code: 'COMPATIBILITY', error: upgradeFailure.message };
      if (!initializationStatus.initialized)
        return {
          ok: false,
          code: 'INSTANCE_REQUIRED',
          error: `请先初始化 ${BRAND.engineDisplayName.zh}实例。`,
        };
      // Same maintenance flag as initialize(): import/restore/pin cannot
      // interleave with a start in flight. All checks above are synchronous,
      // so no maintenance can slip in between the checks and this flag.
      setMaintaining(true);
      maintenanceDone = new Promise<void>((resolve) => {
        finishMaintenance = resolve;
      });
      try {
        // maintaining blocks new reads; drain the existing read first (same as initialize).
        await statusRead;
        // Bypass the initialization gate exactly like runMaintenanceRestart:
        // the gated service.initialize() is a no-op while maintaining is true.
        // supervisor.start() spawns before its first await, and shutdown drains
        // maintenanceDone, so the spawn cannot interleave with a shutdown.
        await rawService.initialize();
        // Cleared only after a successful start (requirement: the stop banner
        // survives rejected and failed attempts until one start succeeds).
        setStopReason(undefined);
        return { ok: true };
      } catch {
        // The supervisor already left the crashed/invalid state in place for
        // the repair page; only a sanitized generic message crosses IPC (raw
        // spawn output may embed paths, stderr dumps or secrets).
        return {
          ok: false,
          error: `${BRAND.engineDisplayName.zh}启动失败，请在运行时修复页查看原因。`,
        };
      } finally {
        setMaintaining(false);
        finishMaintenance?.();
        // A restore restart marker deferred past this start fires now, if any.
        void runMaintenanceRestart();
      }
    },
  });
  if (!useFakeGateway && !upgradeFailure) {
    try {
      closeSettingsBridge = await startSettingsBridge(instance.controlDir, {
        // Owner 0 is the desktop itself. Use the gated read-only service so
        // maintenance and shutdown also cover headless connector discovery.
        getConnectorCatalog: (profile) => service.getHubMcpCatalog(0, { profile }),
        getTaskPort: getAgentTaskPort,
      });
    } catch {
      console.error('[Oria Core] Desktop settings bridge is unavailable.');
    }
  }
  rawService.stopLocalDaemon = drainStandardOwner;
  return service;
}
