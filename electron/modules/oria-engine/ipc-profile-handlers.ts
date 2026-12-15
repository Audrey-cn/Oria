import { ipcMain } from 'electron';
import type { z } from 'zod';
import { dialog } from 'electron';
import path from 'node:path';

import type { GatedOriaCoreRuntimeService } from './service-types';
import {
  setActiveProfileSchema,
  createProfileSchema,
  describeProfileSchema,
  configureProfileSchema,
  renameProfileSchema,
  deleteProfileSchema,
  profileSoulSchema,
  setProfileSoulSchema,
  exportProfileSchema,
  messagingOnboardingSchema,
  listMessagingPlatformsSchema,
  messagingUpdateSchema,
  messagingPlatformTargetSchema,
  messagingRestartSchema,
  messagingPairingRequestSchema,
  invalidInput,
  requireMainWindow,
  profileImportInputSchema,
  profileCatalogInputSchema,
  type OriaCoreIpcEvent,
  type OriaCoreOwnerRead,
} from './ipc-schemas';

type OriaCoreProfileService = Pick<
  GatedOriaCoreRuntimeService,
  | 'listProfiles'
  | 'getProfileContext'
  | 'setActiveProfile'
  | 'getProfileCatalog'
  | 'describeProfile'
  | 'configureProfile'
  | 'messagingOnboarding'
  | 'listMessagingPlatforms'
  | 'updateMessagingPlatform'
  | 'restartMessagingPlatform'
  | 'testMessagingPlatform'
  | 'listMessagingPairings'
  | 'approveMessagingPairing'
  | 'revokeMessagingPairing'
  | 'createProfile'
  | 'renameProfile'
  | 'deleteProfile'
  | 'getProfileSoul'
  | 'setProfileSoul'
  | 'importProfile'
  | 'exportProfile'
>;

export function registerOriaCoreProfileHandlers({
  service,
  rememberSender,
  readForOwner,
}: {
  service: OriaCoreProfileService;
  rememberSender: (event: OriaCoreIpcEvent) => number;
  readForOwner: OriaCoreOwnerRead;
}): void {
  ipcMain.handle('oria-engine:list-profiles', (event) =>
    readForOwner(event, (ownerId) => service.listProfiles(ownerId))
  );
  ipcMain.handle('oria-engine:get-profile-context', (event) =>
    readForOwner(event, (ownerId) => service.getProfileContext(ownerId))
  );
  ipcMain.handle('oria-engine:set-active-profile', (event, input) => {
    const parsed = invalidInput('active profile input', input, setActiveProfileSchema) as z.infer<
      typeof setActiveProfileSchema
    >;
    return service.setActiveProfile(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-profile-catalog', (event, input) => {
    invalidInput('Profile catalog input', input, profileCatalogInputSchema);
    return readForOwner(event, (ownerId) => service.getProfileCatalog(ownerId));
  });
  ipcMain.handle('oria-engine:describe-profile', (event, input) => {
    const parsed = invalidInput('Profile describe input', input, describeProfileSchema) as z.infer<
      typeof describeProfileSchema
    >;
    return readForOwner(event, (ownerId) => service.describeProfile(ownerId, parsed));
  });
  ipcMain.handle('oria-engine:configure-profile', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'Profile configure input',
      input,
      configureProfileSchema
    ) as z.infer<typeof configureProfileSchema>;
    return service.configureProfile(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:messaging-onboarding', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('channel setup input', input, messagingOnboardingSchema) as z.infer<
      typeof messagingOnboardingSchema
    >;
    return service.messagingOnboarding(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:list-messaging-platforms', (event, input) => {
    const parsed = invalidInput(
      'messaging inventory input',
      input,
      listMessagingPlatformsSchema
    ) as z.infer<typeof listMessagingPlatformsSchema>;
    return service.listMessagingPlatforms(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:update-messaging-platform', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('messaging update input', input, messagingUpdateSchema) as z.infer<
      typeof messagingUpdateSchema
    >;
    return service.updateMessagingPlatform(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:restart-messaging-platform', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'messaging restart input',
      input,
      messagingRestartSchema
    ) as z.infer<typeof messagingRestartSchema>;
    return service.restartMessagingPlatform(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:test-messaging-platform', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'messaging test input',
      input,
      messagingPlatformTargetSchema
    ) as z.infer<typeof messagingPlatformTargetSchema>;
    return service.testMessagingPlatform(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:list-messaging-pairings', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'messaging pairing input',
      input,
      listMessagingPlatformsSchema
    ) as z.infer<typeof listMessagingPlatformsSchema>;
    return service.listMessagingPairings(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:approve-messaging-pairing', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'messaging pairing approval input',
      input,
      messagingPairingRequestSchema
    ) as z.infer<typeof messagingPairingRequestSchema>;
    return service.approveMessagingPairing(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:revoke-messaging-pairing', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'messaging pairing revoke input',
      input,
      messagingPairingRequestSchema
    ) as z.infer<typeof messagingPairingRequestSchema>;
    return service.revokeMessagingPairing(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:create-profile', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('Profile create input', input, createProfileSchema) as z.infer<
      typeof createProfileSchema
    >;
    return service.createProfile(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:rename-profile', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('Profile rename input', input, renameProfileSchema) as z.infer<
      typeof renameProfileSchema
    >;
    return service.renameProfile(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:delete-profile', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('Profile delete input', input, deleteProfileSchema) as z.infer<
      typeof deleteProfileSchema
    >;
    return service.deleteProfile(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:get-profile-soul', (event, input) => {
    const parsed = invalidInput('Profile SOUL input', input, profileSoulSchema) as z.infer<
      typeof profileSoulSchema
    >;
    return service.getProfileSoul(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:set-profile-soul', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('Profile SOUL input', input, setProfileSoulSchema) as z.infer<
      typeof setProfileSoulSchema
    >;
    return service.setProfileSoul(rememberSender(event), parsed);
  });
  ipcMain.handle('oria-engine:import-profile', async (event, input) => {
    requireMainWindow(event);
    invalidInput('Profile import input', input, profileImportInputSchema);
    const ownerId = rememberSender(event);
    const result = await dialog.showOpenDialog({
      title: 'Import Oria Profile',
      properties: ['openFile'],
      filters: [{ name: 'Oria Profile archive', extensions: ['tar.gz'] }],
    });
    if (result.canceled || result.filePaths.length !== 1) {
      return { cancelled: true, profile: null };
    }
    const archivePath = result.filePaths[0];
    if (!path.isAbsolute(archivePath) || !archivePath.endsWith('.tar.gz')) {
      throw new Error('Invalid Oria Profile import path.');
    }
    return { cancelled: false, profile: await service.importProfile(ownerId, archivePath) };
  });
  ipcMain.handle('oria-engine:export-profile', async (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('Profile export input', input, exportProfileSchema) as z.infer<
      typeof exportProfileSchema
    >;
    const ownerId = rememberSender(event);
    const result = await dialog.showSaveDialog({
      title: 'Export Oria Profile',
      defaultPath: `${parsed.profile ?? 'default'}-profile.tar.gz`,
      filters: [{ name: 'Oria Profile archive', extensions: ['tar.gz'] }],
    });
    if (result.canceled || !result.filePath) return { cancelled: true, filePath: null };
    const filePath = result.filePath.endsWith('.tar.gz')
      ? result.filePath
      : `${result.filePath}.tar.gz`;
    if (!path.isAbsolute(filePath)) throw new Error('Invalid Oria Profile export path.');
    const exported = await service.exportProfile(ownerId, {
      profile: parsed.profile,
      outputPath: filePath,
    });
    return { cancelled: false, filePath: exported.filePath };
  });
}
