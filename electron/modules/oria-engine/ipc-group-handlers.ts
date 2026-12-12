import { ipcMain } from 'electron';
import { z } from 'zod';

import type { OriaCoreGroupApi } from './service-types';
import type { OriaCoreGroupRpcFailure } from '../../shared/oria-group-rpc';
import { OriaCoreJsonRpcError } from './json-rpc-client';
import {
  groupCapabilitiesSchema,
  groupListSchema,
  groupCreateSchema,
  groupMemberInputSchema,
  groupStateSchema,
  groupLogSchema,
  groupRenameSchema,
  groupContextSchema,
  groupCancelSchema,
  groupSendSchema,
  groupTaskSchema,
  groupApproveSchema,
  groupAttachmentUploadSchema,
  groupAttachmentDownloadSchema,
  invalidInput,
  requireMainWindow,
  type OriaCoreIpcEvent,
  type OriaCoreOwnerRead,
} from './ipc-schemas';

const groupMembersUpdateSchema = groupStateSchema
  .pick({ profile: true, room_id: true })
  .extend({
    add_members: z.array(groupMemberInputSchema.shape.profile).optional(),
    remove_members: z.array(groupMemberInputSchema.shape.profile).optional(),
    lead: groupMemberInputSchema.shape.profile.nullable().optional(),
    expected_version: z.number().int().nonnegative().optional(),
  })
  .strict();

async function groupInvocation<T>(
  operation: () => Promise<T>
): Promise<T | OriaCoreGroupRpcFailure> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof OriaCoreJsonRpcError)) throw error;
    return {
      __oriaCoreGroupRpcError: { code: error.code, message: error.message, data: error.data },
    };
  }
}

export function registerOriaCoreGroupHandlers({
  service,
  rememberSender,
  readForOwner,
}: {
  service: OriaCoreGroupApi;
  readForOwner: OriaCoreOwnerRead;
  rememberSender: (event: OriaCoreIpcEvent) => number;
}): void {
  ipcMain.handle('oria-engine:groups-capabilities', (event, input) => {
    invalidInput('group capabilities input', input, groupCapabilitiesSchema);
    return readForOwner(event, () => groupInvocation(() => service.getGroupCapabilities()));
  });
  ipcMain.handle('oria-engine:groups-list', (event, input = {}) => {
    const parsed = invalidInput('group list input', input, groupListSchema) as z.infer<
      typeof groupListSchema
    >;
    return readForOwner(event, () => groupInvocation(() => service.listGroups(parsed)));
  });
  ipcMain.handle('oria-engine:groups-create', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group create input', input, groupCreateSchema) as z.infer<
      typeof groupCreateSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.createGroup(parsed));
  });
  ipcMain.handle('oria-engine:groups-state', (event, input) => {
    const parsed = invalidInput('group state input', input, groupStateSchema) as z.infer<
      typeof groupStateSchema
    >;
    return readForOwner(event, () => groupInvocation(() => service.getGroupState(parsed)));
  });
  ipcMain.handle('oria-engine:groups-log', (event, input) => {
    const parsed = invalidInput('group log input', input, groupLogSchema) as z.infer<
      typeof groupLogSchema
    >;
    return readForOwner(event, () => groupInvocation(() => service.getGroupLog(parsed)));
  });
  ipcMain.handle('oria-engine:groups-rename', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group rename input', input, groupRenameSchema) as z.infer<
      typeof groupRenameSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.renameGroup(parsed));
  });
  ipcMain.handle('oria-engine:groups-context', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group context input', input, groupContextSchema) as z.infer<
      typeof groupContextSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.updateGroupContext(parsed));
  });
  ipcMain.handle('oria-core:groups:update-members', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'group members update input',
      input,
      groupMembersUpdateSchema
    ) as z.infer<typeof groupMembersUpdateSchema>;
    rememberSender(event);
    return groupInvocation(() => service.updateGroupMembers(parsed));
  });
  ipcMain.handle('oria-engine:groups-disband', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group disband input', input, groupCancelSchema) as z.infer<
      typeof groupCancelSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.disbandGroup(parsed));
  });
  ipcMain.handle('oria-engine:groups-send', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group send input', input, groupSendSchema) as z.infer<
      typeof groupSendSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.sendGroupMessage(parsed));
  });
  ipcMain.handle('oria-engine:groups-stop', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group stop input', input, groupCancelSchema) as z.infer<
      typeof groupCancelSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.stopGroup(parsed));
  });
  ipcMain.handle('oria-engine:groups-retry', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group retry input', input, groupTaskSchema) as z.infer<
      typeof groupTaskSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.retryGroupTask(parsed));
  });
  ipcMain.handle('oria-engine:groups-discard', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group discard input', input, groupTaskSchema) as z.infer<
      typeof groupTaskSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.discardGroupTask(parsed));
  });
  ipcMain.handle('oria-engine:groups-approve', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput('group approval input', input, groupApproveSchema) as z.infer<
      typeof groupApproveSchema
    >;
    rememberSender(event);
    return groupInvocation(() => service.approveGroupTask(parsed));
  });
  ipcMain.handle('oria-engine:groups-attachment-upload', (event, input) => {
    requireMainWindow(event);
    const parsed = invalidInput(
      'group attachment upload input',
      input,
      groupAttachmentUploadSchema
    ) as z.infer<typeof groupAttachmentUploadSchema>;
    rememberSender(event);
    return groupInvocation(() => service.uploadGroupAttachment(parsed));
  });
  ipcMain.handle('oria-engine:groups-attachment-download', (event, input) => {
    const parsed = invalidInput(
      'group attachment download input',
      input,
      groupAttachmentDownloadSchema
    ) as z.infer<typeof groupAttachmentDownloadSchema>;
    rememberSender(event);
    return groupInvocation(() => service.downloadGroupAttachment(parsed));
  });
}
