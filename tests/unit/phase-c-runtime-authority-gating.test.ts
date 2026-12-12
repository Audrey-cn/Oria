import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcileWorktrees } from './helpers/electron-boot-background';
import { bootstrapElectronApp } from '../../electron/app/lifecycle';
import { registerIpcHandlers } from '../../electron/ipc';

const harness = vi.hoisted(() => ({
  handle: vi.fn<(channel: string, listener: (...args: never[]) => unknown) => void>(),
  on: vi.fn<(channel: string, listener: (...args: never[]) => unknown) => void>(),
  startScheduler: vi.fn(),
  startTriggers: vi.fn(),
  rehydrateConnectors: vi.fn(async () => undefined),
}));

vi.mock('electron', () => ({
  default: {},
  app: {
    whenReady: async () => undefined,
    on: vi.fn(),
    once: vi.fn(),
    setAppUserModelId: vi.fn(),
    getPath: () => '/virtual/phase-c-profile',
    getVersion: () => '1.0.0',
    getAppPath: () => '/virtual/phase-c-app',
    isPackaged: false,
  },
  BrowserWindow: { getAllWindows: () => [] },
  autoUpdater: undefined,
  globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
  ipcMain: { handle: harness.handle, on: harness.on, removeHandler: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
  nativeTheme: { on: vi.fn(), removeListener: vi.fn() },
  powerSaveBlocker: {},
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
}));

vi.mock('@electron/app/agent-runtime-composition', () => ({
  configureAgentRuntimePorts: vi.fn(),
  configureRunModeWorkspacePort: vi.fn(),
  createOriaCoreRuntimeComposition: async () => ({
    initialize: async () => undefined,
    onStatus: () => vi.fn(),
    onProfilesChanged: () => vi.fn(),
  }),
  getOriaCoreInitializationApi: () => ({}),
}));
vi.mock('@electron/app/main-window', () => ({
  createMainWindow: vi.fn(),
  getMainWindow: () => null,
  restorePrimaryWindow: vi.fn(),
}));
vi.mock('@electron/app/tool-builder-composition', () => ({ configureToolBuilderPorts: vi.fn() }));
vi.mock('@electron/modules/automations/service', { spy: true });
vi.mock('@electron/modules/bot-task-runner', () => ({
  BotTaskRunnerService: class {
    start = async () => undefined;
  },
  CliBotTaskExecutor: class {},
  OriaCoreBotTaskExecutor: class {},
}));
vi.mock('@electron/modules/connectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@electron/modules/connectors')>()),
  configureConnectorPersistence: vi.fn(),
  recoverConfiguredConnectorTransaction: vi.fn(),
  configureConnectorBroker: () => ({ rehydrate: harness.rehydrateConnectors }),
}));
vi.mock('@electron/services/database-thread-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@electron/services/database-thread-state')>()),
  recoverDispatchingThreadTurns: async () => undefined,
}));
vi.mock('@electron/modules/mcp/settings-store', { spy: true });
vi.mock('@electron/modules/plugins/builtin-plugins', { spy: true });
vi.mock('@electron/modules/quick-window', () => ({
  registerQuickWindowShortcut: vi.fn(),
  toggleQuickWindow: vi.fn(),
  unregisterQuickWindowShortcut: vi.fn(),
}));
vi.mock('@electron/modules/shell-env/service', { spy: true });
vi.mock('@electron/services/dev-agent-server', () => ({ startDevAgentServer: async () => {} }));
vi.mock('@electron/services/sentry', () => ({ initSentryMain: vi.fn() }));

import {
  startAutomationScheduler,
  startAutomationTriggers,
} from '@electron/modules/automations/service';
import { mcpHostService } from '@electron/modules/mcp';
import { configureMcpSettingsStorage } from '@electron/modules/mcp/settings-store';
import {
  getActiveCuaMcpRuntimeOwnership,
  migrateBuiltinMcpOwnershipCredentials,
  syncAllBuiltinMcpConfigs,
  updateVersionCoupledBuiltinPlugins,
} from '@electron/modules/plugins/builtin-plugins';
import { preloadShellEnvironment } from '@electron/modules/shell-env/service';
import { sharedDesktopSandbox } from '@electron/modules/sandbox/desktop-sandbox';

const legacyChannels = [
  /^automations:/,
  /^context-engine:(?:compact-session|record-tool-digest)$/,
  /^mcp:/,
  /^preset-agents:/,
  /^agent:estimate-strategy-costs$/,
  /^agent:(resolve-strategy-model|classify-model-tier)$/,
  /^app-server:/,
  /^app-protocol:/,
];
const sharedChannels = [
  'computer-use:stop',
  'cli-agent-bot:detect',
  'bot-task:list',
  'bot-task:overview',
  'proposal-ledger:list',
  'plugins:list',
  'skill:list',
  'context-engine:get-cooling-pool',
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(startAutomationScheduler).mockImplementation(harness.startScheduler);
  vi.mocked(startAutomationTriggers).mockImplementation(harness.startTriggers);
  vi.mocked(configureMcpSettingsStorage).mockImplementation(() => undefined);
  vi.mocked(getActiveCuaMcpRuntimeOwnership).mockReturnValue(undefined);
  vi.mocked(migrateBuiltinMcpOwnershipCredentials).mockResolvedValue(undefined);
  vi.mocked(syncAllBuiltinMcpConfigs).mockImplementation(() => undefined);
  vi.mocked(updateVersionCoupledBuiltinPlugins).mockResolvedValue(undefined);
  vi.mocked(preloadShellEnvironment).mockResolvedValue({});
  vi.spyOn(mcpHostService, 'migrateStoredCredentials').mockResolvedValue(undefined);
  vi.spyOn(mcpHostService, 'initialize').mockResolvedValue(undefined);
  vi.spyOn(sharedDesktopSandbox, 'restoreTarget').mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

describe('Phase C runtime authority gating', () => {
  it.each(['oriaCore', 'legacy-dev'] as const)(
    'boots under %s authority',
    async (runtimeAuthority) => {
      registerIpcHandlers({ runtimeAuthority });
      bootstrapElectronApp({ runtimeAuthority });
      await vi.waitFor(() => expect(harness.rehydrateConnectors).toHaveBeenCalledOnce());
      expect(reconcileWorktrees).toHaveBeenCalledOnce();

      const handled = harness.handle.mock.calls.map(([channel]) => channel);
      const listened = harness.on.mock.calls.map(([channel]) => channel);
      expect(handled).toEqual(
        expect.arrayContaining(['oria-engine:get-authority', ...sharedChannels])
      );
      for (const suite of legacyChannels) {
        expect(
          [...handled, ...listened].some((channel) => suite.test(channel)),
          suite.source
        ).toBe(runtimeAuthority === 'legacy-dev');
      }
      if (runtimeAuthority === 'oriaCore') {
        expect(handled).toEqual(
          expect.arrayContaining([
            'oria-engine:get-status',
            'oria-engine:list-hub-cron-jobs',
            'oria-engine:list-hub-skills',
            'oria-engine:get-hub-mcp-catalog',
            'oria-core-initialization:status',
          ])
        );
        expect(harness.startScheduler).not.toHaveBeenCalled();
        expect(harness.startTriggers).not.toHaveBeenCalled();
      } else {
        expect(handled).not.toContain('oria-engine:get-status');
        expect(handled.filter((name) => name.startsWith('oria-core-initialization:'))).toEqual([]);
        expect(harness.startScheduler).toHaveBeenCalledOnce();
        expect(harness.startTriggers).toHaveBeenCalledOnce();
      }
    }
  );
});
