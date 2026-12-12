import { ipcMain } from 'electron';
import type { z } from 'zod';

import type { GatedOriaCoreRuntimeService } from './service-types';
import { getFallbackModelsSchema, setFallbackModelsSchema } from './fallback-model-config';
import {
  listModelOptionsSchema,
  composerRewriteSchema,
  composerRewriteIdentitySchema,
  listAdvancedModelSettingsSchema,
  setAuxiliaryModelSchema,
  setModelSchema,
  setSessionModelCapabilitySchema,
  saveModelProviderKeySchema,
  disconnectModelProviderSchema,
  startModelProviderAuthSchema,
  getModelProviderAuthStatusSchema,
  completeModelProviderAuthSchema,
  cancelModelProviderAuthSchema,
  testModelProviderSchema,
  testCustomModelProviderSchema,
  upsertCustomModelProviderSchema,
  preflightDeleteCustomModelProviderSchema,
  deleteCustomModelProviderSchema,
  preflightCopyProfileModelsSchema,
  copyProfileModelsSchema,
  repairSessionModelIdentitySchema,
  invalidInput,
  requireMainWindow,
  type OriaCoreIpcEvent,
  type OriaCoreOwnerRead,
} from './ipc-schemas';

type OriaCoreModelService = Pick<
  GatedOriaCoreRuntimeService,
  | 'listModelOptions'
  | 'rewriteComposerPrompt'
  | 'cancelComposerRewrite'
  | 'listAdvancedModelSettings'
  | 'setAuxiliaryModel'
  | 'getFallbackModels'
  | 'setFallbackModels'
  | 'setModel'
  | 'setSessionModelCapability'
  | 'saveModelProviderKey'
  | 'disconnectModelProvider'
  | 'startModelProviderAuth'
  | 'getModelProviderAuthStatus'
  | 'completeModelProviderAuth'
  | 'cancelModelProviderAuth'
  | 'testModelProvider'
  | 'testCustomModelProvider'
  | 'upsertCustomModelProvider'
  | 'preflightDeleteCustomModelProvider'
  | 'deleteCustomModelProvider'
  | 'preflightCopyProfileModels'
  | 'copyProfileModels'
  | 'repairSessionModelIdentity'
>;

export function registerOriaCoreModelHandlers({
  service,
  rememberSender,
  readForOwner,
  requireAuthorizedSession,
}: {
  service: OriaCoreModelService;
  rememberSender: (event: OriaCoreIpcEvent) => number;
  readForOwner: OriaCoreOwnerRead;
  requireAuthorizedSession: (ownerOrEvent: number, sessionId: string) => number;
}): void {
  ipcMain.handle('composer:rewrite-prompt', (event, input) => {
    const parsed = invalidInput('composer rewrite', input, composerRewriteSchema) as z.infer<
      typeof composerRewriteSchema
    >;
    const owner = rememberSender(event);
    if ('sessionId' in parsed) requireAuthorizedSession(owner, parsed.sessionId);
    else requireMainWindow(event);
    return service.rewriteComposerPrompt(parsed);
  });
  ipcMain.handle('composer:cancel-rewrite', (event, input) => {
    const parsed = invalidInput(
      'composer rewrite cancellation',
      input,
      composerRewriteIdentitySchema
    ) as z.infer<typeof composerRewriteIdentitySchema>;
    const owner = rememberSender(event);
    if ('sessionId' in parsed) requireAuthorizedSession(owner, parsed.sessionId);
    else requireMainWindow(event);
    return service.cancelComposerRewrite(parsed);
  });
  ipcMain.handle('oria-engine:list-model-options', (event, input) => {
    const parsed = invalidInput('model options input', input, listModelOptionsSchema) as z.infer<
      typeof listModelOptionsSchema
    >;
    return readForOwner(event, (ownerId) => {
      if (parsed.sessionId) requireAuthorizedSession(ownerId, parsed.sessionId);
      return service.listModelOptions(parsed);
    });
  });
  ipcMain.handle('oria-engine:list-advanced-model-settings', (event, input) => {
    const parsed = invalidInput(
      'advanced model settings input',
      input,
      listAdvancedModelSettingsSchema
    ) as z.infer<typeof listAdvancedModelSettingsSchema>;
    return readForOwner(event, () => service.listAdvancedModelSettings(parsed));
  });
  ipcMain.handle('oria-engine:get-fallback-models', (event, input) => {
    const parsed = invalidInput('fallback model input', input, getFallbackModelsSchema) as z.infer<
      typeof getFallbackModelsSchema
    >;
    return readForOwner(event, () => service.getFallbackModels(parsed));
  });
  ipcMain.handle('oria-engine:set-fallback-models', (event, input) => {
    const parsed = invalidInput('fallback model input', input, setFallbackModelsSchema) as z.infer<
      typeof setFallbackModelsSchema
    >;
    requireMainWindow(event);
    rememberSender(event);
    return service.setFallbackModels(parsed);
  });
  ipcMain.handle('oria-engine:set-model', (event, input) => {
    const parsed = invalidInput('model selection input', input, setModelSchema) as z.infer<
      typeof setModelSchema
    >;
    const ownerId = rememberSender(event);
    if (parsed.sessionId) requireAuthorizedSession(ownerId, parsed.sessionId);
    return service.setModel(parsed);
  });
  ipcMain.handle('oria-engine:set-auxiliary-model', (event, input) => {
    const parsed = invalidInput('auxiliary model input', input, setAuxiliaryModelSchema) as z.infer<
      typeof setAuxiliaryModelSchema
    >;
    requireMainWindow(event);
    rememberSender(event);
    return service.setAuxiliaryModel(parsed);
  });
  ipcMain.handle('oria-engine:set-session-model-capability', (event, input) => {
    const parsed = invalidInput(
      'session model capability input',
      input,
      setSessionModelCapabilitySchema
    ) as z.infer<typeof setSessionModelCapabilitySchema>;
    const ownerId = rememberSender(event);
    requireAuthorizedSession(ownerId, parsed.sessionId);
    return service.setSessionModelCapability(parsed);
  });
  ipcMain.handle('oria-engine:save-model-provider-key', async (event, input) => {
    const parsed = invalidInput(
      'model provider key input',
      input,
      saveModelProviderKeySchema
    ) as z.infer<typeof saveModelProviderKeySchema>;
    requireMainWindow(event);
    rememberSender(event);
    await service.saveModelProviderKey(parsed);
  });
  ipcMain.handle('oria-engine:disconnect-model-provider', async (event, input) => {
    const parsed = invalidInput(
      'model provider disconnect input',
      input,
      disconnectModelProviderSchema
    ) as z.infer<typeof disconnectModelProviderSchema>;
    requireMainWindow(event);
    rememberSender(event);
    await service.disconnectModelProvider(parsed);
  });
  ipcMain.handle('oria-engine:start-model-provider-auth', (event, input) => {
    const parsed = invalidInput(
      'model provider auth start input',
      input,
      startModelProviderAuthSchema
    ) as z.infer<typeof startModelProviderAuthSchema>;
    requireMainWindow(event);
    rememberSender(event);
    return service.startModelProviderAuth(parsed);
  });
  ipcMain.handle('oria-engine:get-model-provider-auth-status', (event, input) => {
    const parsed = invalidInput(
      'model provider auth status input',
      input,
      getModelProviderAuthStatusSchema
    ) as z.infer<typeof getModelProviderAuthStatusSchema>;
    rememberSender(event);
    return service.getModelProviderAuthStatus(parsed);
  });
  ipcMain.handle('oria-engine:complete-model-provider-auth', (event, input) => {
    const parsed = invalidInput(
      'model provider auth completion input',
      input,
      completeModelProviderAuthSchema
    ) as z.infer<typeof completeModelProviderAuthSchema>;
    requireMainWindow(event);
    rememberSender(event);
    return service.completeModelProviderAuth(parsed);
  });
  ipcMain.handle('oria-engine:cancel-model-provider-auth', async (event, input) => {
    const parsed = invalidInput(
      'model provider auth cancellation input',
      input,
      cancelModelProviderAuthSchema
    ) as z.infer<typeof cancelModelProviderAuthSchema>;
    requireMainWindow(event);
    rememberSender(event);
    await service.cancelModelProviderAuth(parsed);
  });
  ipcMain.handle('oria-engine:test-model-provider', (event, input) => {
    const parsed = invalidInput(
      'model provider test input',
      input,
      testModelProviderSchema
    ) as z.infer<typeof testModelProviderSchema>;
    requireMainWindow(event);
    rememberSender(event);
    return service.testModelProvider(parsed);
  });
  ipcMain.handle('oria-engine:test-custom-model-provider', (event, input) => {
    const parsed = invalidInput(
      'custom model provider test input',
      input,
      testCustomModelProviderSchema
    ) as z.infer<typeof testCustomModelProviderSchema>;
    requireMainWindow(event);
    rememberSender(event);
    return service.testCustomModelProvider(parsed);
  });
  ipcMain.handle('oria-engine:upsert-custom-model-provider', (event, input) => {
    const parsed = invalidInput(
      'custom model provider upsert input',
      input,
      upsertCustomModelProviderSchema
    ) as z.infer<typeof upsertCustomModelProviderSchema>;
    requireMainWindow(event);
    rememberSender(event);
    return service.upsertCustomModelProvider(parsed);
  });
  ipcMain.handle('oria-engine:preflight-delete-custom-model-provider', (event, input) => {
    const parsed = invalidInput(
      'custom model provider delete preflight input',
      input,
      preflightDeleteCustomModelProviderSchema
    ) as z.infer<typeof preflightDeleteCustomModelProviderSchema>;
    rememberSender(event);
    return service.preflightDeleteCustomModelProvider(parsed);
  });
  ipcMain.handle('oria-engine:delete-custom-model-provider', async (event, input) => {
    const parsed = invalidInput(
      'custom model provider delete input',
      input,
      deleteCustomModelProviderSchema
    ) as z.infer<typeof deleteCustomModelProviderSchema>;
    requireMainWindow(event);
    rememberSender(event);
    await service.deleteCustomModelProvider(parsed);
  });
  ipcMain.handle('oria-engine:preflight-copy-profile-models', (event, input) => {
    const parsed = invalidInput(
      'Profile model copy preflight input',
      input,
      preflightCopyProfileModelsSchema
    ) as z.infer<typeof preflightCopyProfileModelsSchema>;
    rememberSender(event);
    return service.preflightCopyProfileModels(parsed);
  });
  ipcMain.handle('oria-engine:copy-profile-models', (event, input) => {
    const parsed = invalidInput(
      'Profile model copy input',
      input,
      copyProfileModelsSchema
    ) as z.infer<typeof copyProfileModelsSchema>;
    requireMainWindow(event);
    rememberSender(event);
    return service.copyProfileModels(parsed);
  });
  ipcMain.handle('oria-engine:repair-session-model-identity', (event, input) => {
    const parsed = invalidInput(
      'session model identity repair input',
      input,
      repairSessionModelIdentitySchema
    ) as z.infer<typeof repairSessionModelIdentitySchema>;
    const ownerId = rememberSender(event);
    requireAuthorizedSession(ownerId, parsed.sessionId);
    return service.repairSessionModelIdentity(parsed);
  });
}
