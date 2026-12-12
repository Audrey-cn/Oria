import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './helpers/electron-boot-background';

type Status = { state: string; version: string; commit: string };
const h = vi.hoisted(() => ({
  listeners: new Map<string, (event: { preventDefault(): void }) => void>(),
  whenReady: vi.fn(),
  configureWorkspace: vi.fn(),
  registerRuntime: vi.fn(() => () => {}),
  composition: vi.fn(),
  initialize: vi.fn(),
  initializeUpdater: vi.fn(async () => undefined),
  stopDaemon: vi.fn(async () => {}),
  getStatus: vi.fn(),
  onStatus: vi.fn(),
  unsubscribe: vi.fn(),
  syncRunMode: vi.fn(async () => undefined),
  preload: vi.fn(),
  createWindow: vi.fn(),
  getMainWindow: vi.fn((): EventEmitter | null => null),
  commandShutdown: vi.fn(async () => {}),
}));
vi.mock('electron', () => ({
  app: {
    whenReady: h.whenReady,
    on: (name: string, callback: (event: { preventDefault(): void }) => void) =>
      h.listeners.set(name, callback),
    setAppUserModelId: vi.fn(),
    getPath: () => '/virtual/boot-profile',
    getVersion: () => '1.0.0',
    getAppPath: () => '/virtual/boot-app',
    isPackaged: false,
    quit: vi.fn(),
  },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  autoUpdater: {
    on: (name: string, listener: () => void) => h.listeners.set(name, listener),
  },
  Menu: { setApplicationMenu: vi.fn() },
  session: { defaultSession: {} },
  powerSaveBlocker: {},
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
vi.mock('@electron/app/agent-runtime-composition', () => ({
  configureAgentRuntimePorts: vi.fn(),
  configureRunModeWorkspacePort: h.configureWorkspace,
  createOriaCoreRuntimeComposition: h.composition,
  getOriaCoreInitializationApi: () => undefined,
}));
vi.mock('@electron/modules/oria-engine', () => ({
  createInvalidOriaCoreRuntimeService: vi.fn(),
  reapOriaCoreSidecarPids: async () => {},
  registerOriaCoreRuntimeIpc: h.registerRuntime,
}));
vi.mock('@electron/modules/oria-engine/initialization-ipc', () => ({
  registerOriaCoreInitializationIpc: vi.fn(),
}));
vi.mock('@electron/modules/shell-env/service', () => ({ preloadShellEnvironment: h.preload }));
vi.mock('@electron/app/main-window', () => ({
  createMainWindow: h.createWindow,
  getMainWindow: h.getMainWindow,
}));
vi.mock('@electron/modules/bot-task-ledger', () => ({
  BotGoalStore: class {},
  BotTaskLedgerService: class {},
}));
vi.mock('@electron/modules/bot-task-runner', () => ({
  BotTaskRunnerService: class {
    start = async () => {};
    shutdownForRestart = async () => {};
  },
  CliBotTaskExecutor: class {},
  OriaCoreBotTaskExecutor: class {},
}));
vi.mock('@electron/modules/bot-task-ledger/ipc', () => ({
  configureBotTaskLedgerIpc: () => () => {},
}));
vi.mock('@electron/modules/cli-agent-bot', () => ({
  cliAgentBotService: { shutdown: async () => {} },
}));
vi.mock('@electron/app/startup-credential-migration', () => ({
  runStartupCredentialMigration: () => new Promise(() => {}),
}));
vi.mock('@electron/shared/csp', () => ({ installCSPHeaders: vi.fn() }));
vi.mock('@electron/modules/quick-window', () => ({
  registerQuickWindowShortcut: vi.fn(),
  unregisterQuickWindowShortcut: vi.fn(),
}));
vi.mock('@electron/modules/window-chrome/ipc', () => ({ restoreWindowChromeState: vi.fn() }));
vi.mock('@electron/modules/auto-updater', () => ({
  autoUpdaterService: { initialize: h.initializeUpdater },
}));
vi.mock('@electron/modules/browser/service', () => ({
  browserRuntimeService: { shutdown: async () => {} },
}));
vi.mock('@electron/modules/terminal', () => ({ terminalService: { killAll: async () => {} } }));
vi.mock('@electron/modules/command-executor', () => ({
  commandExecutorService: { shutdown: h.commandShutdown },
}));
vi.mock('@electron/modules/automations/service', () => ({
  startAutomationScheduler: vi.fn(),
  stopAutomationScheduler: vi.fn(),
  startAutomationTriggers: vi.fn(),
  stopAutomationTriggers: vi.fn(),
}));
vi.mock('@electron/modules/app-server/service', () => ({ stopAppServer: async () => {} }));
vi.mock('@electron/services/sentry', () => ({ initSentryMain: vi.fn() }));
vi.mock('@electron/services/database', () => ({ databaseService: { close: vi.fn() } }));
vi.mock('@electron/modules/native-menu/service', () => ({ buildApplicationMenu: () => null }));
vi.mock('@electron/app/tool-builder-composition', () => ({ configureToolBuilderPorts: vi.fn() }));
vi.mock('@electron/modules/preview-watch/ipc', () => ({ closePreviewWatchers: vi.fn() }));
vi.mock('@electron/modules/mcp', () => ({
  configureTrustedCuaRuntimeOwnership: vi.fn(),
  mcpHostService: { shutdown: async () => {}, getRuntimeRegistry: () => ({}) },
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
  configureConnectorBroker: vi.fn(),
  connectorToolRegistration: vi.fn(),
  shutdownConfiguredConnectorBroker: async () => {},
}));
vi.mock('@electron/modules/plugins/plugin-registry', () => ({
  pluginRegistryService: {},
  resolveVerifiedConnectorOwner: vi.fn(),
  serializeMarketplacePluginForRenderer: vi.fn(),
  serializeMarketplaceSourceForRenderer: vi.fn(),
}));
vi.mock('@electron/modules/tool-registry/service', () => ({
  toolRegistryService: { setApprovalOwnerRunCancellationPort: vi.fn() },
  syncRunModeFromExecutionPolicy: h.syncRunMode,
}));
vi.mock('@electron/modules/tool-registry', () => ({ toolRegistryService: {} }));
vi.mock('@electron/modules/plugins/builtin-plugins', () => ({
  BuiltinPluginStateReadError: class extends Error {},
  getActiveCuaMcpRuntimeOwnership: vi.fn(),
  listBuiltinMcpCredentialRefs: vi.fn(),
  migrateBuiltinMcpOwnershipCredentials: vi.fn(),
  syncAllBuiltinMcpConfigs: vi.fn(),
  updateVersionCoupledBuiltinPlugins: vi.fn(),
}));

import { bootstrapElectronApp } from '../../electron/app/lifecycle';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
const status = (state: string): Status => ({ state, version: '1', commit: 'test' });
const flush = () => vi.advanceTimersByTimeAsync(0);
const timings = () =>
  vi
    .mocked(console.info)
    .mock.calls.flat()
    .filter((line) => String(line).startsWith('[BootTiming]'));
let emit: (value: Status) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.listeners.clear();
  h.getMainWindow.mockReturnValue(null);
  h.whenReady.mockResolvedValue(undefined);
  h.initialize.mockImplementation(() => new Promise(() => {}));
  h.preload.mockImplementation(() => new Promise(() => {}));
  h.getStatus.mockReturnValue(status('starting'));
  h.onStatus.mockImplementation((listener) => {
    emit = listener;
    return h.unsubscribe;
  });
  h.composition.mockResolvedValue({
    initialize: h.initialize,
    getProfileContext: vi.fn(async () => ({ activeProfile: 'writer' })),
    getSafetyConfig: vi.fn(async () => ({ values: { executionPolicy: 'balanced' } })),
    getStatus: h.getStatus,
    onStatus: h.onStatus,
    shutdown: async () => {},
    stopLocalDaemon: h.stopDaemon,
  });
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('main process boot timings', () => {
  it('binds the workspace compatibility state before runtime IPC starts', async () => {
    const workspace = { get: vi.fn(), set: vi.fn() };
    h.configureWorkspace.mockReturnValue(workspace);
    bootstrapElectronApp({ runtimeAuthority: 'oriaCore' });
    expect(h.configureWorkspace).toHaveBeenCalledWith('oriaCore');
    expect(h.registerRuntime).not.toHaveBeenCalled();
    await flush();
    expect(h.registerRuntime).toHaveBeenCalledWith(expect.any(Object), workspace);
  });

  it.each([undefined, 'keep_daemon', 'quit_with_window'] as const)(
    'uses the persisted %s behavior for window close and explicit quit',
    async (behavior) => {
      const { sessionStore } = await import('@electron/modules/session-store/service');
      const { app } = await import('electron');
      vi.spyOn(sessionStore, 'getSettings').mockReturnValue({
        ...sessionStore.getSettings(),
        // close-to-companion supersedes quit_with_window (desktop-preferences migration).
        closeToCompanion: false,
        windowCloseBehavior: behavior,
      });
      bootstrapElectronApp();
      await flush();
      h.listeners.get('window-all-closed')!({ preventDefault: vi.fn() });
      expect(app.quit).toHaveBeenCalledTimes(behavior === 'quit_with_window' ? 1 : 0);
      vi.mocked(app.quit).mockClear();
      const drained = deferred<void>();
      h.stopDaemon.mockImplementation(() => drained.promise);
      h.listeners.get('will-quit')!({ preventDefault: vi.fn() });
      await flush();
      expect(h.stopDaemon).toHaveBeenCalledTimes(behavior === 'quit_with_window' ? 1 : 0);
      if (behavior === 'quit_with_window') {
        expect(app.quit).not.toHaveBeenCalled();
        drained.resolve();
        await flush();
      }
      expect(app.quit).toHaveBeenCalledOnce();
    }
  );

  it('quits only after the main window actually closes, even with another window open', async () => {
    const { app } = await import('electron');
    const { sessionStore } = await import('@electron/modules/session-store/service');
    vi.spyOn(sessionStore, 'getSettings').mockReturnValue({
      ...sessionStore.getSettings(),
      // close-to-companion supersedes quit_with_window (desktop-preferences migration).
      closeToCompanion: false,
      windowCloseBehavior: 'quit_with_window',
    });
    bootstrapElectronApp();
    await flush();
    const main = new EventEmitter();
    const auxiliary = new EventEmitter();
    h.getMainWindow.mockReturnValue(main);
    const created = h.listeners.get('browser-window-created') as unknown as (
      event: object,
      win: EventEmitter
    ) => void;
    created({}, main);
    created({}, auxiliary);
    auxiliary.emit('close', { preventDefault: vi.fn() });
    auxiliary.emit('closed');
    main.emit('close', { preventDefault: vi.fn() });
    expect(app.quit).not.toHaveBeenCalled();
    main.emit('closed');
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it('allows native updater window closes before the ordinary before-quit event', async () => {
    const { sessionStore } = await import('@electron/modules/session-store/service');
    vi.spyOn(sessionStore, 'getSettings').mockReturnValue({
      ...sessionStore.getSettings(),
      closeToCompanion: true,
    });
    bootstrapElectronApp();
    const main = new EventEmitter();
    h.getMainWindow.mockReturnValue(main);
    const event = { preventDefault: vi.fn() };
    const created = h.listeners.get('browser-window-created') as unknown as (
      event: object,
      win: EventEmitter
    ) => void;
    created({}, main);
    await flush();
    expect(h.initializeUpdater).toHaveBeenCalledOnce();
    h.listeners.get('before-quit-for-update')!(event);
    main.emit('close', event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('holds quit until the command executor has drained its children', async () => {
    const { app } = await import('electron');
    const cleanup = deferred<void>();
    h.commandShutdown.mockReturnValueOnce(cleanup.promise);
    bootstrapElectronApp();
    await flush();
    h.listeners.get('will-quit')!({ preventDefault: vi.fn() });
    await flush();
    expect(h.commandShutdown).toHaveBeenCalledOnce();
    expect(app.quit).not.toHaveBeenCalled();
    cleanup.resolve();
    await flush();
    expect(app.quit).toHaveBeenCalledOnce();
  });

  it('uses one elapsed clock and records actual readiness once without waiting to create the window', async () => {
    const ready = deferred<void>();
    const env = deferred<Record<string, string>>();
    h.whenReady.mockReturnValue(ready.promise);
    h.preload.mockReturnValue(env.promise);
    bootstrapElectronApp();
    await vi.advanceTimersByTimeAsync(25);
    ready.resolve();
    await flush();
    expect(h.createWindow).toHaveBeenCalledOnce();
    expect(timings()).toEqual(['[BootTiming] main-ready 25ms', '[BootTiming] window-created 25ms']);
    await vi.advanceTimersByTimeAsync(50);
    env.resolve({ PRIVATE_BOOT_VALUE: 'must-not-appear' });
    await flush();
    emit(status('starting'));
    expect(timings()).toEqual([
      '[BootTiming] main-ready 25ms',
      '[BootTiming] window-created 25ms',
      '[BootTiming] shell-env-done 75ms',
    ]);
    await vi.advanceTimersByTimeAsync(25);
    emit(status('ready'));
    emit(status('ready'));
    await flush();
    expect(h.syncRunMode).toHaveBeenCalledExactlyOnceWith('balanced');
    expect(timings()).toEqual([
      '[BootTiming] main-ready 25ms',
      '[BootTiming] window-created 25ms',
      '[BootTiming] shell-env-done 75ms',
      '[BootTiming] gateway-ready 100ms',
    ]);
    expect(h.unsubscribe).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('must-not-appear');
  });

  it('does not mistake a completed non-ready initialize call for gateway readiness', async () => {
    h.initialize.mockResolvedValue(status('stopped'));
    bootstrapElectronApp();
    await flush();
    expect(timings()).not.toContainEqual(expect.stringContaining('gateway-ready'));
    emit(status('ready'));
    expect(timings()).toContain('[BootTiming] gateway-ready 0ms');
  });

  it('observes an already-ready snapshot and cleans up a synchronously delivered ready subscription', async () => {
    h.getStatus.mockReturnValue(status('ready'));
    h.onStatus.mockImplementation((listener) => {
      listener(status('ready'));
      return h.unsubscribe;
    });
    bootstrapElectronApp();
    await flush();
    expect(timings().filter((line) => String(line).includes('gateway-ready'))).toHaveLength(1);
    expect(h.unsubscribe).toHaveBeenCalledOnce();
  });

  it('disposes the pending readiness observer on quit and ignores a late ready event', async () => {
    bootstrapElectronApp();
    await flush();
    h.listeners.get('will-quit')!({ preventDefault: vi.fn() });
    emit(status('ready'));
    await flush();
    expect(h.unsubscribe).toHaveBeenCalledOnce();
    expect(timings()).not.toContainEqual(expect.stringContaining('gateway-ready'));
  });
});
