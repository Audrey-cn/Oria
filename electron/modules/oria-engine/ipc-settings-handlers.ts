import { recoveryReply } from './ipc-recovery';
import { ipcMain } from 'electron';
import type { z } from 'zod';

import type { GatedOriaCoreRuntimeService } from './service-types';
import {
  hubProfileInputSchema,
  terminalBackendSelectSchema,
  toolsetToggleSchema,
  toolsetNameSchema,
  toolsetProviderSelectSchema,
  toolsetModelsSchema,
  toolsetModelSelectSchema,
  workspaceConfigReadSchema,
  workspaceConfigSaveSchema,
  chatConfigReadSchema,
  chatConfigSaveSchema,
  safetyConfigReadSchema,
  safetyConfigSaveSchema,
  memoryConfigReadSchema,
  memoryConfigSaveSchema,
  advancedConfigReadSchema,
  advancedConfigSaveSchema,
  starmapGraphReadSchema,
  invalidInput,
  requireMainWindow,
  type OriaCoreIpcEvent,
  type OriaCoreOwnerRead,
} from './ipc-schemas';

type OriaCoreSettingsService = Pick<
  GatedOriaCoreRuntimeService,
  | 'getTerminalBackends'
  | 'selectTerminalBackend'
  | 'listToolsets'
  | 'setToolsetEnabled'
  | 'getToolsetConfig'
  | 'selectToolsetProvider'
  | 'getToolsetModels'
  | 'selectToolsetModel'
  | 'getOriaCoreWorkspaceConfig'
  | 'saveOriaCoreWorkspaceConfig'
  | 'getChatConfig'
  | 'saveChatConfig'
  | 'getSafetyConfig'
  | 'saveSafetyConfig'
  | 'getMemoryConfig'
  | 'saveMemoryConfig'
  | 'getAdvancedConfig'
  | 'saveAdvancedConfig'
  | 'getStarmapGraph'
>;

export function registerOriaCoreSettingsHandlers({
  service,
  rememberSender,
  readForOwner,
}: {
  service: OriaCoreSettingsService;
  rememberSender: (event: OriaCoreIpcEvent) => number;
  readForOwner: OriaCoreOwnerRead;
}): void {
  ipcMain.handle('oria-engine:get-terminal-backends', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'terminal backend inventory',
      input,
      hubProfileInputSchema
    ) as z.infer<typeof hubProfileInputSchema>;
    return readForOwner(event, (ownerId) => service.getTerminalBackends(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:select-terminal-backend', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'terminal backend selection',
      input,
      terminalBackendSelectSchema
    ) as z.infer<typeof terminalBackendSelectSchema>;
    return service.selectTerminalBackend(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:list-toolsets', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('toolset inventory', input, hubProfileInputSchema) as z.infer<
      typeof hubProfileInputSchema
    >;
    return readForOwner(event, (ownerId) => service.listToolsets(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:set-toolset-enabled', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('toolset toggle', input, toolsetToggleSchema) as z.infer<
      typeof toolsetToggleSchema
    >;
    return service.setToolsetEnabled(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-toolset-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('toolset config', input, toolsetNameSchema) as z.infer<
      typeof toolsetNameSchema
    >;
    return readForOwner(event, (ownerId) => service.getToolsetConfig(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:select-toolset-provider', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'toolset provider selection',
      input,
      toolsetProviderSelectSchema
    ) as z.infer<typeof toolsetProviderSelectSchema>;
    return service.selectToolsetProvider(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-toolset-models', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('toolset model catalog', input, toolsetModelsSchema) as z.infer<
      typeof toolsetModelsSchema
    >;
    return readForOwner(event, (ownerId) => service.getToolsetModels(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:select-toolset-model', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'toolset model selection',
      input,
      toolsetModelSelectSchema
    ) as z.infer<typeof toolsetModelSelectSchema>;
    return service.selectToolsetModel(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-workspace-config', (event, input, mode) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'workspace config read',
      input,
      workspaceConfigReadSchema
    ) as z.infer<typeof workspaceConfigReadSchema>;
    return recoveryReply(
      mode,
      readForOwner(event, (ownerId) => service.getOriaCoreWorkspaceConfig(ownerId, parsed))
    );
  });
  ipcMain.handle('oria-engine:save-workspace-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'workspace config save',
      input,
      workspaceConfigSaveSchema
    ) as z.infer<typeof workspaceConfigSaveSchema>;
    return service.saveOriaCoreWorkspaceConfig(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-chat-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('chat config read', input, chatConfigReadSchema) as z.infer<
      typeof chatConfigReadSchema
    >;
    return readForOwner(event, (ownerId) => service.getChatConfig(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:save-chat-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('chat config save', input, chatConfigSaveSchema) as z.infer<
      typeof chatConfigSaveSchema
    >;
    return service.saveChatConfig(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-safety-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('safety config read', input, safetyConfigReadSchema) as z.infer<
      typeof safetyConfigReadSchema
    >;
    return readForOwner(event, (ownerId) => service.getSafetyConfig(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:save-safety-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('safety config save', input, safetyConfigSaveSchema) as z.infer<
      typeof safetyConfigSaveSchema
    >;
    return service.saveSafetyConfig(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-memory-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('memory config read', input, memoryConfigReadSchema) as z.infer<
      typeof memoryConfigReadSchema
    >;
    return readForOwner(event, (ownerId) => service.getMemoryConfig(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:save-memory-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('memory config save', input, memoryConfigSaveSchema) as z.infer<
      typeof memoryConfigSaveSchema
    >;
    return service.saveMemoryConfig(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-advanced-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('advanced config read', input, advancedConfigReadSchema) as z.infer<
      typeof advancedConfigReadSchema
    >;
    return readForOwner(event, (ownerId) => service.getAdvancedConfig(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:save-advanced-config', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('advanced config save', input, advancedConfigSaveSchema) as z.infer<
      typeof advancedConfigSaveSchema
    >;
    return service.saveAdvancedConfig(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-starmap-graph', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('starmap graph read', input, starmapGraphReadSchema) as z.infer<
      typeof starmapGraphReadSchema
    >;
    return readForOwner(event, (ownerId) => service.getStarmapGraph(ownerId, parsed));
  });
}
