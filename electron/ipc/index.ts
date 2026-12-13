import { registerComputerUseIpc } from '../modules/computer-use/ipc';
import {
  registerAgentBridgeIpc,
  registerSubAgentFailClosedIpc,
  registerSubAgentIpc,
} from '../modules/agent-bridge';

import { registerAutoUpdaterIpc } from '../modules/auto-updater';
import { registerAutomationsIpc } from '../modules/automations';
import { registerChangeTrackerIpc } from '../modules/change-tracker';
import { registerCodeReviewIpc } from '../modules/code-review';
import { registerCodeParserIpc } from '../modules/code-parser';
import { registerCliAgentBotIpc } from '../modules/cli-agent-bot';
import { registerBotTaskLedgerIpc } from '../modules/bot-task-ledger/ipc';
import { registerCommandExecutorIpc } from '../modules/command-executor';
import { registerContextEngineIpc, registerContextHygieneIpc } from '../modules/context-engine';
import { registerDaemonSyncIpc } from '../modules/daemon-sync';
import { registerConnectorIpc } from '../modules/connectors/ipc';
import { registerDeviceKeyIpc } from '../modules/device-key';
import { registerSecretVaultIpc } from '../modules/secret-vault/ipc';
import { registerInboxIpc } from '../modules/inbox/ipc';
import { registerWslPathIpc } from '../modules/wsl-path';
import { registerLatexIpc } from '../modules/latex';
import { registerVoiceInputIpc } from '../modules/voice-input/ipc';
import { registerSettingsMaintenanceIpc } from '../modules/settings-maintenance';
import { registerGitPanelIpc } from '../modules/git-panel';
import { registerLoggerIpc } from '../modules/logger';
import { registerMcpHostIpc } from '../modules/mcp';
import { registerModelSettingsIpc } from '../modules/model-settings';
import { registerPlatformDetectIpc } from '../modules/platform-detect';
import { registerPluginRegistryIpc } from '../modules/plugins';
import { registerProposalLedgerIpc } from '../modules/proposal-ledger/ipc';
import { registerProviderRegistryIpc } from '../modules/provider-registry';
import { registerSandboxIpc } from '../modules/sandbox';
import { registerSshIpc } from '../modules/ssh';
import { registerSessionStoreIpc } from '../modules/session-store';
import { registerTerminalIpc } from '../modules/terminal';
import { registerToolRegistryIpc } from '../modules/tool-registry';
import { registerUsageTrackerIpc } from '../modules/usage-tracker';
import { registerWorktreeIpc } from '../modules/worktree/ipc';
import { registerAppIpcHandlers, requireMemoryVaultAccess } from './app.ipc';
import { registerKnowledgeIpcHandlers } from './knowledge.ipc';
import { registerBrowserIpcHandlers } from './browser.ipc';
import { registerBrowserViewIpc } from '../modules/browser-view/ipc';
import { registerDatabaseIpcHandlers } from './database.ipc';
import { registerFilesystemIpcHandlers } from './filesystem.ipc';
import { registerFindInPageIpc } from '../modules/find-in-page/ipc';
import { registerPreviewWatchIpc } from '../modules/preview-watch/ipc';
import { registerBinaryReadIpc } from '../modules/binary-read/ipc';
import { registerClipboardBridgeIpc } from '../modules/clipboard-bridge/ipc';
import { registerPreviewChromeIpc } from '../modules/preview-chrome/ipc';
import { registerZoomIpc } from '../modules/zoom/ipc';
import { registerWindowChromeIpc } from '../modules/window-chrome/ipc';
import { registerDefaultProjectDirIpc } from '../modules/default-project-dir/ipc';
import { registerLinkTitleIpc } from '../modules/link-title/ipc';
import { registerNotificationHandlers } from './notifications.ipc';
import { registerSkillHandlers } from './handlers/skillHandlers';
import {
  registerFeatureFlagHandlers,
  applyPersistedFeatureFlags,
} from './handlers/featureFlagHandlers';
import { registerPresetAgentHandlers } from './handlers/presetAgentHandlers';
import { registerCostEstimateHandlers } from './handlers/costEstimateHandlers';
import { registerModelRouterHandlers } from './handlers/modelRouterHandlers';
import { registerAppServerIpc } from '../modules/app-server/ipc';
import { registerAppProtocolIpc } from '../modules/app-protocol/ipc';
import { registerThreadStateIpc } from '../modules/thread-state/ipc';
import { registerSandboxModeIpc } from './sandbox.ipc';
import { registerSelfCheckIpc } from './self-check.ipc';
import { startDevAgentServer } from '../services/dev-agent-server';
import { registerOriaCoreRuntimeAuthorityIpc } from '../modules/oria-engine/ipc';
import { registerRsiIpc } from '../modules/rsi/ipc';
import { registerRpeWorkflowIpc } from '../modules/rpe-workflow/ipc';
import type { RuntimeAuthority } from '../shared/runtime-authority';

export { registerOriaCoreRuntimeIpc } from '../modules/oria-engine/ipc';

export function registerIpcHandlers(input: { runtimeAuthority?: RuntimeAuthority } = {}) {
  const runtimeAuthority = input.runtimeAuthority ?? 'oriaCore';
  // P5 PR-4: the persisted capability-flag choice (settings store) is applied
  // before IPC registration so no consumer can observe the pre-apply default.
  applyPersistedFeatureFlags();
  registerOriaCoreRuntimeAuthorityIpc(runtimeAuthority);
  const registrations: Array<[string, () => void]> = [
    ['ComputerUse', registerComputerUseIpc],
    ['App', registerAppIpcHandlers],
    ['Knowledge', () => registerKnowledgeIpcHandlers(requireMemoryVaultAccess)],
    ['Browser', registerBrowserIpcHandlers],
    ['BrowserView', registerBrowserViewIpc],
    ['AgentBridge', registerAgentBridgeIpc],
    ['SubAgent', registerSubAgentIpc],
    ['ModelSettings', registerModelSettingsIpc],
    ['SessionStore', registerSessionStoreIpc],
    ['ToolRegistry', registerToolRegistryIpc],
    ['Terminal', () => registerTerminalIpc({ runtimeAuthority })],
    ['PluginRegistry', registerPluginRegistryIpc],
    ['ProposalLedger', registerProposalLedgerIpc],
    ['ChangeTracker', registerChangeTrackerIpc],
    ['CodeReview', registerCodeReviewIpc],
    ['CodeParser', registerCodeParserIpc],
    ['CliAgentBot', registerCliAgentBotIpc],
    ['BotTaskLedger', registerBotTaskLedgerIpc],
    ['ContextEngine', registerContextEngineIpc],
    ['DaemonSync', registerDaemonSyncIpc],
    ['Connector', registerConnectorIpc],
    ['McpHost', registerMcpHostIpc],
    ['Automations', registerAutomationsIpc],
    ['Database', registerDatabaseIpcHandlers],
    ['ThreadState', registerThreadStateIpc],
    ['Filesystem', registerFilesystemIpcHandlers],
    ['FindInPage', registerFindInPageIpc],
    ['PreviewWatch', registerPreviewWatchIpc],
    ['BinaryRead', registerBinaryReadIpc],
    ['ClipboardBridge', registerClipboardBridgeIpc],
    ['PreviewChrome', registerPreviewChromeIpc],
    ['Zoom', registerZoomIpc],
    ['WindowChrome', registerWindowChromeIpc],
    ['DefaultProjectDir', registerDefaultProjectDirIpc],
    ['LinkTitle', registerLinkTitleIpc],
    ['Notifications', registerNotificationHandlers],
    ['UsageTracker', registerUsageTrackerIpc],
    ['GitPanel', registerGitPanelIpc],
    ['Worktree', registerWorktreeIpc],
    ['Sandbox', registerSandboxIpc],
    ['CommandExecutor', registerCommandExecutorIpc],
    ['Ssh', registerSshIpc],
    ['AutoUpdater', registerAutoUpdaterIpc],
    ['ProviderRegistry', registerProviderRegistryIpc],
    ['Logger', registerLoggerIpc],
    ['Skill', registerSkillHandlers],
    ['FeatureFlag', registerFeatureFlagHandlers],
    ['PresetAgent', registerPresetAgentHandlers],
    ['CostEstimate', registerCostEstimateHandlers],
    ['ModelRouter', registerModelRouterHandlers],
    ['AppServer', registerAppServerIpc],
    ['AppProtocol', registerAppProtocolIpc],
    ['PlatformDetect', registerPlatformDetectIpc],
    ['DeviceKey', registerDeviceKeyIpc],
    ['SecretVault', registerSecretVaultIpc],
    ['SettingsMaintenance', registerSettingsMaintenanceIpc],
    ['Inbox', registerInboxIpc],
    ['WslPath', registerWslPathIpc],
    ['Latex', registerLatexIpc],
    ['VoiceInput', registerVoiceInputIpc],
    ['SandboxMode', registerSandboxModeIpc],
    ['SelfCheck', registerSelfCheckIpc],
    ['RpeWorkflow', registerRpeWorkflowIpc],
    ['RSI', registerRsiIpc],
  ];

  const legacyRegistrations = new Set([
    'AgentBridge',
    'SubAgent',
    'Automations',
    'ContextEngine',
    'McpHost',
    'PresetAgent',
    'CostEstimate',
    'ModelRouter',
    'AppServer',
    'AppProtocol',
  ]);
  for (const [name, register] of registrations) {
    if (runtimeAuthority === 'oriaCore' && legacyRegistrations.has(name)) {
      // SubAgent polling still needs an explicit fail-closed response.
      if (name === 'SubAgent') registerSubAgentFailClosedIpc();
      // Context hygiene (cooling pool / summary / apply) is shared across authorities.
      if (name === 'ContextEngine') registerContextHygieneIpc();
      continue;
    }
    try {
      register();
    } catch (error) {
      console.error(`[IPC] Failed to register ${name} handlers:`, error);
    }
  }

  if (runtimeAuthority === 'legacy-dev') {
    (startDevAgentServer() as Promise<void>).catch((err: unknown) => {
      console.error('[DevAgentServer] Failed to start:', err);
    });
  }
}
