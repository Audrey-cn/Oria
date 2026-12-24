import { jsonReviewSchema } from './json-review';
import { recoveryReply } from './ipc-recovery';
import { BrowserWindow, ipcMain, systemPreferences, webContents } from 'electron';
import path from 'node:path';
import { z } from 'zod';

import {
  OriaCoreTurnQueueConflictError,
  type GatedOriaCoreRuntimeService,
  type OriaCoreTurnQueueResult,
} from './service-types';
import { registerRpeRecoveryRuntime } from '../rpe-workflow/mcp-recovery';
import { registerOriaCoreSessionCwdResolver } from './session-cwd-resolver';
import { OriaCoreOwnerReleasedError } from './owner-release';
import { OriaCoreShutdownError } from './shutdown-error';
import { readVerifiedOriaCoreWorkspaceFile } from './preview-target';
import { readWindowBelow } from './window-below';
import type { RuntimeAuthority } from '../../shared/runtime-authority';
import { ORIA_CORE_IPC_PROTOCOL } from '../../shared/oria-core-ipc-protocol';
import { INVOKE_CHANNELS, ON_CHANNELS } from '../../shared/ipc-channels';
import {
  bindSessionWorkspaceRoot,
  releaseWorkspaceRoots,
  resolveSessionWorkspaceRoot,
  unbindSessionWorkspaceRoot,
  validateSessionWorkspacePath,
} from '../workspace-fs/root-registry';
import { changeTrackerService } from '../change-tracker/service';
import {
  AgentCompatOwnershipError,
  registerAgentCompatBridgeIpc,
  type AgentCompatServicePort,
  type WorkspaceModeCompatHandler,
} from './agentCompatBridge';
import { terminalService } from '../terminal/service';
import { windowRegistryService } from '../window-registry';
import { registerOriaCoreProjectNativeActions } from './project-native-actions';
import { createDefaultOriaCoreWorktreeTaskCoordinator } from '../worktree/oria-core-default';
import { registerOriaCoreWorktreeIpc } from '../worktree/oria-core-ipc';

import {
  sessionIdSchema,
  historyTimelineInput,
  anchoredHistoryInput,
  createSessionSchema,
  promptSubmitSchema,
  promptReceiptSchema,
  resolveUnknownPromptSchema,
  sessionTextSchema,
  goalSessionSchema,
  goalSetSchema,
  permissionModeSetSchema,
  turnQueueSessionSchema,
  turnQueueRevisionInputSchema,
  turnQueueEnqueueSchema,
  turnQueueItemSchema,
  turnQueueEditSchema,
  turnQueueMoveSchema,
  previewTargetSchema,
  workspaceFileSchema,
  listSessionsSchema,
  projectRefSchema,
  reassignSessionWorkspaceSchema,
  listProjectsSchema,
  crashForensicsSchema,
  upsertProjectPathSchema,
  renameProjectSchema,
  prepareProfileHandoffSchema,
  previewTokenSchema,
  profileHandoffWorkflowRenameSchema,
  profileHandoffWorkflowArchiveSchema,
  profileHandoffTombstoneSchema,
  responseSchema,
  approvalResponseSchema,
  desktopReadResponseSchema,
  invalidInput,
  requireMainWindow,
  historyWindowInputSchema,
  type OriaCoreIpcEvent,
  type OriaCoreOwnerRead,
} from './ipc-schemas';
import { registerOriaCoreModelHandlers } from './ipc-model-handlers';
import { registerOriaCoreProfileHandlers } from './ipc-profile-handlers';
import { registerOriaCoreGroupHandlers } from './ipc-group-handlers';
import { registerOriaCoreArchiveHandlers } from './ipc-archive-handlers';
import { registerOriaCoreHubHandlers } from './ipc-hub-handlers';
import { registerOriaCoreSettingsHandlers } from './ipc-settings-handlers';

export * from './ipc-schemas';

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;
type OnChannelName = keyof typeof ON_CHANNELS;

export const ORIA_CORE_RUNTIME_CHANNELS = {
  getIpcProtocol: 'oria-engine:get-ipc-protocol',
  getStatus: 'oria-engine:get-status',
  rewriteComposerPrompt: 'composer:rewrite-prompt',
  cancelComposerRewrite: 'composer:cancel-rewrite',
  revalidateConnection: 'oria-engine:revalidate-connection',
  getCrashForensics: 'oria-engine:get-crash-forensics',
  getAuthority: 'oria-engine:get-authority',
  listModelOptions: 'oria-engine:list-model-options',
  listAdvancedModelSettings: 'oria-engine:list-advanced-model-settings',
  setAuxiliaryModel: 'oria-engine:set-auxiliary-model',
  getFallbackModels: 'oria-engine:get-fallback-models',
  setFallbackModels: 'oria-engine:set-fallback-models',
  setModel: 'oria-engine:set-model',
  setSessionModelCapability: 'oria-engine:set-session-model-capability',
  saveModelProviderKey: 'oria-engine:save-model-provider-key',
  disconnectModelProvider: 'oria-engine:disconnect-model-provider',
  startModelProviderAuth: 'oria-engine:start-model-provider-auth',
  getModelProviderAuthStatus: 'oria-engine:get-model-provider-auth-status',
  completeModelProviderAuth: 'oria-engine:complete-model-provider-auth',
  cancelModelProviderAuth: 'oria-engine:cancel-model-provider-auth',
  testModelProvider: 'oria-engine:test-model-provider',
  testCustomModelProvider: 'oria-engine:test-custom-model-provider',
  upsertCustomModelProvider: 'oria-engine:upsert-custom-model-provider',
  preflightDeleteCustomModelProvider: 'oria-engine:preflight-delete-custom-model-provider',
  deleteCustomModelProvider: 'oria-engine:delete-custom-model-provider',
  preflightCopyProfileModels: 'oria-engine:preflight-copy-profile-models',
  copyProfileModels: 'oria-engine:copy-profile-models',
  repairSessionModelIdentity: 'oria-engine:repair-session-model-identity',
  getGroupCapabilities: 'oria-engine:groups-capabilities',
  listGroups: 'oria-engine:groups-list',
  createGroup: 'oria-engine:groups-create',
  getGroupState: 'oria-engine:groups-state',
  getGroupLog: 'oria-engine:groups-log',
  renameGroup: 'oria-engine:groups-rename',
  updateGroupContext: 'oria-engine:groups-context',
  disbandGroup: 'oria-engine:groups-disband',
  sendGroupMessage: 'oria-engine:groups-send',
  stopGroup: 'oria-engine:groups-stop',
  retryGroupTask: 'oria-engine:groups-retry',
  discardGroupTask: 'oria-engine:groups-discard',
  approveGroupTask: 'oria-engine:groups-approve',
  uploadGroupAttachment: 'oria-engine:groups-attachment-upload',
  downloadGroupAttachment: 'oria-engine:groups-attachment-download',
  updateGroupMembers: 'oria-core:groups:update-members',
  listSessions: 'oria-engine:list-sessions',
  listProfiles: 'oria-engine:list-profiles',
  getProfileContext: 'oria-engine:get-profile-context',
  setActiveProfile: 'oria-engine:set-active-profile',
  getProfileCatalog: 'oria-engine:get-profile-catalog',
  messagingOnboarding: 'oria-engine:messaging-onboarding',
  listMessagingPlatforms: 'oria-engine:list-messaging-platforms',
  updateMessagingPlatform: 'oria-engine:update-messaging-platform',
  restartMessagingPlatform: 'oria-engine:restart-messaging-platform',
  testMessagingPlatform: 'oria-engine:test-messaging-platform',
  listMessagingPairings: 'oria-engine:list-messaging-pairings',
  approveMessagingPairing: 'oria-engine:approve-messaging-pairing',
  revokeMessagingPairing: 'oria-engine:revoke-messaging-pairing',
  createProfile: 'oria-engine:create-profile',
  describeProfile: 'oria-engine:describe-profile',
  configureProfile: 'oria-engine:configure-profile',
  renameProfile: 'oria-engine:rename-profile',
  deleteProfile: 'oria-engine:delete-profile',
  getProfileSoul: 'oria-engine:get-profile-soul',
  setProfileSoul: 'oria-engine:set-profile-soul',
  importProfile: 'oria-engine:import-profile',
  exportProfile: 'oria-engine:export-profile',
  listProjects: 'oria-engine:list-projects',
  upsertProjectPath: 'oria-engine:upsert-project-path',
  renameProject: 'oria-engine:rename-project',
  removeProject: 'oria-engine:remove-project',
  resolveProject: 'oria-engine:resolve-project',
  reassignSessionWorkspace: 'oria-engine:reassign-session-workspace',
  createSession: 'oria-engine:create-session',
  branchSession: 'oria-engine:branch-session',
  activateSession: 'oria-engine:activate-session',
  activateWorkspace: 'oria-engine:activate-workspace',
  resolvePreviewTarget: 'oria-engine:resolve-preview-target',
  readWorkspaceChanges: 'oria-engine:read-workspace-changes',
  readWorkspaceFileDiff: 'oria-engine:read-workspace-file-diff',
  getHistory: 'oria-engine:get-history',
  getHistoryWindow: 'oria-engine:get-history-window',
  prefetchHistoryWindow: 'oria-engine:prefetch-history-window',
  getHistoryTimeline: 'oria-engine:get-history-timeline',
  getAnchoredHistory: 'oria-engine:get-anchored-history',
  getPromptReceipt: 'oria-engine:get-prompt-receipt',
  resolveUnknownPrompt: 'oria-engine:resolve-unknown-prompt',
  submitPrompt: 'oria-engine:submit-prompt',
  reviewJsonDraft: 'oria-engine:review-json-draft',
  getScopedJsonRecovery: 'oria-engine:get-scoped-json-recovery',
  continueScopedJsonRecovery: 'oria-engine:continue-scoped-json-recovery',
  discardScopedJsonRecovery: 'oria-engine:discard-scoped-json-recovery',
  getGoalStatus: 'oria-engine:get-goal-status',
  setGoal: 'oria-engine:set-goal',
  draftGoal: 'oria-engine:draft-goal',
  pauseGoal: 'oria-engine:pause-goal',
  resumeGoal: 'oria-engine:resume-goal',
  clearGoal: 'oria-engine:clear-goal',
  getPermissionMode: 'oria-engine:get-permission-mode',
  setPermissionMode: 'oria-engine:set-permission-mode',
  listTurnQueue: 'oria-engine:list-turn-queue',
  enqueueTurn: 'oria-engine:enqueue-turn',
  editQueuedTurn: 'oria-engine:edit-queued-turn',
  moveQueuedTurn: 'oria-engine:move-queued-turn',
  removeQueuedTurn: 'oria-engine:remove-queued-turn',
  sendQueuedTurnNow: 'oria-engine:send-queued-turn-now',
  pauseTurnQueue: 'oria-engine:pause-turn-queue',
  resumeTurnQueue: 'oria-engine:resume-turn-queue',
  interrupt: 'oria-engine:interrupt',
  steer: 'oria-engine:steer',
  respond: 'oria-engine:respond',
  listApprovals: 'oria-engine:list-approvals',
  respondApproval: 'oria-engine:respond-approval',
  respondDesktopRead: 'oria-engine:respond-desktop-read',
  readWindowBelow: 'oria-engine:read-window-below',
  closeSession: 'oria-engine:close-session',
  setSessionArchived: 'oria-engine:set-session-archived',
  updateSessionMetadata: 'oria-engine:update-session-metadata',
  exportSession: 'oria-engine:export-session',
  searchSemanticArchives: 'oria-engine:search-semantic-archives',
  exportArchivedConversations: 'oria-engine:export-archived-conversations',
  deleteSession: 'oria-engine:delete-session',
  createSemanticArchive: 'oria-engine:create-semantic-archive',
  getSemanticArchive: 'oria-engine:get-semantic-archive',
  commitSemanticArchive: 'oria-engine:commit-semantic-archive',
  cancelSemanticArchive: 'oria-engine:cancel-semantic-archive',
  retainSemanticArchiveSource: 'oria-engine:retain-semantic-archive-source',
  purgeSemanticArchiveSource: 'oria-engine:purge-semantic-archive-source',
  purgeDueSemanticArchives: 'oria-engine:purge-due-semantic-archives',
  exportSemanticArchiveSource: 'oria-engine:export-semantic-archive-source',
  continueFromSemanticArchive: 'oria-engine:continue-from-semantic-archive',
  prepareProfileHandoff: 'oria-engine:prepare-profile-handoff',
  cancelProfileHandoff: 'oria-engine:cancel-profile-handoff',
  commitProfileHandoff: 'oria-engine:commit-profile-handoff',
  listProfileHandoffWorkflows: 'oria-engine:list-profile-handoff-workflows',
  reconcileProfileHandoffs: 'oria-engine:reconcile-profile-handoffs',
  renameProfileHandoffWorkflow: 'oria-engine:rename-profile-handoff-workflow',
  archiveProfileHandoffWorkflow: 'oria-engine:archive-profile-handoff-workflow',
  recordProfileHandoffTombstone: 'oria-engine:record-profile-handoff-tombstone',
  listHubSkills: 'oria-engine:list-hub-skills',
  getHubSkillDetail: 'oria-engine:get-hub-skill-detail',
  listHubCronJobs: 'oria-engine:list-hub-cron-jobs',
  getHubCronJob: 'oria-engine:get-hub-cron-job',
  getHubMcpCatalog: 'oria-engine:get-hub-mcp-catalog',
  getHubMemoryStatus: 'oria-engine:get-hub-memory-status',
  getHubMemoryProviderConfig: 'oria-engine:get-hub-memory-provider-config',
  listWebhooks: 'oria-engine:list-webhooks',
  getWebhookDetail: 'oria-engine:get-webhook-detail',
  getKanbanBoard: 'oria-engine:get-kanban-board',
  listKanbanBoards: 'oria-engine:list-kanban-boards',
  getKanbanStats: 'oria-engine:get-kanban-stats',
  getAchievements: 'oria-engine:get-achievements',
  getAchievementScanStatus: 'oria-engine:get-achievement-scan-status',
  getAchievementRecentUnlocks: 'oria-engine:get-achievement-recent-unlocks',
  rescanAchievements: 'oria-engine:rescan-achievements',
  listEnvVars: 'oria-engine:list-env-vars',
  setEnvVar: 'oria-engine:set-env-var',
  deleteEnvVar: 'oria-engine:delete-env-var',
  revealEnvVar: 'oria-engine:reveal-env-var',
  startHubOp: 'oria-engine:start-hub-op',
  getHubOpStatus: 'oria-engine:get-hub-op-status',
  getHubUsageAnalytics: 'oria-engine:get-hub-usage-analytics',
  listSlashCommands: 'oria-engine:list-slash-commands',
  listWorkspaceFiles: 'oria-engine:list-workspace-files',
  toggleHubSkill: 'oria-engine:toggle-hub-skill',
  deleteLocalSkill: 'oria-engine:delete-local-skill',
  localizeSkillDescriptions: 'oria-engine:localize-skill-descriptions',
  listHubSkillSources: 'oria-engine:list-hub-skill-sources',
  searchSkillsHub: 'oria-engine:search-hub-skills',
  previewSkillHub: 'oria-engine:preview-hub-skill',
  scanSkillHub: 'oria-engine:scan-hub-skill',
  installSkillFromHub: 'oria-engine:install-hub-skill',
  uninstallSkillFromHub: 'oria-engine:uninstall-hub-skill',
  updateSkillsFromHub: 'oria-engine:update-hub-skills',
  getCronDeliveryTargets: 'oria-engine:get-hub-cron-delivery-targets',
  createHubCronJob: 'oria-engine:create-hub-cron-job',
  updateHubCronJob: 'oria-engine:update-hub-cron-job',
  pauseHubCronJob: 'oria-engine:pause-hub-cron-job',
  resumeHubCronJob: 'oria-engine:resume-hub-cron-job',
  triggerHubCronJob: 'oria-engine:trigger-hub-cron-job',
  runOncePausedHubCronJob: 'oria-engine:run-once-paused-hub-cron-job',
  redeliverHubCronJob: 'oria-engine:redeliver-hub-cron-job',
  deleteHubCronJob: 'oria-engine:delete-hub-cron-job',
  getAutomationBlueprints: 'oria-engine:get-hub-automation-blueprints',
  instantiateAutomationBlueprint: 'oria-engine:instantiate-hub-automation-blueprint',
  addHubMcpServer: 'oria-engine:add-hub-mcp-server',
  removeHubMcpServer: 'oria-engine:remove-hub-mcp-server',
  testMcpServer: 'oria-engine:test-hub-mcp-server',
  setMcpServerEnabled: 'oria-engine:set-hub-mcp-server-enabled',
  installHubMcpEntry: 'oria-engine:install-hub-mcp-catalog-entry',
  authMcpServer: 'oria-engine:auth-hub-mcp-server',
  getMcpOAuthFlow: 'oria-engine:get-hub-mcp-oauth-flow',
  resetHubMemory: 'oria-engine:reset-hub-memory',
  startMemoryProviderOAuth: 'oria-engine:start-hub-memory-provider-oauth',
  getMemoryProviderOAuthStatus: 'oria-engine:get-hub-memory-provider-oauth-status',
  enableHubWebhooks: 'oria-engine:enable-hub-webhooks',
  createHubWebhook: 'oria-engine:create-hub-webhook',
  deleteHubWebhook: 'oria-engine:delete-hub-webhook',
  setHubWebhookEnabled: 'oria-engine:set-hub-webhook-enabled',
  getCuratorStatus: 'oria-engine:get-hub-curator-status',
  setCuratorPaused: 'oria-engine:set-hub-curator-paused',
  runCurator: 'oria-engine:run-hub-curator',
  getHubActionStatus: 'oria-engine:get-hub-action-status',
  restartOriaCoreGateway: 'oria-engine:restart-gateway',
  getTerminalBackends: 'oria-engine:get-terminal-backends',
  selectTerminalBackend: 'oria-engine:select-terminal-backend',
  listToolsets: 'oria-engine:list-toolsets',
  setToolsetEnabled: 'oria-engine:set-toolset-enabled',
  getToolsetConfig: 'oria-engine:get-toolset-config',
  selectToolsetProvider: 'oria-engine:select-toolset-provider',
  getToolsetModels: 'oria-engine:get-toolset-models',
  selectToolsetModel: 'oria-engine:select-toolset-model',
  getWorkspaceConfig: 'oria-engine:get-workspace-config',
  saveWorkspaceConfig: 'oria-engine:save-workspace-config',
  getChatConfig: 'oria-engine:get-chat-config',
  saveChatConfig: 'oria-engine:save-chat-config',
  getSafetyConfig: 'oria-engine:get-safety-config',
  saveSafetyConfig: 'oria-engine:save-safety-config',
  getMemoryConfig: 'oria-engine:get-memory-config',
  saveMemoryConfig: 'oria-engine:save-memory-config',
  getAdvancedConfig: 'oria-engine:get-advanced-config',
  saveAdvancedConfig: 'oria-engine:save-advanced-config',
  getStarmapGraph: 'oria-engine:get-starmap-graph',
  event: 'oria-engine:event',
  status: 'oria-engine:status',
  profilesChanged: 'oria-engine:profiles-changed',
} as const;

// Registry binding (single source of truth, electron/shared/ipc-channels.ts):
// every channel above must exist in INVOKE_CHANNELS (invoke) or ON_CHANNELS
// (event/status) — a rename or removal there breaks compilation here.
void (ORIA_CORE_RUNTIME_CHANNELS satisfies Record<
  keyof typeof ORIA_CORE_RUNTIME_CHANNELS,
  InvokeChannelName | OnChannelName
>);

export function registerOriaCoreRuntimeAuthorityIpc(authority: RuntimeAuthority): () => void {
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getAuthority, () => authority);
  return () => ipcMain.removeHandler(ORIA_CORE_RUNTIME_CHANNELS.getAuthority);
}

async function turnQueueInvocation<T>(
  operation: () => Promise<T>
): Promise<OriaCoreTurnQueueResult<T>> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    if (error instanceof OriaCoreTurnQueueConflictError) {
      return {
        ok: false,
        error: {
          kind: error.kind,
          message: error.message,
          queue: error.queue,
        },
      };
    }
    throw error;
  }
}

export function registerOriaCoreRuntimeIpc(
  service: GatedOriaCoreRuntimeService,
  workspace?: WorkspaceModeCompatHandler
): () => void {
  // git-panel 等 workspace 边界面板的 cwd 回退解析（契约
  // docs/codex-alignment/2026-08-25-summary-popup-subagents-projectless.md §3）：
  // projectless 会话无 workspace 绑定，但 hermes 运行时持其会话 cwd。
  // 初始化门把 getOwnedSessionCwd 变成异步（R9N-D01）——解析器必须 await 后
  // 再把 cwd 交给 fs/path API。
  const unregisterRpeRecovery = registerRpeRecoveryRuntime(service);
  registerOriaCoreSessionCwdResolver(async (ownerId, sessionId) => {
    try {
      return await service.getOwnedSessionCwd(ownerId, sessionId);
    } catch {
      return null;
    }
  });
  const unregisterProjectNativeActions = registerOriaCoreProjectNativeActions({
    service,
    terminal: terminalService,
  });
  const unregisterOriaCoreWorktrees = registerOriaCoreWorktreeIpc(
    createDefaultOriaCoreWorktreeTaskCoordinator(service)
  );
  const registeredOwners = new Map<
    number,
    {
      sender: OriaCoreIpcEvent['sender'];
      send(channel: OnChannelName, payload: unknown): void;
      flush(): void;
      dispose(): void;
    }
  >();
  const workspaceActivationQueues = new Map<number, Promise<void>>();
  const invokeChannels = Object.values(ORIA_CORE_RUNTIME_CHANNELS).filter(
    (channel) =>
      channel !== ORIA_CORE_RUNTIME_CHANNELS.event &&
      channel !== ORIA_CORE_RUNTIME_CHANNELS.status &&
      channel !== ORIA_CORE_RUNTIME_CHANNELS.profilesChanged
  );

  const rememberSender = (event: OriaCoreIpcEvent): number => {
    const sender = event.sender;
    if (sender.isDestroyed()) throw new Error('Oria Core renderer is destroyed.');
    const ownerId = sender.id;
    if (!registeredOwners.has(ownerId)) {
      // A frame can disappear between the liveness check and send, including
      // inside a delta timer or the final flush on close. Keep delivery errors
      // local to this registration and leave it usable after a reload.
      let warned = false;
      const deliver = (operation: () => void) => {
        try {
          operation();
        } catch {
          if (!warned) console.warn('[OriaEngineIPC] Renderer stream delivery failed');
          warned = true;
        }
      };
      const send = (channel: OnChannelName, payload: unknown) => {
        if (registeredOwners.get(ownerId)?.send !== send) return;
        deliver(() => {
          if (sender.isDestroyed() || webContents.fromId(ownerId) !== sender) return;
          sender.send(channel, payload);
        });
      };
      const stream = service.subscribeIpcEvents(ownerId, (payload) =>
        send(ORIA_CORE_RUNTIME_CHANNELS.event, payload)
      );
      const window = BrowserWindow.fromWebContents(sender);
      const flush = () => deliver(() => stream.flush());
      window?.on('close', flush);
      const onDestroyed = () => {
        registeredOwners.delete(ownerId);
        deliver(() => stream.dispose());
        window?.removeListener('close', flush);
        workspaceActivationQueues.delete(ownerId);
        releaseWorkspaceRoots(sender);
        void service.releaseOwner(ownerId).catch((cause) => {
          console.error(
            `[OriaEngineIPC] renderer ${ownerId} teardown failed: ${cause instanceof Error ? cause.message : String(cause)}`
          );
        });
      };
      registeredOwners.set(ownerId, {
        sender,
        send,
        flush,
        dispose() {
          deliver(() => stream.dispose());
          sender.removeListener('destroyed', onDestroyed);
          window?.removeListener('close', flush);
        },
      });
      sender.once('destroyed', onDestroyed);
    }
    return ownerId;
  };

  // WebContents survives reloads (including active turns). Its invoking frame
  // does not. Never send an old document's result to a replacement owner, or
  // surface expected teardown as a failed Electron handler after it has gone.
  const readForOwner: OriaCoreOwnerRead = async (event, read) => {
    // Electron invalidates the event getter on navigation. Capture the frame
    // synchronously and check the captured frame after awaiting the service.
    const frame = event.senderFrame;
    if (event.sender.isDestroyed() || frame === null || frame?.detached) return undefined;
    const ownerId = rememberSender(event);
    const registration = registeredOwners.get(ownerId);
    const mainFrame = event.sender.mainFrame;
    const stale = () =>
      registeredOwners.get(ownerId) !== registration ||
      event.sender.isDestroyed() ||
      frame?.detached ||
      event.sender.mainFrame !== mainFrame;
    try {
      const result = await read(ownerId);
      return stale() ? undefined : result;
    } catch (error) {
      if (
        (error instanceof OriaCoreShutdownError ||
          (error instanceof OriaCoreOwnerReleasedError && error.ownerId === ownerId)) &&
        stale()
      )
        return undefined;
      throw error;
    }
  };

  const requireAuthorizedSession = (
    ownerOrEvent: number | OriaCoreIpcEvent,
    sessionId: string
  ): number => {
    const ownerId = typeof ownerOrEvent === 'number' ? ownerOrEvent : rememberSender(ownerOrEvent);
    if (!windowRegistryService.isSessionAuthorized(ownerId, sessionId)) {
      throw new Error(`Renderer ${ownerId} is not authorized for Oria Core session ${sessionId}`);
    }
    return ownerId;
  };

  // Report the running main's schema even when preload was reloaded from disk.
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getIpcProtocol, () => ORIA_CORE_IPC_PROTOCOL);
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getStatus, (event) => {
    rememberSender(event);
    return service.getStatus();
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.revalidateConnection, (event) => {
    return service.revalidateConnection(rememberSender(event));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getCrashForensics, (event, input) => {
    const parsed = invalidInput('crash forensics input', input, crashForensicsSchema) as z.infer<
      typeof crashForensicsSchema
    >;
    rememberSender(event);
    return service.getCrashForensics(parsed);
  });
  registerOriaCoreModelHandlers({
    service,
    rememberSender,
    readForOwner,
    requireAuthorizedSession,
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.listSessions, (event, input = {}) => {
    const parsed = invalidInput('session list options', input, listSessionsSchema) as z.infer<
      typeof listSessionsSchema
    >;
    return readForOwner(event, (ownerId) => service.listSessions(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.listProjects, (event, input = {}) => {
    const parsed = invalidInput('project list options', input, listProjectsSchema) as z.infer<
      typeof listProjectsSchema
    >;
    return readForOwner(event, (ownerId) => service.listProjects(ownerId, parsed.profile));
  });
  registerOriaCoreProfileHandlers({ service, rememberSender, readForOwner });
  registerOriaCoreGroupHandlers({ service, rememberSender, readForOwner });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.upsertProjectPath, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('project path input', input, upsertProjectPathSchema) as z.infer<
      typeof upsertProjectPathSchema
    >;
    return service.upsertProjectPath(rememberSender(event), parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.renameProject, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('project rename input', input, renameProjectSchema) as z.infer<
      typeof renameProjectSchema
    >;
    return service.renameProject(rememberSender(event), parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.removeProject, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('project remove input', input, projectRefSchema) as z.infer<
      typeof projectRefSchema
    >;
    return service.removeProject(rememberSender(event), parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.resolveProject, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('project resolve input', input, projectRefSchema) as z.infer<
      typeof projectRefSchema
    >;
    return service.resolveProject(rememberSender(event), parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.reassignSessionWorkspace, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'session project move input',
      input,
      reassignSessionWorkspaceSchema
    ) as z.infer<typeof reassignSessionWorkspaceSchema>;
    return service.reassignSessionWorkspace(rememberSender(event), parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.createSession, (event, input) =>
    service.createSession(
      rememberSender(event),
      invalidInput('session input', input, createSessionSchema) as z.infer<
        typeof createSessionSchema
      >
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.branchSession, (event, input) => {
    const ownerId = rememberSender(event);
    if (typeof input === 'string') {
      return service.branchSession(
        ownerId,
        invalidInput('session id', input, sessionIdSchema) as string
      );
    }
    const { sessionId, rowId } = invalidInput(
      'branch anchor',
      input,
      anchoredHistoryInput
    ) as z.infer<typeof anchoredHistoryInput>;
    return service.branchSession(ownerId, sessionId, rowId);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.activateSession, (event, input, mode) => {
    const sessionId = invalidInput('session id', input, sessionIdSchema) as string;
    const ownerId = requireAuthorizedSession(event, sessionId);
    return recoveryReply(mode, service.activateSession(ownerId, sessionId));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.activateWorkspace, (event, input) => {
    const ownerId = rememberSender(event);
    const sessionId = invalidInput('session id', input, sessionIdSchema) as string;
    const runActivation = async () => {
      if (event.sender.isDestroyed()) throw new Error('Oria Core renderer is destroyed.');
      const cwd = await service.getOwnedProjectSessionCwd(ownerId, sessionId);
      await bindSessionWorkspaceRoot(event.sender, sessionId, cwd);
      try {
        if (event.sender.isDestroyed()) throw new Error('Oria Core renderer is destroyed.');
        const confirmedCwd = await service.getOwnedProjectSessionCwd(ownerId, sessionId);
        if (confirmedCwd !== cwd) {
          throw new Error(`Oria Core session ${sessionId} workspace changed during activation.`);
        }
        return { ok: true as const, cwd };
      } catch (error) {
        unbindSessionWorkspaceRoot(event.sender, sessionId);
        throw error;
      }
    };
    const previous = workspaceActivationQueues.get(ownerId);
    const activation = previous
      ? previous.catch(() => undefined).then(runActivation)
      : runActivation();
    const tail = activation.then(
      () => undefined,
      () => undefined
    );
    workspaceActivationQueues.set(ownerId, tail);
    void tail.finally(() => {
      if (workspaceActivationQueues.get(ownerId) === tail) {
        workspaceActivationQueues.delete(ownerId);
      }
    });
    return activation;
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.resolvePreviewTarget, async (event, input) => {
    try {
      return await service.resolvePreviewTarget(
        rememberSender(event),
        invalidInput('preview target', input, previewTargetSchema) as z.infer<
          typeof previewTargetSchema
        >
      );
    } catch (error) {
      // Quiet degrade for non-project file previews: return null instead of
      // rejecting so Electron does not spam handler-error logs on poll/reload.
      const message = error instanceof Error ? error.message : String(error);
      if (/is not a project workspace/i.test(message)) return null;
      throw error;
    }
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.readWorkspaceChanges, async (event, input) => {
    const ownerId = rememberSender(event);
    const sessionId = invalidInput('session id', input, sessionIdSchema) as string;
    let cwd: string;
    try {
      cwd = await service.getOwnedSessionCwd(ownerId, sessionId);
    } catch (error) {
      if (
        error instanceof Error &&
        /^Renderer \d+ does not own Hermes session /.test(error.message)
      ) {
        return {
          rootPath: '',
          backend: 'filesystem' as const,
          changedFiles: [],
          summaryText: 'No file changes detected.',
        };
      }
      throw error;
    }
    return changeTrackerService.listChanges(cwd);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.readWorkspaceFileDiff, async (event, input) => {
    const ownerId = rememberSender(event);
    const request = invalidInput('workspace file diff', input, workspaceFileSchema) as z.infer<
      typeof workspaceFileSchema
    >;
    await service.getOwnedSessionCwd(ownerId, request.sessionId);
    const root = resolveSessionWorkspaceRoot(event.sender, request.sessionId);
    const resolved = await validateSessionWorkspacePath(
      event.sender,
      request.sessionId,
      request.filePath
    );
    if (!root || !resolved) {
      return {
        filePath: request.filePath,
        content: 'Diff preview is unavailable for this file.',
        source: 'unavailable' as const,
      };
    }
    try {
      const verified = await readVerifiedOriaCoreWorkspaceFile(root, resolved);
      const verifiedPath = path.relative(root, verified.path);
      return changeTrackerService.getFileDiff(root, verifiedPath, {
        verifiedFallbackContent:
          verified.status === 'available' ? verified.bytes.toString('utf8') : null,
      });
    } catch {
      return {
        filePath: request.filePath,
        content: 'Diff preview is unavailable for this file.',
        source: 'unavailable' as const,
      };
    }
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getHistoryTimeline, (event, input, mode) => {
    const parsed = invalidInput('history timeline cursor', input, historyTimelineInput) as z.infer<
      typeof historyTimelineInput
    >;
    return recoveryReply(
      mode,
      readForOwner(event, (ownerId) => service.getHistoryTimeline(ownerId, parsed))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getAnchoredHistory, (event, input, mode) => {
    const parsed = invalidInput('history anchor', input, anchoredHistoryInput) as z.infer<
      typeof anchoredHistoryInput
    >;
    return recoveryReply(
      mode,
      readForOwner(event, (ownerId) => service.getAnchoredHistory(ownerId, parsed))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getHistoryWindow, (event, input, mode) => {
    const parsed = invalidInput('history window', input, historyWindowInputSchema) as z.infer<
      typeof historyWindowInputSchema
    >;
    return recoveryReply(
      mode,
      readForOwner(event, (ownerId) => service.getHistoryWindow(ownerId, parsed))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.prefetchHistoryWindow, (event, input, mode) => {
    const parsed = invalidInput('history prefetch', input, goalSessionSchema) as z.infer<
      typeof goalSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return recoveryReply(
      mode,
      readForOwner(event, () => service.prefetchHistoryWindow(ownerId, parsed))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getHistory, (event, input, mode) => {
    const sessionId = invalidInput('session id', input, sessionIdSchema) as string;
    return recoveryReply(
      mode,
      readForOwner(event, (ownerId) => service.getHistory(ownerId, sessionId))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.resolveUnknownPrompt, (event, input) => {
    const parsed = invalidInput('unknown prompt', input, resolveUnknownPromptSchema) as z.infer<
      typeof resolveUnknownPromptSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.resolveUnknownPrompt(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getPromptReceipt, (event, input, mode) => {
    const parsed = invalidInput('prompt receipt', input, promptReceiptSchema) as z.infer<
      typeof promptReceiptSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return recoveryReply(
      mode,
      readForOwner(event, () => service.getPromptReceipt(ownerId, parsed))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.submitPrompt, (event, input) =>
    service.submitPrompt(
      rememberSender(event),
      invalidInput('prompt', input, promptSubmitSchema) as z.infer<typeof promptSubmitSchema>
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.reviewJsonDraft, (event, input) => {
    const parsed = jsonReviewSchema.parse(input);
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return readForOwner(event, () => service.reviewJsonDraft(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getScopedJsonRecovery, (event, sessionId) => {
    const id = z.string().min(1).max(512).parse(sessionId);
    const ownerId = requireAuthorizedSession(event, id);
    return readForOwner(event, () => service.getScopedJsonRecovery(ownerId, id));
  });
  const rpeRecoverySchema = z
    .object({
      sessionId: z.string().min(1).max(512),
      recoveryId: z.string().uuid(),
    })
    .strict();
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.continueScopedJsonRecovery, (event, input) => {
    const ref = rpeRecoverySchema.parse(input);
    const ownerId = requireAuthorizedSession(event, ref.sessionId);
    return readForOwner(event, () => service.continueScopedJsonRecovery(ownerId, ref));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.discardScopedJsonRecovery, (event, input) => {
    const ref = rpeRecoverySchema.partial({ recoveryId: true }).parse(input);
    return service.discardScopedJsonRecovery(requireAuthorizedSession(event, ref.sessionId), ref);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getGoalStatus, (event, input) => {
    const parsed = invalidInput('goal status input', input, goalSessionSchema) as z.infer<
      typeof goalSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.getGoalStatus(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.setGoal, (event, input) => {
    const parsed = invalidInput('goal set input', input, goalSetSchema) as z.infer<
      typeof goalSetSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.setGoal(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.draftGoal, (event, input) => {
    const parsed = invalidInput('goal draft input', input, goalSetSchema) as z.infer<
      typeof goalSetSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.draftGoal(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.pauseGoal, (event, input) => {
    const parsed = invalidInput('goal pause input', input, goalSessionSchema) as z.infer<
      typeof goalSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.pauseGoal(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.resumeGoal, (event, input) => {
    const parsed = invalidInput('goal resume input', input, goalSessionSchema) as z.infer<
      typeof goalSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.resumeGoal(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.clearGoal, (event, input) => {
    const parsed = invalidInput('goal clear input', input, goalSessionSchema) as z.infer<
      typeof goalSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.clearGoal(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.getPermissionMode, (event, input) => {
    const parsed = invalidInput('permission mode input', input, goalSessionSchema) as z.infer<
      typeof goalSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.getPermissionMode(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.setPermissionMode, (event, input) => {
    const parsed = invalidInput(
      'permission mode set input',
      input,
      permissionModeSetSchema
    ) as z.infer<typeof permissionModeSetSchema>;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.setPermissionMode(ownerId, parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.listTurnQueue, (event, input, mode) => {
    const parsed = invalidInput('turn queue list input', input, turnQueueSessionSchema) as z.infer<
      typeof turnQueueSessionSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return recoveryReply(
      mode,
      turnQueueInvocation(() => service.listTurnQueue(ownerId, parsed.sessionId))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.enqueueTurn, (event, input) => {
    const parsed = invalidInput(
      'turn queue enqueue input',
      input,
      turnQueueEnqueueSchema
    ) as z.infer<typeof turnQueueEnqueueSchema>;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.enqueueTurn(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.editQueuedTurn, (event, input) => {
    const parsed = invalidInput('turn queue edit input', input, turnQueueEditSchema) as z.infer<
      typeof turnQueueEditSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.editQueuedTurn(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.moveQueuedTurn, (event, input) => {
    const parsed = invalidInput('turn queue move input', input, turnQueueMoveSchema) as z.infer<
      typeof turnQueueMoveSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.moveQueuedTurn(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.removeQueuedTurn, (event, input) => {
    const parsed = invalidInput('turn queue remove input', input, turnQueueItemSchema) as z.infer<
      typeof turnQueueItemSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.removeQueuedTurn(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.sendQueuedTurnNow, (event, input) => {
    const parsed = invalidInput('turn queue send-now input', input, turnQueueItemSchema) as z.infer<
      typeof turnQueueItemSchema
    >;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.sendQueuedTurnNow(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.pauseTurnQueue, (event, input) => {
    const parsed = invalidInput(
      'turn queue pause input',
      input,
      turnQueueRevisionInputSchema
    ) as z.infer<typeof turnQueueRevisionInputSchema>;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.pauseTurnQueue(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.resumeTurnQueue, (event, input) => {
    const parsed = invalidInput(
      'turn queue resume input',
      input,
      turnQueueRevisionInputSchema
    ) as z.infer<typeof turnQueueRevisionInputSchema>;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return turnQueueInvocation(() => service.resumeTurnQueue(ownerId, parsed));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.interrupt, (event, input) =>
    service.interrupt(
      rememberSender(event),
      invalidInput('session id', input, sessionIdSchema) as string
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.steer, (event, input) =>
    service.steer(
      rememberSender(event),
      invalidInput('steer input', input, sessionTextSchema) as z.infer<typeof sessionTextSchema>
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.respond, (event, input) =>
    service.respond(
      rememberSender(event),
      invalidInput('prompt response', input, responseSchema) as z.infer<typeof responseSchema>
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.listApprovals, (event, input, mode) =>
    recoveryReply(
      mode,
      service.listApprovals(
        rememberSender(event),
        invalidInput('session id', input, sessionIdSchema) as string
      )
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.respondApproval, (event, input) =>
    service.respondApproval(
      rememberSender(event),
      invalidInput('approval response', input, approvalResponseSchema) as z.infer<
        typeof approvalResponseSchema
      >
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.respondDesktopRead, (event, input) =>
    service.respondDesktopRead(
      rememberSender(event),
      invalidInput('desktop read response', input, desktopReadResponseSchema) as z.infer<
        typeof desktopReadResponseSchema
      >
    )
  );
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.closeSession, async (event, input) => {
    const ownerId = rememberSender(event);
    const sessionId = invalidInput('session id', input, sessionIdSchema) as string;
    await service.closeSession(ownerId, sessionId);
    unbindSessionWorkspaceRoot(event.sender, sessionId);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.deleteSession, async (event, input) => {
    const ownerId = rememberSender(event);
    const sessionId = invalidInput('session id', input, sessionIdSchema) as string;
    const canonicalSessionId = await service.deleteSession(ownerId, sessionId);
    unbindSessionWorkspaceRoot(event.sender, canonicalSessionId);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.readWindowBelow, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return null;

    const [x, y] = win.getPosition();
    const [width, height] = win.getSize();
    const titlesAvailable =
      process.platform !== 'darwin' ||
      systemPreferences.getMediaAccessStatus('screen') === 'granted';
    return readWindowBelow(process.pid, { x, y, width, height }, titlesAvailable);
  });
  registerOriaCoreArchiveHandlers({ service, rememberSender });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.prepareProfileHandoff, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'profile handoff prepare',
      input,
      prepareProfileHandoffSchema
    ) as z.infer<typeof prepareProfileHandoffSchema>;
    return service.prepareProfileHandoff(rememberSender(event), parsed);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.cancelProfileHandoff, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('profile handoff cancel', input, previewTokenSchema) as z.infer<
      typeof previewTokenSchema
    >;
    return service.cancelProfileHandoff(rememberSender(event), parsed.previewToken);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.commitProfileHandoff, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('profile handoff commit', input, previewTokenSchema) as z.infer<
      typeof previewTokenSchema
    >;
    return service.commitProfileHandoff(rememberSender(event), parsed.previewToken);
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.listProfileHandoffWorkflows, (event, mode) => {
    requireMainWindow(event);
    return recoveryReply(
      mode,
      readForOwner(event, (ownerId) => service.listProfileHandoffWorkflows(ownerId))
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.reconcileProfileHandoffs, (event) => {
    requireMainWindow(event);
    return readForOwner(event, (ownerId) => service.reconcileProfileHandoffs(ownerId));
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.renameProfileHandoffWorkflow, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'profile handoff workflow rename',
      input,
      profileHandoffWorkflowRenameSchema
    ) as z.infer<typeof profileHandoffWorkflowRenameSchema>;
    return service.renameProfileHandoffWorkflow(
      rememberSender(event),
      parsed.workflowId,
      parsed.title
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.archiveProfileHandoffWorkflow, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'profile handoff workflow archive',
      input,
      profileHandoffWorkflowArchiveSchema
    ) as z.infer<typeof profileHandoffWorkflowArchiveSchema>;
    return service.setProfileHandoffWorkflowArchived(
      rememberSender(event),
      parsed.workflowId,
      parsed.archived
    );
  });
  ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.recordProfileHandoffTombstone, (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'profile handoff tombstone',
      input,
      profileHandoffTombstoneSchema
    ) as z.infer<typeof profileHandoffTombstoneSchema>;
    return service.recordProfileHandoffTombstone(rememberSender(event), parsed.sessionId);
  });
  registerOriaCoreHubHandlers({ service, readForOwner, rememberSender, requireAuthorizedSession });
  registerOriaCoreSettingsHandlers({ service, readForOwner, rememberSender });

  // Session events must only travel through their owner's subscription.
  type BroadcastChannel =
    typeof ORIA_CORE_RUNTIME_CHANNELS.status | typeof ORIA_CORE_RUNTIME_CHANNELS.profilesChanged;
  const broadcast = (channel: BroadcastChannel, payload: unknown) => {
    for (const stream of registeredOwners.values()) {
      stream.flush();
      stream.send(channel, payload);
    }
  };
  const unsubscribeStatus = service.onStatus((status) =>
    broadcast(ORIA_CORE_RUNTIME_CHANNELS.status, status)
  );
  const unsubscribeProfilesChanged = service.onProfilesChanged((event) =>
    broadcast(ORIA_CORE_RUNTIME_CHANNELS.profilesChanged, event)
  );

  // Legacy agent:* IPC compatibility bridge for the hermes authority preview.
  // The RuntimeShellRouter loads OriaCoreChatShell (hermes authority) and the
  // shell's own flows use oria-engine:* channels, but chat-shell still
  // imports a handful of legacy hooks (useSideChat / useAgentConfiguration)
  // which reach out to agent:send-message and agent:configure. Without these
  // handlers the UI logs "No handler registered" red errors on the affected
  // sub-surfaces. We attach a best-effort compat layer here next to the real
  // hermes-runtime service; it routes through a submitPrompt adapter when
  // possible and otherwise returns a friendly compat message so the user
  // understands the current authority.
  const requireCompatOwner = (senderId: number | undefined, sessionId: string) => {
    if (typeof senderId !== 'number' || !registeredOwners.has(senderId)) {
      throw new AgentCompatOwnershipError('Compat bridge: sender is not a registered owner.');
    }
    if (!windowRegistryService.isSessionAuthorized(senderId, sessionId)) {
      throw new AgentCompatOwnershipError(
        'Compat bridge: sender is not authorized for this session.'
      );
    }
    return senderId;
  };
  const compatPort: AgentCompatServicePort = {
    request: async (envelope, senderId) => {
      // Align legacy agent.send-message semantics to the canonical
      // prompt.submit JSON-RPC method used by oriaCore. We don't try to mirror
      // every legacy option (modelProvider / runtimeConfig / kernel scope);
      // the hermes model identity is already owned by the current Profile.
      if (envelope.method === 'turn.send') {
        const input = sessionTextSchema.parse({
          sessionId: envelope.params?.session_id,
          text: envelope.params?.message,
        });
        return service.submitPrompt(requireCompatOwner(senderId, input.sessionId), input);
      }
      return service;
    },
    async cancelAllActivePrompts(sessionId, senderId) {
      const id = sessionIdSchema.parse(sessionId);
      const result = await service.interrupt(requireCompatOwner(senderId, id), id);
      if (!result.accepted)
        throw new Error(result.reason ?? 'Oria rejected the interrupt request.');
    },
    async continueTurn(sessionId, { prompt, senderId }) {
      const input = sessionTextSchema.parse({ sessionId, text: prompt });
      const result = await service.steer(requireCompatOwner(senderId, input.sessionId), input);
      if (!result.accepted) throw new Error(result.reason ?? 'Oria rejected the steer request.');
    },
  };
  const unregisterAgentCompatBridge = registerAgentCompatBridgeIpc(compatPort, workspace);

  return () => {
    unregisterRpeRecovery();
    for (const stream of registeredOwners.values()) stream.dispose();
    unregisterAgentCompatBridge();
    unregisterProjectNativeActions();
    unregisterOriaCoreWorktrees();
    unsubscribeStatus();
    unsubscribeProfilesChanged();
    for (const channel of invokeChannels) ipcMain.removeHandler(channel);
    for (const [ownerId, { sender }] of registeredOwners) {
      releaseWorkspaceRoots(sender);
      void service.releaseOwner(ownerId).catch((cause) => {
        console.error(
          `[OriaEngineIPC] renderer ${ownerId} teardown failed: ${cause instanceof Error ? cause.message : String(cause)}`
        );
      });
    }
    registeredOwners.clear();
    workspaceActivationQueues.clear();
  };
}
