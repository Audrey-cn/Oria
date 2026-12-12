import { ipcMain } from 'electron';
import type { z } from 'zod';

import type { GatedOriaCoreRuntimeService } from './service-types';
import {
  hubProfileInputSchema,
  hubDetailInputSchema,
  skillDescriptionLocalizationSchema,
  kanbanBoardInputSchema,
  envVarKeySchema,
  envVarSetSchema,
  hubOpStartSchema,
  hubOpStatusSchema,
  hubUsageAnalyticsSchema,
  hubSkillToggleSchema,
  hubSkillSearchSchema,
  hubIdentifierSchema,
  hubActionStatusSchema,
  hubCronCreateSchema,
  hubCronUpdateSchema,
  hubCronIdSchema,
  hubCronRedeliverSchema,
  hubBlueprintInstantiateSchema,
  hubMcpCreateSchema,
  hubMcpInstallSchema,
  hubMcpFlowSchema,
  hubMemoryProviderSchema,
  hubMemoryResetSchema,
  hubWebhookCreateSchema,
  hubWebhookEnabledSchema,
  hubCuratorPausedSchema,
  listWorkspaceFilesSchema,
  invalidInput,
  requireMainWindow,
  type OriaCoreIpcEvent,
  type OriaCoreOwnerRead,
} from './ipc-schemas';

type OriaCoreHubService = Pick<
  GatedOriaCoreRuntimeService,
  | 'listHubSkills'
  | 'getHubSkillDetail'
  | 'listHubCronJobs'
  | 'getHubCronJob'
  | 'getHubMcpCatalog'
  | 'getHubMemoryStatus'
  | 'getHubMemoryProviderConfig'
  | 'listWebhooks'
  | 'getWebhookDetail'
  | 'getKanbanBoard'
  | 'listKanbanBoards'
  | 'getKanbanStats'
  | 'getAchievements'
  | 'getAchievementScanStatus'
  | 'getAchievementRecentUnlocks'
  | 'rescanAchievements'
  | 'listEnvVars'
  | 'setEnvVar'
  | 'deleteEnvVar'
  | 'revealEnvVar'
  | 'startHubOp'
  | 'getHubOpStatus'
  | 'getHubUsageAnalytics'
  | 'listSlashCommands'
  | 'listWorkspaceFiles'
  | 'toggleHubSkill'
  | 'deleteLocalSkill'
  | 'localizeSkillDescriptions'
  | 'listHubSkillSources'
  | 'searchSkillsHub'
  | 'previewSkillHub'
  | 'scanSkillHub'
  | 'installSkillFromHub'
  | 'uninstallSkillFromHub'
  | 'updateSkillsFromHub'
  | 'getCronDeliveryTargets'
  | 'createHubCronJob'
  | 'updateHubCronJob'
  | 'pauseHubCronJob'
  | 'resumeHubCronJob'
  | 'triggerHubCronJob'
  | 'runOncePausedHubCronJob'
  | 'redeliverHubCronJob'
  | 'deleteHubCronJob'
  | 'getAutomationBlueprints'
  | 'instantiateAutomationBlueprint'
  | 'addHubMcpServer'
  | 'removeHubMcpServer'
  | 'testMcpServer'
  | 'setMcpServerEnabled'
  | 'installHubMcpEntry'
  | 'authMcpServer'
  | 'getMcpOAuthFlow'
  | 'resetHubMemory'
  | 'startMemoryProviderOAuth'
  | 'getMemoryProviderOAuthStatus'
  | 'enableHubWebhooks'
  | 'createHubWebhook'
  | 'deleteHubWebhook'
  | 'setHubWebhookEnabled'
  | 'getCuratorStatus'
  | 'setCuratorPaused'
  | 'runCurator'
  | 'getHubActionStatus'
  | 'restartOriaCoreGateway'
>;

export function registerOriaCoreHubHandlers({
  service,
  rememberSender,
  readForOwner,
  requireAuthorizedSession,
}: {
  service: OriaCoreHubService;
  rememberSender: (event: OriaCoreIpcEvent) => number;
  readForOwner: OriaCoreOwnerRead;
  requireAuthorizedSession: (ownerOrEvent: OriaCoreIpcEvent, sessionId: string) => number;
}): void {
  ipcMain.handle('oria-engine:list-hub-skills', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub profile input',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.listHubSkills(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-hub-skill-detail', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill detail input',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return readForOwner(event, (ownerId) => service.getHubSkillDetail(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:list-hub-cron-jobs', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub profile input',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.listHubCronJobs(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub cron job input',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return readForOwner(event, (ownerId) => service.getHubCronJob(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-hub-mcp-catalog', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub profile input',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.getHubMcpCatalog(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-hub-memory-status', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub profile input',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.getHubMemoryStatus(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-hub-memory-provider-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub memory provider input',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return readForOwner(event, (ownerId) => service.getHubMemoryProviderConfig(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:list-webhooks', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub profile input',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.listWebhooks(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-webhook-detail', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub webhook detail input',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return readForOwner(event, (ownerId) => service.getWebhookDetail(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-kanban-board', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('kanban board input', input, kanbanBoardInputSchema) as z.infer<
      typeof kanbanBoardInputSchema
    >;
    return readForOwner(event, (ownerId) => service.getKanbanBoard(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:list-kanban-boards', (event) => {
    requireMainWindow(event);
    return readForOwner(event, (ownerId) => service.listKanbanBoards(ownerId));
  });
  ipcMain.handle('oria-engine:get-kanban-stats', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('kanban stats input', input, kanbanBoardInputSchema) as z.infer<
      typeof kanbanBoardInputSchema
    >;
    return readForOwner(event, (ownerId) => service.getKanbanStats(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-achievements', (event) => {
    requireMainWindow(event);
    return readForOwner(event, (ownerId) => service.getAchievements(ownerId));
  });
  ipcMain.handle('oria-engine:get-achievement-scan-status', (event) => {
    requireMainWindow(event);
    return readForOwner(event, (ownerId) => service.getAchievementScanStatus(ownerId));
  });
  ipcMain.handle('oria-engine:get-achievement-recent-unlocks', (event) => {
    requireMainWindow(event);
    return readForOwner(event, (ownerId) => service.getAchievementRecentUnlocks(ownerId));
  });
  ipcMain.handle('oria-engine:rescan-achievements', (event) => {
    requireMainWindow(event);
    return service.rescanAchievements(rememberSender(event));
  });
  ipcMain.handle('oria-engine:list-env-vars', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('env-var profile input', input, hubProfileInputSchema) as z.infer<
      typeof hubProfileInputSchema
    >;
    return readForOwner(event, (ownerId) => service.listEnvVars(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:set-env-var', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('env-var set input', input, envVarSetSchema) as z.infer<
      typeof envVarSetSchema
    >;
    return service.setEnvVar(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:delete-env-var', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('env-var delete input', input, envVarKeySchema) as z.infer<
      typeof envVarKeySchema
    >;
    return service.deleteEnvVar(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:reveal-env-var', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('env-var reveal input', input, envVarKeySchema) as z.infer<
      typeof envVarKeySchema
    >;
    return service.revealEnvVar(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:start-hub-op', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub op start input',
      input,
      hubOpStartSchema
    ) as z.infer<typeof hubOpStartSchema>;
    return service.startHubOp(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-op-status', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub op status input',
      input,
      hubOpStatusSchema
    ) as z.infer<typeof hubOpStatusSchema>;
    return readForOwner(event, (ownerId) => service.getHubOpStatus(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:get-hub-usage-analytics', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub usage analytics input',
      input,
      hubUsageAnalyticsSchema
    ) as z.infer<typeof hubUsageAnalyticsSchema>;
    return readForOwner(event, (ownerId) => service.getHubUsageAnalytics(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:list-slash-commands', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub profile input',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.listSlashCommands(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:list-workspace-files', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'workspace file list input',
      input,
      listWorkspaceFilesSchema
    ) as z.infer<typeof listWorkspaceFilesSchema>;
    const ownerId = requireAuthorizedSession(event, parsed.sessionId);
    return service.listWorkspaceFiles(ownerId, parsed);
  });
  ipcMain.handle('oria-engine:toggle-hub-skill', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill toggle',
      input,
      hubSkillToggleSchema
    ) as z.infer<typeof hubSkillToggleSchema>;
    return service.toggleHubSkill(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:delete-local-skill', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub local skill delete',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return service.deleteLocalSkill(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:localize-skill-descriptions', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'skill description localization',
      input,
      skillDescriptionLocalizationSchema
    ) as z.infer<typeof skillDescriptionLocalizationSchema>;
    return service.localizeSkillDescriptions(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:list-hub-skill-sources', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill sources',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.listHubSkillSources(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:search-hub-skills', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill search',
      input,
      hubSkillSearchSchema
    ) as z.infer<typeof hubSkillSearchSchema>;
    return readForOwner(event, (ownerId) => service.searchSkillsHub(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:preview-hub-skill', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill preview',
      input,
      hubIdentifierSchema
    ) as z.infer<typeof hubIdentifierSchema>;
    return readForOwner(event, (ownerId) => service.previewSkillHub(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:scan-hub-skill', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('capability hub skill scan', input, hubIdentifierSchema) as z.infer<
      typeof hubIdentifierSchema
    >;
    return service.scanSkillHub(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:install-hub-skill', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill install',
      input,
      hubIdentifierSchema
    ) as z.infer<typeof hubIdentifierSchema>;
    return service.installSkillFromHub(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:uninstall-hub-skill', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skill uninstall',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return service.uninstallSkillFromHub(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:update-hub-skills', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub skills update',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return service.updateSkillsFromHub(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-cron-delivery-targets', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub cron delivery targets',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.getCronDeliveryTargets(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:create-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub cron create',
      input,
      hubCronCreateSchema
    ) as z.infer<typeof hubCronCreateSchema>;
    return service.createHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:update-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub cron update',
      input,
      hubCronUpdateSchema
    ) as z.infer<typeof hubCronUpdateSchema>;
    return service.updateHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:pause-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('capability hub cron pause', input, hubCronIdSchema) as z.infer<
      typeof hubCronIdSchema
    >;
    return service.pauseHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:resume-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('capability hub cron resume', input, hubCronIdSchema) as z.infer<
      typeof hubCronIdSchema
    >;
    return service.resumeHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:trigger-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('capability hub cron trigger', input, hubCronIdSchema) as z.infer<
      typeof hubCronIdSchema
    >;
    return service.triggerHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:run-once-paused-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub cron run-once-paused',
      input,
      hubCronIdSchema
    ) as z.infer<typeof hubCronIdSchema>;
    return service.runOncePausedHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:redeliver-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub cron redeliver',
      input,
      hubCronRedeliverSchema
    ) as z.infer<typeof hubCronRedeliverSchema>;
    return service.redeliverHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:delete-hub-cron-job', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('capability hub cron delete', input, hubCronIdSchema) as z.infer<
      typeof hubCronIdSchema
    >;
    return service.deleteHubCronJob(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-automation-blueprints', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub automation blueprints',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.getAutomationBlueprints(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:instantiate-hub-automation-blueprint', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub automation blueprint instantiate',
      input,
      hubBlueprintInstantiateSchema
    ) as z.infer<typeof hubBlueprintInstantiateSchema>;
    return service.instantiateAutomationBlueprint(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:add-hub-mcp-server', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp server add',
      input,
      hubMcpCreateSchema
    ) as z.infer<typeof hubMcpCreateSchema>;
    return service.addHubMcpServer(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:remove-hub-mcp-server', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp server remove',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return service.removeHubMcpServer(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:test-hub-mcp-server', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp server test',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return service.testMcpServer(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:set-hub-mcp-server-enabled', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp server enabled',
      input,
      hubSkillToggleSchema
    ) as z.infer<typeof hubSkillToggleSchema>;
    return service.setMcpServerEnabled(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:install-hub-mcp-catalog-entry', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp catalog install',
      input,
      hubMcpInstallSchema
    ) as z.infer<typeof hubMcpInstallSchema>;
    return service.installHubMcpEntry(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:auth-hub-mcp-server', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp server auth',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return service.authMcpServer(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-mcp-oauth-flow', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub mcp oauth flow',
      input,
      hubMcpFlowSchema
    ) as z.infer<typeof hubMcpFlowSchema>;
    return readForOwner(event, (ownerId) => service.getMcpOAuthFlow(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:reset-hub-memory', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub memory reset',
      input,
      hubMemoryResetSchema
    ) as z.infer<typeof hubMemoryResetSchema>;
    return service.resetHubMemory(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:start-hub-memory-provider-oauth', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub memory provider oauth start',
      input,
      hubMemoryProviderSchema
    ) as z.infer<typeof hubMemoryProviderSchema>;
    return service.startMemoryProviderOAuth(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-memory-provider-oauth-status', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub memory provider oauth status',
      input,
      hubMemoryProviderSchema
    ) as z.infer<typeof hubMemoryProviderSchema>;
    return readForOwner(event, (ownerId) => service.getMemoryProviderOAuthStatus(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:enable-hub-webhooks', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub webhooks enable',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return service.enableHubWebhooks(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:create-hub-webhook', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub webhook create',
      input,
      hubWebhookCreateSchema
    ) as z.infer<typeof hubWebhookCreateSchema>;
    return service.createHubWebhook(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:delete-hub-webhook', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub webhook delete',
      input,
      hubDetailInputSchema
    ) as z.infer<typeof hubDetailInputSchema>;
    return service.deleteHubWebhook(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:set-hub-webhook-enabled', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub webhook enabled',
      input,
      hubWebhookEnabledSchema
    ) as z.infer<typeof hubWebhookEnabledSchema>;
    return service.setHubWebhookEnabled(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-curator-status', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub curator status',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.getCuratorStatus(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:set-hub-curator-paused', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub curator paused',
      input,
      hubCuratorPausedSchema
    ) as z.infer<typeof hubCuratorPausedSchema>;
    return service.setCuratorPaused(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:run-hub-curator', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub curator run',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return service.runCurator(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-hub-action-status', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'capability hub action status',
      input,
      hubActionStatusSchema
    ) as z.infer<typeof hubActionStatusSchema>;
    return readForOwner(event, (ownerId) => service.getHubActionStatus(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:restart-gateway', (event) => {
    requireMainWindow(event);
    return service.restartOriaCoreGateway(rememberSender(event));
  });
}
