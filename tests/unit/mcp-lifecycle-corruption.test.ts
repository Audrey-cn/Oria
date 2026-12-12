import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './helpers/electron-boot-background';

const lifecycleHarness = vi.hoisted(() => {
  const appListeners = new Map<string, (event: { preventDefault: () => void }) => void>();
  return {
    appPaths: {
      userData: '/tmp/newcc-mcp-lifecycle-profile',
      home: '/tmp/newcc-mcp-lifecycle-home',
    },
    appListeners,
    appOn: vi.fn((event: string, listener: (event: { preventDefault: () => void }) => void) => {
      appListeners.set(event, listener);
    }),
    appQuit: vi.fn(),
    appExit: vi.fn(),
    createMainWindow: vi.fn(),
    registerQuickWindowShortcut: vi.fn(),
    startAutomationScheduler: vi.fn(),
    startAutomationTriggers: vi.fn(),
    syncBuiltinMcpConfigs: vi.fn(),
    updateVersionCoupledBuiltinPlugins: vi.fn(async () => undefined),
    configureTrustedCuaRuntimeOwnership: vi.fn(),
    initializeMcp: vi.fn(async () => undefined),
    migrateStoredCredentials: vi.fn(async () => undefined),
    migrateBuiltinOwnershipCredentials: vi.fn(async () => undefined),
    setAdditionalReferenceProvider: vi.fn(),
    shutdownMcp: vi.fn(async () => undefined),
    runtimeRegistry: { revokeOwner: vi.fn() },
    userStorageReady: vi.fn(() => true),
    configureConnectorPersistence: vi.fn(),
    recoverConnectorTransaction: vi.fn(),
    configureConnectorBroker: vi.fn(() => ({
      rehydrate: lifecycleHarness.rehydrateConnectorBroker,
    })),
    rehydrateConnectorBroker: vi.fn(async () => undefined),
    shutdownConnectorBroker: vi.fn(async () => undefined),
    stopAppServer: vi.fn(async () => undefined),
    closeBrowser: vi.fn(async () => undefined),
    shutdownTerminal: vi.fn(async () => undefined),
    closeDatabase: vi.fn(),
  };
});

vi.mock('electron', () => ({
  app: {
    whenReady: vi.fn(() => Promise.resolve()),
    on: lifecycleHarness.appOn,
    setAppUserModelId: vi.fn(),
    getPath: vi.fn((name: string) =>
      name === 'userData' ? lifecycleHarness.appPaths.userData : lifecycleHarness.appPaths.home
    ),
    quit: lifecycleHarness.appQuit,
    exit: lifecycleHarness.appExit,
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  autoUpdater: undefined,
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  Menu: { setApplicationMenu: vi.fn() },
  nativeTheme: { themeSource: 'system' },
  session: { defaultSession: {} },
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

vi.mock('@electron/shared/csp', () => ({ installCSPHeaders: vi.fn() }));
vi.mock('@electron/modules/quick-window', () => ({
  registerQuickWindowShortcut: lifecycleHarness.registerQuickWindowShortcut,
  unregisterQuickWindowShortcut: vi.fn(),
}));
vi.mock('@electron/modules/auto-updater', () => ({
  autoUpdaterService: { initialize: vi.fn() },
}));
vi.mock('@electron/modules/browser/service', () => ({
  browserRuntimeService: { shutdown: lifecycleHarness.closeBrowser },
}));
vi.mock('@electron/modules/mcp', () => ({
  configureTrustedCuaRuntimeOwnership: lifecycleHarness.configureTrustedCuaRuntimeOwnership,
  mcpHostService: {
    initialize: lifecycleHarness.initializeMcp,
    migrateStoredCredentials: lifecycleHarness.migrateStoredCredentials,
    shutdown: lifecycleHarness.shutdownMcp,
    getRuntimeRegistry: vi.fn(() => lifecycleHarness.runtimeRegistry),
    isUserStorageReady: lifecycleHarness.userStorageReady,
  },
}));
vi.mock('@electron/modules/connectors', () => ({
  configureConnectorPersistence: lifecycleHarness.configureConnectorPersistence,
  recoverConfiguredConnectorTransaction: lifecycleHarness.recoverConnectorTransaction,
  configureConnectorBroker: lifecycleHarness.configureConnectorBroker,
  connectorToolRegistration: vi.fn(() => ({
    registerOwnerTools: vi.fn(),
    unregisterOwnerTools: vi.fn(),
  })),
  shutdownConfiguredConnectorBroker: lifecycleHarness.shutdownConnectorBroker,
}));
vi.mock('@electron/modules/plugins/plugin-registry', () => ({
  pluginRegistryService: {},
  resolveVerifiedConnectorOwner: vi.fn(() => undefined),
  serializeMarketplacePluginForRenderer: vi.fn(),
  serializeMarketplaceSourceForRenderer: vi.fn(),
}));
vi.mock('@electron/modules/tool-registry', () => ({ toolRegistryService: {} }));
vi.mock('@electron/modules/plugins/builtin-plugins', () => {
  class BuiltinPluginStateReadError extends Error {
    constructor(
      readonly filePath: string,
      detail: string
    ) {
      super(`Failed to read built-in plugin state at "${filePath}": ${detail}`);
      this.name = 'BuiltinPluginStateReadError';
    }
  }

  return {
    BuiltinPluginStateReadError,
    getActiveCuaMcpRuntimeOwnership: vi.fn(() => undefined),
    listBuiltinMcpCredentialRefs: vi.fn(() => new Set()),
    migrateBuiltinMcpOwnershipCredentials: lifecycleHarness.migrateBuiltinOwnershipCredentials,
    syncAllBuiltinMcpConfigs: lifecycleHarness.syncBuiltinMcpConfigs,
    updateVersionCoupledBuiltinPlugins: lifecycleHarness.updateVersionCoupledBuiltinPlugins,
  };
});
vi.mock('@electron/modules/mcp/static-credential-store', () => ({
  mcpStaticCredentialStore: {
    setAdditionalReferenceProvider: lifecycleHarness.setAdditionalReferenceProvider,
  },
}));
vi.mock('@electron/modules/terminal', () => ({
  terminalService: { killAll: lifecycleHarness.shutdownTerminal },
}));
vi.mock('@electron/modules/automations/service', () => ({
  startAutomationScheduler: lifecycleHarness.startAutomationScheduler,
  stopAutomationScheduler: vi.fn(),
  startAutomationTriggers: lifecycleHarness.startAutomationTriggers,
  stopAutomationTriggers: vi.fn(),
}));
vi.mock('@electron/modules/app-server/service', () => ({
  stopAppServer: lifecycleHarness.stopAppServer,
}));
vi.mock('@electron/app/main-window', () => ({
  createMainWindow: lifecycleHarness.createMainWindow,
  getMainWindow: vi.fn(() => null),
}));
vi.mock('@electron/services/sentry', () => ({ initSentryMain: vi.fn() }));
vi.mock('@electron/services/database', () => ({
  databaseService: { close: lifecycleHarness.closeDatabase },
}));
vi.mock('@electron/modules/shell-env/service', () => ({
  preloadShellEnvironment: vi.fn(async () => ({})),
}));
vi.mock('@electron/modules/native-menu/service', () => ({
  buildApplicationMenu: vi.fn(() => null),
}));
vi.mock('@electron/app/tool-builder-composition', () => ({ configureToolBuilderPorts: vi.fn() }));
vi.mock('@electron/app/agent-runtime-composition', () => ({
  configureAgentRuntimePorts: vi.fn(),
  configureRunModeWorkspacePort: vi.fn(),
}));

import { bootstrapElectronApp } from '../../electron/app/lifecycle';
import { McpSettingsReadError } from '../../electron/modules/mcp/settings-store';
import { BuiltinPluginStateReadError } from '../../electron/modules/plugins/builtin-plugins';
import {
  listOriaCoreSidecarPids,
  recordOriaCoreSidecarPid,
  releaseOriaCoreSidecarPid,
} from '../../electron/modules/oria-engine/sidecar-pids';

const temporaryDirectories: string[] = [];

describe('Electron lifecycle with corrupted MCP settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    lifecycleHarness.appListeners.clear();
    lifecycleHarness.initializeMcp.mockResolvedValue(undefined);
    lifecycleHarness.shutdownMcp.mockResolvedValue(undefined);
    lifecycleHarness.stopAppServer.mockResolvedValue(undefined);
    lifecycleHarness.closeBrowser.mockResolvedValue(undefined);
    lifecycleHarness.shutdownTerminal.mockResolvedValue(undefined);
    lifecycleHarness.closeDatabase.mockReset();
    lifecycleHarness.rehydrateConnectorBroker.mockResolvedValue(undefined);
    lifecycleHarness.shutdownConnectorBroker.mockResolvedValue(undefined);
    lifecycleHarness.userStorageReady.mockReturnValue(true);
    lifecycleHarness.appPaths.userData = '/tmp/newcc-mcp-lifecycle-profile';
    lifecycleHarness.appPaths.home = '/tmp/newcc-mcp-lifecycle-home';
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('records the settings error and still creates the main window', async () => {
    const settingsError = new McpSettingsReadError('/tmp/mcp-settings.json', 'Unexpected EOF');
    lifecycleHarness.syncBuiltinMcpConfigs.mockImplementationOnce(() => {
      throw settingsError;
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() => expect(lifecycleHarness.createMainWindow).toHaveBeenCalledTimes(1));

    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      '[MCP] Built-in config sync skipped because settings are unreadable:',
      settingsError
    );
    expect(lifecycleHarness.initializeMcp).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('preserves parseable corrupt ownership state and MCP settings while continuing startup', async () => {
    const profilePath = mkdtempSync(join(tmpdir(), 'newcc-builtin-state-startup-'));
    temporaryDirectories.push(profilePath);
    const statePath = join(profilePath, 'builtin-plugins.json');
    const settingsPath = join(profilePath, 'mcp-settings.json');
    const corruptContents = JSON.stringify({
      'cua-driver': {
        enabled: false,
        installed: true,
        mcpOwnership: {
          active: true,
          managedCuaDriver: { type: 'stdio', command: '/managed/cua-driver' },
          hadPreviousCuaDriver: true,
          previousCuaDriver: { type: 'stdio', command: 42 },
          hadPreviousComputerUse: false,
        },
      },
    });
    const settingsContents = JSON.stringify({
      mcpServers: { 'cua-driver': { type: 'stdio', command: '/managed/cua-driver' } },
    });
    writeFileSync(statePath, corruptContents, 'utf8');
    writeFileSync(settingsPath, settingsContents, 'utf8');
    const stateError = new BuiltinPluginStateReadError(
      statePath,
      'previous CUA Driver requires a command'
    );
    lifecycleHarness.syncBuiltinMcpConfigs.mockImplementationOnce(() => {
      throw stateError;
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() => expect(lifecycleHarness.createMainWindow).toHaveBeenCalledTimes(1));

    expect(readFileSync(statePath, 'utf8')).toBe(corruptContents);
    expect(readFileSync(settingsPath, 'utf8')).toBe(settingsContents);
    expect(consoleError).toHaveBeenCalledWith(
      '[Plugins] Built-in MCP config sync skipped because plugin state is unreadable:',
      stateError
    );
    expect(lifecycleHarness.initializeMcp).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.startAutomationScheduler).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.startAutomationTriggers).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.registerQuickWindowShortcut).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.configureConnectorPersistence.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycleHarness.recoverConnectorTransaction.mock.invocationCallOrder[0]!
    );
    expect(lifecycleHarness.recoverConnectorTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycleHarness.syncBuiltinMcpConfigs.mock.invocationCallOrder[0]!
    );
    expect(lifecycleHarness.initializeMcp.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycleHarness.rehydrateConnectorBroker.mock.invocationCallOrder[0]!
    );
    expect(lifecycleHarness.createMainWindow.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycleHarness.rehydrateConnectorBroker.mock.invocationCallOrder[0]!
    );
    consoleError.mockRestore();
  });

  it('keeps user MCP startup isolated when connector recovery fails closed', async () => {
    const connectorError = new Error('Connector transaction journal is unreadable.');
    lifecycleHarness.recoverConnectorTransaction.mockImplementationOnce(() => {
      throw connectorError;
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() => expect(lifecycleHarness.createMainWindow).toHaveBeenCalledTimes(1));

    expect(consoleError).toHaveBeenCalledWith('[Connectors] 事务恢复失败；保持关闭。');
    expect(lifecycleHarness.syncBuiltinMcpConfigs).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.initializeMcp).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.configureConnectorBroker).not.toHaveBeenCalled();
    expect(lifecycleHarness.rehydrateConnectorBroker).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('preserves user-owned MCP settings after an ownership conflict and still creates the window', async () => {
    const profilePath = mkdtempSync(join(tmpdir(), 'newcc-mcp-ownership-startup-'));
    temporaryDirectories.push(profilePath);
    const settingsPath = join(profilePath, 'mcp-settings.json');
    const originalSettings = JSON.stringify({
      mcpServers: { 'cua-driver': { type: 'stdio', command: '/user/cua-driver' } },
    });
    writeFileSync(settingsPath, originalSettings, 'utf8');
    const ownershipError = new Error(
      'CUA Driver MCP ownership conflict: the user changed an Oria-managed key.'
    );
    lifecycleHarness.syncBuiltinMcpConfigs.mockImplementationOnce(() => {
      throw ownershipError;
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() => expect(lifecycleHarness.createMainWindow).toHaveBeenCalledTimes(1));

    expect(readFileSync(settingsPath, 'utf8')).toBe(originalSettings);
    expect(consoleError).toHaveBeenCalledWith(
      '[Plugins] Built-in MCP config sync skipped because MCP ownership changed:',
      ownershipError
    );
    expect(lifecycleHarness.initializeMcp).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.startAutomationScheduler).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.startAutomationTriggers).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.registerQuickWindowShortcut).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('启动同步意外失败仍保留主窗口并继续初始化', async () => {
    lifecycleHarness.syncBuiltinMcpConfigs.mockImplementationOnce(() => {
      throw new Error('Unexpected plugin bootstrap failure.');
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() => expect(lifecycleHarness.initializeMcp).toHaveBeenCalledTimes(1));
    expect(lifecycleHarness.createMainWindow).toHaveBeenCalledOnce();
    expect(consoleError).toHaveBeenCalledWith('[MCP] 内建配置同步失败；已关闭受信任所有权。');
    consoleError.mockRestore();
  });

  it('迁移拒绝后禁止同步和自动重试，继续初始化且保留主窗口', async () => {
    lifecycleHarness.migrateStoredCredentials.mockRejectedValueOnce(
      new Error('不可记录的迁移异常')
    );
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() =>
      expect(lifecycleHarness.initializeMcp).toHaveBeenCalledWith({ migrateCredentials: false })
    );
    expect(lifecycleHarness.createMainWindow).toHaveBeenCalledOnce();
    expect(lifecycleHarness.syncBuiltinMcpConfigs).not.toHaveBeenCalled();
    expect(lifecycleHarness.updateVersionCoupledBuiltinPlugins).not.toHaveBeenCalled();
    expect(lifecycleHarness.configureTrustedCuaRuntimeOwnership).toHaveBeenCalledWith(undefined);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('不可记录的迁移异常');
    consoleError.mockRestore();
  });

  it('MCP 初始化意外失败不能阻止主窗口', async () => {
    lifecycleHarness.initializeMcp.mockRejectedValueOnce(new Error('初始化异常'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith('[MCP] 运行时初始化失败；继续启动。')
    );
    expect(lifecycleHarness.createMainWindow).toHaveBeenCalledOnce();
    expect(lifecycleHarness.configureTrustedCuaRuntimeOwnership).toHaveBeenCalledWith(undefined);
    consoleError.mockRestore();
  });

  it('凭据迁移挂起时首窗已经创建，超时后不再同步或初始化', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    lifecycleHarness.migrateStoredCredentials.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.advanceTimersByTimeAsync(0);
    expect(lifecycleHarness.createMainWindow).toHaveBeenCalledOnce();
    expect(lifecycleHarness.initializeMcp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(lifecycleHarness.syncBuiltinMcpConfigs).not.toHaveBeenCalled();
    expect(lifecycleHarness.initializeMcp).not.toHaveBeenCalled();
    expect(lifecycleHarness.configureConnectorBroker).not.toHaveBeenCalled();
    expect(lifecycleHarness.configureTrustedCuaRuntimeOwnership).toHaveBeenCalledWith(undefined);
    consoleError.mockRestore();
  });

  it('fails soft and still creates the main window when userData is a symlink', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-lifecycle-link-'));
    temporaryDirectories.push(root);
    const externalProfile = join(root, 'external-profile');
    const profileLink = join(root, 'profile-link');
    const home = join(root, 'home');
    mkdirSync(externalProfile);
    mkdirSync(home);
    writeFileSync(join(externalProfile, 'sentinel'), 'unchanged', 'utf8');
    symlinkSync(externalProfile, profileLink);
    lifecycleHarness.appPaths.userData = profileLink;
    lifecycleHarness.appPaths.home = home;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    await vi.waitFor(() => expect(lifecycleHarness.createMainWindow).toHaveBeenCalledTimes(1));

    expect(consoleError).toHaveBeenCalledWith(
      '[MCP] Built-in config sync skipped because settings are unreadable:',
      expect.any(McpSettingsReadError)
    );
    expect(lifecycleHarness.syncBuiltinMcpConfigs).not.toHaveBeenCalled();
    expect(lifecycleHarness.initializeMcp).not.toHaveBeenCalled();
    expect(readFileSync(join(externalProfile, 'sentinel'), 'utf8')).toBe('unchanged');
    consoleError.mockRestore();
  });

  it('prevents quit until the MCP host has finished shutting down', async () => {
    const preventDefault = vi.fn();

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    lifecycleHarness.appListeners.get('will-quit')?.({ preventDefault });
    await vi.waitFor(() => expect(lifecycleHarness.appQuit).toHaveBeenCalledTimes(1));

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.shutdownConnectorBroker).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.shutdownMcp).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.shutdownConnectorBroker.mock.invocationCallOrder[0]).toBeLessThan(
      lifecycleHarness.shutdownMcp.mock.invocationCallOrder[0]!
    );
  });

  it('falls back to a bounded native exit when graceful quit does not re-enter will-quit', async () => {
    vi.useFakeTimers();
    const preventDefault = vi.fn();

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    lifecycleHarness.appListeners.get('will-quit')?.({ preventDefault });
    await vi.advanceTimersByTimeAsync(0);

    expect(lifecycleHarness.appQuit).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.appExit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(lifecycleHarness.appExit).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.appExit).toHaveBeenCalledWith(0);
  });

  it('bounds a cleanup that never settles before attempting graceful quit', async () => {
    vi.useFakeTimers();
    const preventDefault = vi.fn();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    lifecycleHarness.shutdownMcp.mockImplementationOnce(() => new Promise(() => undefined));

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    lifecycleHarness.appListeners.get('will-quit')?.({ preventDefault });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.appQuit).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalledWith(
      '[Lifecycle] Shutdown cleanup exceeded 5000ms; continuing with pending resources: connector-broker-and-mcp-host'
    );
    consoleError.mockRestore();
  });

  it('starts shutdown once and re-enters app.quit once across repeated will-quit events', async () => {
    vi.useFakeTimers();
    const firstPreventDefault = vi.fn();
    const secondPreventDefault = vi.fn();

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    const registeredWillQuit = lifecycleHarness.appListeners.get('will-quit');
    registeredWillQuit?.({ preventDefault: firstPreventDefault });
    registeredWillQuit?.({ preventDefault: secondPreventDefault });
    await vi.advanceTimersByTimeAsync(0);

    expect(firstPreventDefault).toHaveBeenCalledTimes(1);
    expect(secondPreventDefault).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.stopAppServer).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.shutdownMcp).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.closeBrowser).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.closeDatabase).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.appQuit).toHaveBeenCalledTimes(1);
  });

  it('waits for terminal shutdown cleanup before re-entering app.quit', async () => {
    let finishTerminalShutdown: (() => void) | undefined;
    lifecycleHarness.shutdownTerminal.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishTerminalShutdown = resolve;
        })
    );
    const preventDefault = vi.fn();

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    lifecycleHarness.appListeners.get('will-quit')?.({ preventDefault });
    await vi.waitFor(() => expect(lifecycleHarness.shutdownTerminal).toHaveBeenCalledTimes(1));

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(lifecycleHarness.appQuit).not.toHaveBeenCalled();

    finishTerminalShutdown?.();
    await vi.waitFor(() => expect(lifecycleHarness.appQuit).toHaveBeenCalledTimes(1));
  });
});

// R13-D01 F3: the quit path must reap sidecar PIDs this process recorded,
// even when the 5s cleanup budget runs out or the hard exit fallback fires.
// PIDs are above Linux's default pid_max and process.kill is mocked, so no
// real signal can ever leave these tests.
describe('Electron lifecycle reaps recorded sidecar PIDs on quit', () => {
  const FAKE_SIDECAR_PID = 41234567;

  beforeEach(() => {
    vi.clearAllMocks();
    lifecycleHarness.appListeners.clear();
    lifecycleHarness.shutdownMcp.mockResolvedValue(undefined);
    lifecycleHarness.stopAppServer.mockResolvedValue(undefined);
    lifecycleHarness.closeBrowser.mockResolvedValue(undefined);
    lifecycleHarness.shutdownTerminal.mockResolvedValue(undefined);
    lifecycleHarness.closeDatabase.mockReset();
    lifecycleHarness.rehydrateConnectorBroker.mockResolvedValue(undefined);
    lifecycleHarness.shutdownConnectorBroker.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    releaseOriaCoreSidecarPid(FAKE_SIDECAR_PID);
    vi.restoreAllMocks();
  });

  it('signals recorded sidecar PIDs when the cleanup budget runs out', async () => {
    vi.useFakeTimers();
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    recordOriaCoreSidecarPid(FAKE_SIDECAR_PID);
    lifecycleHarness.shutdownMcp.mockImplementationOnce(() => new Promise(() => undefined));

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    lifecycleHarness.appListeners.get('will-quit')?.({ preventDefault: vi.fn() });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(killSpy.mock.calls).toContainEqual([FAKE_SIDECAR_PID, 'SIGTERM']);
    expect(killSpy.mock.calls).toContainEqual([FAKE_SIDECAR_PID, 'SIGKILL']);
    expect(lifecycleHarness.appExit).toHaveBeenCalledWith(0);
    // The reap finished with the final signal: nothing left to hit later.
    expect(listOriaCoreSidecarPids()).toEqual([]);
  });

  it('reaps before the hard app.exit fallback instead of exiting with a live child', async () => {
    vi.useFakeTimers();
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    recordOriaCoreSidecarPid(FAKE_SIDECAR_PID);

    bootstrapElectronApp({ runtimeAuthority: 'legacy-dev' });
    lifecycleHarness.appListeners.get('will-quit')?.({ preventDefault: vi.fn() });
    // Cleanup itself is fast; the graceful quit never re-enters will-quit,
    // so the 1s fallback fires with the sidecar still recorded.
    await vi.advanceTimersByTimeAsync(30_000);

    const termOrder =
      killSpy.mock.invocationCallOrder[
        killSpy.mock.calls.findIndex(
          (call) => call[0] === FAKE_SIDECAR_PID && call[1] === 'SIGTERM'
        )
      ]!;
    const killOrder =
      killSpy.mock.invocationCallOrder[
        killSpy.mock.calls.findIndex(
          (call) => call[0] === FAKE_SIDECAR_PID && call[1] === 'SIGKILL'
        )
      ]!;
    expect(termOrder).toBeDefined();
    expect(killOrder).toBeDefined();
    expect(termOrder).toBeLessThan(killOrder);
    expect(killOrder).toBeLessThan(lifecycleHarness.appExit.mock.invocationCallOrder[0]!);
    expect(lifecycleHarness.appExit).toHaveBeenCalledWith(0);
    expect(listOriaCoreSidecarPids()).toEqual([]);
  });
});
