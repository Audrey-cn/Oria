import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './helpers/electron-boot-background';

const h = vi.hoisted(() => {
  const listeners = new Map<string, (event: { preventDefault(): void }) => void>();
  return {
    listeners,
    order: [] as string[],
    taskIpcAvailable: false,
    ledger: {
      createTask: vi.fn(),
      transitionTask: vi.fn(),
    },
    ledgerConstructor: vi.fn(),
    runnerConstructor: vi.fn(),
    cliConstructor: vi.fn(),
    oriaCoreConstructor: vi.fn(),
    whenReady: vi.fn(async () => undefined),
    createComposition: vi.fn(),
    createInvalidRuntime: vi.fn(),
    runtimeInitialize: vi.fn(async () => undefined),
    preloadEnvironment: vi.fn(async (): Promise<Record<string, string>> => ({})),
    registerRuntimeIpc: vi.fn(),
    registerInitializationIpc: vi.fn(),
    unregisterInitializationIpc: vi.fn(),
    migrateCredentials: vi.fn(async () => 'succeeded'),
    initializeMcp: vi.fn(async () => undefined),
    shutdownMcp: vi.fn(async () => undefined),
    configureBroker: vi.fn(),
    runnerStart: vi.fn(async () => undefined),
    runnerShutdown: vi.fn(async () => undefined),
    cliShutdown: vi.fn(async () => undefined),
    oriaCoreShutdown: vi.fn(async () => undefined),
    configureTaskIpc: vi.fn(),
    unconfigureTaskIpc: vi.fn(),
    unregisterOriaCoreIpc: vi.fn(),
    createWindow: vi.fn(),
    registerShortcut: vi.fn(),
    startScheduler: vi.fn(),
    startTriggers: vi.fn(),
    stopScheduler: vi.fn(),
    stopTriggers: vi.fn(),
    quit: vi.fn(),
    exit: vi.fn(),
    powerStart: vi.fn(() => 71),
    powerStop: vi.fn(),
    reapSidecars: vi.fn(async () => undefined),
    closeDatabase: vi.fn(),
  };
});

vi.mock('electron', () => ({
  app: {
    whenReady: h.whenReady,
    on: (name: string, listener: (event: { preventDefault(): void }) => void) =>
      h.listeners.set(name, listener),
    setAppUserModelId: vi.fn(),
    getPath: (name: string) => (name === 'userData' ? '/virtual/newcc-profile' : '/virtual/home'),
    getVersion: () => '1.0.0',
    getAppPath: () => '/virtual/newcc-app',
    isPackaged: false,
    quit: h.quit,
    exit: h.exit,
  },
  BrowserWindow: { getAllWindows: () => [] },
  autoUpdater: undefined,
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  Menu: { setApplicationMenu: vi.fn() },
  session: { defaultSession: {} },
  powerSaveBlocker: { start: h.powerStart, stop: h.powerStop },
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
  screen: {
    getPrimaryDisplay: vi.fn(() => ({
      id: 1,
      bounds: { x: 0, y: 0, width: 1680, height: 1050 },
      workArea: { x: 0, y: 0, width: 1680, height: 1050 },
      workAreaSize: { width: 1680, height: 1050 },
    })),
    getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
    getDisplayNearestPoint: vi.fn(() => ({
      id: 1,
      bounds: { x: 0, y: 0, width: 1680, height: 1050 },
      workArea: { x: 0, y: 0, width: 1680, height: 1050 },
      workAreaSize: { width: 1680, height: 1050 },
    })),
  },
}));
vi.mock('@electron/modules/bot-task-ledger', () => ({
  BotGoalStore: class {},
  BotTaskLedgerService: vi.fn(function (options: unknown) {
    h.ledgerConstructor(options);
    return h.ledger;
  }),
}));
vi.mock('@electron/modules/bot-task-ledger/ipc', () => ({
  configureBotTaskLedgerIpc: (ledger: unknown, runner: unknown) => {
    h.configureTaskIpc(ledger, runner);
    h.taskIpcAvailable = true;
    return () => {
      h.order.push('ipc-unconfigure');
      h.taskIpcAvailable = false;
      h.unconfigureTaskIpc();
    };
  },
}));
vi.mock('@electron/modules/bot-task-runner', () => ({
  BotTaskRunnerService: vi.fn(function (ledger: unknown, executors: unknown, options: unknown) {
    h.runnerConstructor(ledger, executors, options);
    return { start: h.runnerStart, shutdownForRestart: h.runnerShutdown };
  }),
  CliBotTaskExecutor: vi.fn(function (options: { mode: string }) {
    h.cliConstructor(options);
    return { mode: options.mode };
  }),
  OriaCoreBotTaskExecutor: vi.fn(function (options: unknown) {
    h.oriaCoreConstructor(options);
    return { mode: 'oriaCore' };
  }),
  probeOriaCoreAdmission: vi.fn(async () => null),
}));
vi.mock('@electron/modules/cli-agent-bot', () => ({
  cliAgentBotService: { shutdown: h.cliShutdown },
}));
vi.mock('@electron/modules/oria-engine', () => ({
  createInvalidOriaCoreRuntimeService: h.createInvalidRuntime,
  reapOriaCoreSidecarPids: h.reapSidecars,
  registerOriaCoreRuntimeIpc: () => {
    h.registerRuntimeIpc();
    return h.unregisterOriaCoreIpc;
  },
}));
vi.mock('@electron/app/agent-runtime-composition', () => ({
  configureAgentRuntimePorts: vi.fn(),
  configureRunModeWorkspacePort: vi.fn(),
  createOriaCoreRuntimeComposition: h.createComposition,
  getOriaCoreInitializationApi: () => ({}),
}));
vi.mock('@electron/modules/oria-engine/initialization-ipc', () => ({
  registerOriaCoreInitializationIpc: () => {
    h.registerInitializationIpc();
    return h.unregisterInitializationIpc;
  },
}));
vi.mock('@electron/app/startup-credential-migration', () => ({
  runStartupCredentialMigration: h.migrateCredentials,
}));
vi.mock('@electron/shared/csp', () => ({ installCSPHeaders: vi.fn() }));
vi.mock('@electron/modules/quick-window', () => ({
  registerQuickWindowShortcut: h.registerShortcut,
  unregisterQuickWindowShortcut: vi.fn(),
}));
vi.mock('@electron/modules/window-chrome/ipc', () => ({ restoreWindowChromeState: vi.fn() }));
vi.mock('@electron/modules/auto-updater', () => ({ autoUpdaterService: { initialize: vi.fn() } }));
vi.mock('@electron/modules/browser/service', () => ({
  browserRuntimeService: { shutdown: async () => undefined },
}));
vi.mock('@electron/modules/terminal', () => ({
  terminalService: { killAll: async () => undefined },
}));
vi.mock('@electron/modules/automations/service', () => ({
  startAutomationScheduler: h.startScheduler,
  stopAutomationScheduler: h.stopScheduler,
  startAutomationTriggers: h.startTriggers,
  stopAutomationTriggers: h.stopTriggers,
}));
vi.mock('@electron/modules/app-server/service', () => ({ stopAppServer: async () => undefined }));
vi.mock('@electron/app/main-window', () => ({
  createMainWindow: h.createWindow,
  getMainWindow: () => null,
}));
vi.mock('@electron/services/sentry', () => ({ initSentryMain: vi.fn() }));
vi.mock('@electron/services/database', () => ({ databaseService: { close: h.closeDatabase } }));
vi.mock('@electron/modules/shell-env/service', () => ({
  preloadShellEnvironment: h.preloadEnvironment,
}));
vi.mock('@electron/modules/native-menu/service', () => ({ buildApplicationMenu: () => null }));
vi.mock('@electron/app/tool-builder-composition', () => ({ configureToolBuilderPorts: vi.fn() }));
vi.mock('@electron/modules/preview-watch/ipc', () => ({ closePreviewWatchers: vi.fn() }));
vi.mock('@electron/modules/mcp', () => ({
  configureTrustedCuaRuntimeOwnership: vi.fn(),
  mcpHostService: {
    initialize: h.initializeMcp,
    migrateStoredCredentials: async () => undefined,
    shutdown: h.shutdownMcp,
    getRuntimeRegistry: () => ({}),
    isUserStorageReady: () => true,
  },
}));
vi.mock('@electron/modules/mcp/settings-store', () => ({
  configureMcpSettingsStorage: vi.fn(),
  McpSettingsReadError: class extends Error {},
}));
vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: { setAdditionalReferenceProvider: vi.fn() },
}));
vi.mock('@electron/modules/connectors', () => ({
  configureConnectorPersistence: vi.fn(),
  recoverConfiguredConnectorTransaction: vi.fn(),
  configureConnectorBroker: () => {
    h.configureBroker();
    return { rehydrate: async () => undefined };
  },
  connectorToolRegistration: vi.fn(),
  shutdownConfiguredConnectorBroker: async () => undefined,
}));
vi.mock('@electron/modules/plugins/plugin-registry', () => ({
  pluginRegistryService: {},
  resolveVerifiedConnectorOwner: vi.fn(),
  serializeMarketplacePluginForRenderer: vi.fn(),
  serializeMarketplaceSourceForRenderer: vi.fn(),
}));
vi.mock('@electron/modules/tool-registry', () => ({ toolRegistryService: {} }));
vi.mock('@electron/modules/plugins/builtin-plugins', () => ({
  BuiltinPluginStateReadError: class extends Error {},
  getActiveCuaMcpRuntimeOwnership: () => undefined,
  listBuiltinMcpCredentialRefs: () => new Set(),
  migrateBuiltinMcpOwnershipCredentials: async () => undefined,
  syncAllBuiltinMcpConfigs: vi.fn(),
  updateVersionCoupledBuiltinPlugins: async () => undefined,
}));

import { bootstrapElectronApp } from '../../electron/app/lifecycle';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}
function quit() {
  const preventDefault = vi.fn();
  h.listeners.get('will-quit')!({ preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(1);
}
async function boot() {
  bootstrapElectronApp();
  await flush();
  expect(h.createWindow).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.listeners.clear();
  h.order.length = 0;
  h.taskIpcAvailable = false;
  h.whenReady.mockReset().mockResolvedValue(undefined);
  h.createComposition.mockReset().mockImplementation(async () => ({
    initialize: h.runtimeInitialize,
    shutdown: h.oriaCoreShutdown,
  }));
  h.createInvalidRuntime.mockReset().mockImplementation(() => ({
    initialize: h.runtimeInitialize,
    shutdown: h.oriaCoreShutdown,
  }));
  h.runtimeInitialize.mockReset().mockResolvedValue(undefined);
  h.preloadEnvironment.mockReset().mockResolvedValue({});
  h.migrateCredentials.mockReset().mockResolvedValue('succeeded');
  h.initializeMcp.mockReset().mockResolvedValue(undefined);
  h.shutdownMcp.mockReset().mockResolvedValue(undefined);
  h.runnerStart.mockReset().mockResolvedValue(undefined);
  h.runnerShutdown.mockReset().mockImplementation(async () => {
    h.order.push('runner-shutdown');
  });
  h.cliShutdown.mockReset().mockImplementation(async () => {
    h.order.push('cli-shutdown');
  });
  h.oriaCoreShutdown.mockReset().mockImplementation(async () => {
    h.order.push('hermes-shutdown');
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('bot task lifecycle composition', () => {
  it('uses the profile ledger directory and wires task locks to Electron prevent-app-suspension', async () => {
    await boot();
    const options = h.ledgerConstructor.mock.calls[0][0];
    expect(options.rootDir).toBe('/virtual/newcc-profile/bot-task-ledger');
    const lock = options.powerSave.start();
    expect(lock).toBe(71);
    expect(h.powerStart).toHaveBeenCalledWith('prevent-app-suspension');
    options.powerSave.stop(lock);
    expect(h.powerStop).toHaveBeenCalledWith(71);
    expect(h.runnerConstructor).toHaveBeenCalledWith(
      h.ledger,
      {
        'codex-cli': { mode: 'codex-cli' },
        'claude-code': { mode: 'claude-code' },
        worktree: { mode: 'worktree' },
        oriaCore: expect.objectContaining({ mode: 'oriaCore', start: expect.any(Function) }),
      },
      {
        waitForStartup: expect.any(Function),
        resolveExecutionTarget: expect.any(Function),
        probeAdmission: expect.any(Function),
      }
    );
    expect(h.configureTaskIpc).toHaveBeenCalledWith(h.ledger, {
      start: h.runnerStart,
      shutdownForRestart: h.runnerShutdown,
    });
    expect(h.taskIpcAvailable).toBe(true);
  });

  it('keeps both backends available until task checkpoint and cancellation shutdown finishes', async () => {
    const shutdown = deferred();
    h.runnerShutdown.mockImplementation(() => {
      h.order.push('runner-shutdown');
      return shutdown.promise.then(() => {
        h.order.push('runner-stopped');
      });
    });
    await boot();
    quit();
    await flush();
    expect(h.runnerShutdown).toHaveBeenCalledTimes(1);
    expect(h.cliShutdown).not.toHaveBeenCalled();
    expect(h.oriaCoreShutdown).not.toHaveBeenCalled();
    expect(h.unconfigureTaskIpc).not.toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    shutdown.resolve();
    await flush();
    expect(h.order.indexOf('runner-stopped')).toBeLessThan(h.order.indexOf('ipc-unconfigure'));
    expect(h.order.indexOf('runner-stopped')).toBeLessThan(h.order.indexOf('cli-shutdown'));
    expect(h.order.indexOf('runner-stopped')).toBeLessThan(h.order.indexOf('hermes-shutdown'));
    expect(h.taskIpcAvailable).toBe(false);
    expect(h.unregisterOriaCoreIpc).toHaveBeenCalledTimes(1);
    expect(h.quit).toHaveBeenCalledTimes(1);
  });

  it('still tears down both backends and task IPC when restart checkpoint persistence rejects', async () => {
    const failure = new Error('ENOSPC while writing checkpoint');
    h.runnerShutdown.mockRejectedValue(failure);
    await boot();
    quit();
    await flush();
    expect(h.cliShutdown).toHaveBeenCalledTimes(1);
    expect(h.oriaCoreShutdown).toHaveBeenCalledTimes(1);
    expect(h.unconfigureTaskIpc).toHaveBeenCalledTimes(1);
    expect(h.taskIpcAvailable).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      '[BotTaskRunner] Restart checkpoint cleanup failed:',
      failure
    );
    expect(h.quit).toHaveBeenCalledTimes(1);
  });

  it('shows the first window during recovery and does not restart services after quitting', async () => {
    const startup = deferred();
    h.runnerStart.mockReturnValue(startup.promise);
    bootstrapElectronApp();
    await flush();
    expect(h.runnerStart).toHaveBeenCalledTimes(1);
    expect(h.createWindow).toHaveBeenCalledTimes(1);
    const shortcutCount = h.registerShortcut.mock.calls.length;
    const schedulerCount = h.startScheduler.mock.calls.length;
    const triggerCount = h.startTriggers.mock.calls.length;
    quit();
    await flush();
    startup.resolve();
    await flush();
    expect(h.createWindow).toHaveBeenCalledTimes(1);
    expect(h.registerShortcut).toHaveBeenCalledTimes(shortcutCount);
    expect(h.startScheduler).toHaveBeenCalledTimes(schedulerCount);
    expect(h.startTriggers).toHaveBeenCalledTimes(triggerCount);
    expect(h.taskIpcAvailable).toBe(false);
  });

  it('opens the shell with task IPC unavailable after storage recovery fails without replacing the ledger', async () => {
    const failure = new Error('EACCES reading tasks.json');
    const cleanup = deferred();
    h.runnerStart.mockRejectedValue(failure);
    h.runnerShutdown.mockReturnValue(cleanup.promise);
    await boot();
    expect(h.taskIpcAvailable).toBe(false);
    expect(h.unconfigureTaskIpc).toHaveBeenCalledTimes(1);
    expect(h.runnerShutdown).toHaveBeenCalledTimes(1);
    expect(h.ledgerConstructor).toHaveBeenCalledTimes(1);
    expect(h.runnerConstructor).toHaveBeenCalledTimes(1);
    expect(h.ledger.createTask).not.toHaveBeenCalled();
    expect(h.ledger.transitionTask).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      '[BotTaskRunner] Startup recovery failed; task execution unavailable:',
      failure
    );
    expect(h.configureBroker).toHaveBeenCalledTimes(1);
    quit();
    await flush();
    expect(h.cliShutdown).not.toHaveBeenCalled();
    expect(h.oriaCoreShutdown).not.toHaveBeenCalled();
    cleanup.resolve();
    await flush();
    expect(h.cliShutdown).toHaveBeenCalledTimes(1);
    expect(h.oriaCoreShutdown).toHaveBeenCalledTimes(1);
  });

  it('starts emergency backend shutdown at the five-second deadline despite a pending task handle', async () => {
    h.runnerShutdown.mockReturnValue(new Promise(() => undefined));
    await boot();
    quit();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.cliShutdown).not.toHaveBeenCalled();
    expect(h.oriaCoreShutdown).not.toHaveBeenCalled();
    expect(h.reapSidecars).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.cliShutdown).toHaveBeenCalledTimes(1);
    expect(h.oriaCoreShutdown).toHaveBeenCalledTimes(1);
    expect(h.unconfigureTaskIpc).toHaveBeenCalledTimes(1);
    expect(h.taskIpcAvailable).toBe(false);
    expect(h.reapSidecars).toHaveBeenCalledTimes(1);
    expect(h.quit).toHaveBeenCalledTimes(1);
    expect(h.cliShutdown.mock.invocationCallOrder[0]).toBeLessThan(
      h.reapSidecars.mock.invocationCallOrder[0]
    );
    expect(h.oriaCoreShutdown.mock.invocationCallOrder[0]).toBeLessThan(
      h.reapSidecars.mock.invocationCallOrder[0]
    );
  });
});

describe('nonblocking Electron startup', () => {
  it('registers runtime, initialization and task IPC before starting deferred work and opening the window', async () => {
    const runtime = deferred();
    const environment = deferred();
    h.runtimeInitialize.mockReturnValue(runtime.promise);
    h.preloadEnvironment.mockReturnValue(environment.promise.then(() => ({ PATH: '/shell/bin' })));
    await boot();
    expect(h.runtimeInitialize).toHaveBeenCalledTimes(1);
    expect(h.preloadEnvironment).toHaveBeenCalledTimes(1);
    for (const registration of [
      h.registerRuntimeIpc,
      h.registerInitializationIpc,
      h.configureTaskIpc,
    ]) {
      expect(registration.mock.invocationCallOrder[0]).toBeLessThan(
        h.runtimeInitialize.mock.invocationCallOrder[0]
      );
      expect(registration.mock.invocationCallOrder[0]).toBeLessThan(
        h.preloadEnvironment.mock.invocationCallOrder[0]
      );
      expect(registration.mock.invocationCallOrder[0]).toBeLessThan(
        h.createWindow.mock.invocationCallOrder[0]
      );
    }
    expect(h.initializeMcp).not.toHaveBeenCalled();
    expect(h.runnerStart).not.toHaveBeenCalled();
    let prerequisitesReady = false;
    const prerequisites = h.runnerConstructor.mock.calls[0][2].waitForStartup().then(() => {
      prerequisitesReady = true;
    });
    expect(h.taskIpcAvailable).toBe(true);
    runtime.resolve();
    await flush();
    expect(h.initializeMcp).not.toHaveBeenCalled();
    expect(prerequisitesReady).toBe(false);
    environment.resolve();
    await flush();
    await prerequisites;
    expect(prerequisitesReady).toBe(true);
    expect(h.initializeMcp).toHaveBeenCalledTimes(1);
    expect(h.configureBroker).toHaveBeenCalledTimes(1);
  });

  it('logs deferred runtime and environment failures while continuing startup', async () => {
    const runtimeFailure = new Error('gateway did not become ready');
    const environmentFailure = new Error('login shell failed');
    h.runtimeInitialize.mockRejectedValue(runtimeFailure);
    h.preloadEnvironment.mockRejectedValue(environmentFailure);
    await boot();
    expect(console.error).toHaveBeenCalledWith(
      '[Oria Core] Gateway readiness failed:',
      runtimeFailure
    );
    expect(console.error).toHaveBeenCalledWith(
      '[ShellEnv] Shell environment preload failed:',
      environmentFailure
    );
    expect(h.configureBroker).toHaveBeenCalledTimes(1);
  });

  it('does not start services when app readiness arrives after shutdown', async () => {
    const ready = deferred();
    h.whenReady.mockReturnValue(ready.promise);
    bootstrapElectronApp();
    quit();
    await flush();
    ready.resolve();
    await flush();
    expect(h.createComposition).not.toHaveBeenCalled();
    expect(h.createWindow).not.toHaveBeenCalled();
    expect(h.registerShortcut).not.toHaveBeenCalled();
  });

  it('shuts down a composition that arrives after quit without registering IPC or opening a window', async () => {
    const composition = deferred();
    h.createComposition.mockImplementation(async () => {
      await composition.promise;
      return { initialize: h.runtimeInitialize, shutdown: h.oriaCoreShutdown };
    });
    bootstrapElectronApp();
    await flush();
    quit();
    await flush();
    composition.resolve();
    await flush();
    expect(h.oriaCoreShutdown).toHaveBeenCalledTimes(1);
    expect(h.registerRuntimeIpc).not.toHaveBeenCalled();
    expect(h.configureTaskIpc).not.toHaveBeenCalled();
    expect(h.runtimeInitialize).not.toHaveBeenCalled();
    expect(h.createWindow).not.toHaveBeenCalled();
  });

  it('ignores activation and deferred startup completion once shutdown begins', async () => {
    const runtime = deferred();
    h.runtimeInitialize.mockReturnValue(runtime.promise);
    await boot();
    quit();
    await flush();
    h.listeners.get('activate')!({ preventDefault: vi.fn() });
    runtime.resolve();
    await flush();
    expect(h.createWindow).toHaveBeenCalledTimes(1);
    expect(h.initializeMcp).not.toHaveBeenCalled();
    expect(h.startScheduler).not.toHaveBeenCalled();
    expect(h.registerShortcut).toHaveBeenCalledTimes(1);
  });

  it.each(['migration', 'mcp'] as const)(
    'does not resume services when %s completes after shutdown',
    async (phase) => {
      const startup = deferred();
      if (phase === 'migration')
        h.migrateCredentials.mockImplementation(async () => {
          await startup.promise;
          return 'succeeded';
        });
      else h.initializeMcp.mockReturnValue(startup.promise);
      await boot();
      quit();
      await flush();
      startup.resolve();
      await flush();
      expect(h.configureBroker).not.toHaveBeenCalled();
      expect(h.startScheduler).not.toHaveBeenCalled();
      if (phase === 'migration') expect(h.initializeMcp).not.toHaveBeenCalled();
      // A late MCP initializer can have opened a watcher after the first cleanup.
      expect(h.shutdownMcp).toHaveBeenCalledTimes(phase === 'mcp' ? 2 : 1);
    }
  );

  it('opens the shell with the invalid service when runtime verification fails', async () => {
    const failure = new Error('invalid runtime manifest');
    h.createComposition.mockRejectedValue(failure);
    await boot();
    expect(h.createInvalidRuntime).toHaveBeenCalledWith(failure);
    expect(h.registerRuntimeIpc).toHaveBeenCalledTimes(1);
    expect(h.runtimeInitialize).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith('[Oria Core] Runtime verification failed:', failure);
  });

  it('logs cleanup failure for a composition that arrives after quit', async () => {
    const composition = deferred();
    const failure = new Error('runtime cleanup failed');
    h.createComposition.mockImplementation(async () => {
      await composition.promise;
      return { initialize: h.runtimeInitialize, shutdown: h.oriaCoreShutdown };
    });
    h.oriaCoreShutdown.mockRejectedValue(failure);
    bootstrapElectronApp();
    await flush();
    quit();
    await flush();
    composition.resolve();
    await flush();
    expect(console.error).toHaveBeenCalledWith('[Oria Core] Late startup cleanup failed:', failure);
    expect(h.createWindow).not.toHaveBeenCalled();
    expect(h.registerRuntimeIpc).not.toHaveBeenCalled();
  });
});
