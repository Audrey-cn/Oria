import type { OriaCoreGroupApi, OriaCoreSupervisorPort } from './service-types';

/** Host-scoped native RPCs; defaults and authorization remain gateway-owned. */
export function createOriaCoreGroupService({
  supervisor,
}: {
  supervisor: Pick<OriaCoreSupervisorPort, 'request'>;
}): OriaCoreGroupApi {
  return {
    getGroupCapabilities: () => supervisor.request('groups.capabilities', {}),
    listGroups: (input = {}) => supervisor.request('groups.list', { ...input }),
    createGroup: (input) => supervisor.request('groups.create', { ...input }),
    getGroupState: (input) => supervisor.request('groups.state', { ...input }),
    getGroupLog: (input) => supervisor.request('groups.log', { ...input }),
    renameGroup: (input) => supervisor.request('groups.rename', { ...input }),
    updateGroupMembers: (input) => supervisor.request('groups.members.update', { ...input }),
    updateGroupContext: (input) => supervisor.request('groups.context', { ...input }),
    disbandGroup: (input) => supervisor.request('groups.disband', { ...input }),
    sendGroupMessage: (input) => supervisor.request('groups.send', { ...input }),
    stopGroup: (input) => supervisor.request('groups.stop', { ...input }),
    retryGroupTask: (input) => supervisor.request('groups.retry', { ...input }),
    discardGroupTask: (input) => supervisor.request('groups.discard', { ...input }),
    approveGroupTask: (input) => supervisor.request('groups.approve', { ...input }),
    uploadGroupAttachment: (input) => supervisor.request('groups.attachment.upload', { ...input }),
    downloadGroupAttachment: (input) =>
      supervisor.request('groups.attachment.download', { ...input }),
  };
}
