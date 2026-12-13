import { createOriaCoreInitializationApi } from './oria-initialization';
import { createRpeWorkflowApi } from './rpe-workflow';
import type { IpcRenderer } from 'electron';
import { createComputerUseApi } from './computer-use';
import { createMainCompanionApi } from './main-companion';
import { createAgentApi } from './agent';
import { createAppProtocolApi } from './app-protocol';
import { createAppServerApi } from './app-server';
import { createAutoUpdaterApi } from './auto-updater';
import { createAutomationsApi } from './automations';
import { createBrowserApi } from './browser';
import { createBrowserViewApi } from './browser-view';
import { createChangeTrackerApi } from './change-tracker';
import { createClipboardApi } from './clipboard';
import { createCliAgentBotApi } from './cli-agent-bot';
import { createBotGoalsApi, createBotTaskLedgerApi } from './bot-task-ledger';
import { createCodeParserApi } from './code-parser';
import { createCoreApi } from './core';
import { createContextEngineApi } from './context-engine';
import { createConnectorsApi } from './connectors';
import { createDatabaseApi } from './database';
import { createDaemonSyncApi } from './daemon-sync';
import { createReviewApi } from './review';
import { createFilesystemApi } from './filesystem';
import { createFindInPageApi } from './find-in-page';
import { createPreviewWatchApi } from './preview-watch';
import { createPreviewChromeApi } from './preview-chrome';
import { createWindowChromeApi } from './window-chrome';
import { createMenuEventsApi } from './menu-events';
import { createLinkTitleApi } from './link-title';
import { createGitPanelApi } from './git-panel';
import { createLoggerApi } from './logger';
import { createMcpApi } from './mcp';
import { createRsiReviewApi } from './rsi';
import { createMemoryVaultApi } from './memory-vault';
import { createKnowledgeSourcesApi } from './knowledge-sources';
import { createWorkspaceMigrationApi } from './workspace-migration';
import { createModelSettingsApi } from './model-settings';
import { createNotificationsApi } from './notifications';
import { createPluginsApi } from './plugins';
import { createProposalLedgerApi } from './proposal-ledger';
import { createProviderRegistryApi } from './provider-registry';
import { createSandboxApi } from './sandbox';
import { createSkillApi } from './skill';
import { createFeatureFlagsApi } from './feature-flags';
import { createStoreApi } from './store';
import { createTerminalApi } from './terminal';
import { createToolApi } from './tool';
import { createCommandExecutorApi } from './command-executor';
import { createSshApi } from './ssh';
import { createUsageTrackerApi } from './usage-tracker';
import { createPlatformDetectApi } from './platform-detect';
import { createDeviceKeyApi } from './device-key';
import { createSecretVaultApi } from './secret-vault';
import { createInboxApi } from './inbox';
import { createHarnessProgressApi } from './harness-progress';
import { createWslPathApi } from './wsl-path';
import { createLatexApi } from './latex';
import { createVoiceInputApi } from './voice-input';
import { createSettingsMaintenanceApi } from './settings-maintenance';
import { createSelfCheckApi } from './self-check';
import { createWorktreeApi } from './worktree';
import { createThreadStateApi } from './thread-state';
import { createOriaCoreRuntimeApi } from './oria-engine';
import { createZoomApi } from './zoom';

import { createSandboxModeApi } from './core';

import { gateNamespaceStrict } from '../shared/capability-gate';

export { createQuickApi } from './quick';

export function createElectronApi(ipcRenderer: IpcRenderer) {
  const oriaCoreRuntime = createOriaCoreRuntimeApi(ipcRenderer);
  return {
    ...createCoreApi(ipcRenderer),
    ...createRsiReviewApi(ipcRenderer),
    ...createClipboardApi(ipcRenderer),
    ...createFindInPageApi(ipcRenderer),
    ...createPreviewWatchApi(ipcRenderer),
    ...createPreviewChromeApi(ipcRenderer),
    ...createWindowChromeApi(ipcRenderer),
    ...createMenuEventsApi(ipcRenderer),
    ...createLinkTitleApi(ipcRenderer),
    computerUse: createComputerUseApi(ipcRenderer),
    companion: createMainCompanionApi(ipcRenderer),
    cliAgentBot: createCliAgentBotApi(ipcRenderer),
    botTaskLedger: createBotTaskLedgerApi(ipcRenderer),
    botGoals: createBotGoalsApi(ipcRenderer),
    agent: createAgentApi(ipcRenderer),
    appProtocol: createAppProtocolApi(ipcRenderer),
    appServer: createAppServerApi(ipcRenderer),
    autoUpdater: createAutoUpdaterApi(ipcRenderer),
    modelSettings: createModelSettingsApi(ipcRenderer),
    store: createStoreApi(ipcRenderer),
    tool: createToolApi(ipcRenderer),
    terminal: createTerminalApi(ipcRenderer),
    plugins: createPluginsApi(ipcRenderer),
    proposalLedger: createProposalLedgerApi(ipcRenderer),
    automations: createAutomationsApi(ipcRenderer),
    changeTracker: createChangeTrackerApi(ipcRenderer),
    codeParser: createCodeParserApi(ipcRenderer),
    contextEngine: createContextEngineApi(ipcRenderer),
    connectors: createConnectorsApi(ipcRenderer),
    browser: gateNamespaceStrict(createBrowserApi(ipcRenderer), { flag: 'enableBrowser' }),
    browserView: createBrowserViewApi(ipcRenderer),
    database: createDatabaseApi(ipcRenderer),
    daemonSync: createDaemonSyncApi(ipcRenderer),
    filesystem: createFilesystemApi(ipcRenderer),
    gitPanel: createGitPanelApi(ipcRenderer),
    logger: createLoggerApi(ipcRenderer),
    mcp: createMcpApi(ipcRenderer),
    memoryVault: createMemoryVaultApi(ipcRenderer),
    knowledgeSources: createKnowledgeSourcesApi(ipcRenderer),
    workspaceMigration: createWorkspaceMigrationApi(ipcRenderer),
    notifications: createNotificationsApi(ipcRenderer),
    providerRegistry: createProviderRegistryApi(ipcRenderer),
    review: createReviewApi(ipcRenderer),
    sandbox: createSandboxApi(ipcRenderer),
    skill: createSkillApi(ipcRenderer),
    ssh: createSshApi(ipcRenderer),
    commandExecutor: createCommandExecutorApi(ipcRenderer),
    featureFlags: createFeatureFlagsApi(ipcRenderer),
    usageTracker: createUsageTrackerApi(ipcRenderer),
    platformDetect: createPlatformDetectApi(ipcRenderer),
    deviceKey: createDeviceKeyApi(ipcRenderer),
    vault: createSecretVaultApi(ipcRenderer),
    settingsMaintenance: createSettingsMaintenanceApi(ipcRenderer),
    inbox: createInboxApi(ipcRenderer),
    harnessProgress: createHarnessProgressApi(ipcRenderer),
    wslPath: createWslPathApi(ipcRenderer),
    latex: createLatexApi(ipcRenderer),
    voiceInput: createVoiceInputApi(ipcRenderer),
    sandboxMode: createSandboxModeApi(ipcRenderer),
    selfCheck: createSelfCheckApi(ipcRenderer),
    worktree: createWorktreeApi(ipcRenderer),
    threadState: createThreadStateApi(ipcRenderer),
    oriaCoreInitialization: createOriaCoreInitializationApi(ipcRenderer),
    rpeWorkflow: createRpeWorkflowApi(ipcRenderer),
    oriaCore: oriaCoreRuntime,
    oriaCoreRuntime,
    zoom: createZoomApi(ipcRenderer),
  };
}

export type ElectronApi = ReturnType<typeof createElectronApi>;
