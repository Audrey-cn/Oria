import { describe, expect, it, vi } from 'vitest';
import { createOriaCoreGroupService } from '../../electron/modules/oria-engine/service-groups';
import { createOriaCoreRuntimeApi } from '../../electron/preload-api/oria-engine';
import { createElectronApi } from '../../electron/preload-api';
import type { IpcRenderer } from 'electron';
import { gateOriaCoreInitialization } from '../../electron/modules/oria-engine/initialization-gate';
import {
  createOriaCoreRuntimeService,
  createInvalidOriaCoreRuntimeService,
} from '../../electron/modules/oria-engine/service';
import { OriaCoreJsonRpcError } from '../../electron/modules/oria-engine/json-rpc-client';
import type {
  OriaCoreGroupApi,
  OriaCoreRuntimeService,
  OriaCoreSupervisorPort,
} from '../../electron/modules/oria-engine/service-types';

const room = { room_id: 'room-1' };
const attempt = { ...room, member_id: 'member-1', task_id: 'task-1', execution_generation: 3 };
const calls = [
  ['groups.capabilities', (s: OriaCoreGroupApi) => s.getGroupCapabilities(), {}],
  [
    'groups.list',
    (s: OriaCoreGroupApi) => s.listGroups({ limit: 7, offset: 0, include_disbanded: false }),
    { limit: 7, offset: 0, include_disbanded: false },
  ],
  [
    'groups.create',
    (s: OriaCoreGroupApi) =>
      s.createGroup({
        ...room,
        name: 'Room',
        members: [
          { member_id: 'm', profile: 'work', handle: 'worker' },
          { member_id: 'm2', profile: 'review', handle: 'reviewer' },
        ],
      }),
    {
      ...room,
      name: 'Room',
      members: [
        { member_id: 'm', profile: 'work', handle: 'worker' },
        { member_id: 'm2', profile: 'review', handle: 'reviewer' },
      ],
    },
  ],
  [
    'groups.state',
    (s: OriaCoreGroupApi) => s.getGroupState({ ...room, include_disbanded: true }),
    { ...room, include_disbanded: true },
  ],
  [
    'groups.log',
    (s: OriaCoreGroupApi) => s.getGroupLog({ ...room, since_seq: 0, limit: 9 }),
    { ...room, since_seq: 0, limit: 9 },
  ],
  [
    'groups.rename',
    (s: OriaCoreGroupApi) => s.renameGroup({ ...room, event_id: 'rename-1', name: 'Renamed' }),
    { ...room, event_id: 'rename-1', name: 'Renamed' },
  ],
  [
    'groups.members.update',
    (s: OriaCoreGroupApi) =>
      s.updateGroupMembers({
        ...room,
        add_members: ['writer', 'writer'],
        remove_members: ['research'],
        lead: null,
        expected_version: 4,
      }),
    {
      ...room,
      add_members: ['writer', 'writer'],
      remove_members: ['research'],
      lead: null,
      expected_version: 4,
    },
  ],
  [
    'groups.context',
    (s: OriaCoreGroupApi) =>
      s.updateGroupContext({
        ...room,
        event_id: 'context-1',
        purpose: '',
        notes: 'Notes',
        routing: 'lead',
        lead_member_id: 'm',
      }),
    {
      ...room,
      event_id: 'context-1',
      purpose: '',
      notes: 'Notes',
      routing: 'lead',
      lead_member_id: 'm',
    },
  ],
  [
    'groups.disband',
    (s: OriaCoreGroupApi) => s.disbandGroup({ ...room, cancel_id: 'cancel-1' }),
    { ...room, cancel_id: 'cancel-1' },
  ],
  [
    'groups.send',
    (s: OriaCoreGroupApi) =>
      s.sendGroupMessage({
        ...room,
        event_id: 'message-1',
        payload: { text: 'hello', thread_id: 'thread-1', attachments: [] },
      }),
    {
      ...room,
      event_id: 'message-1',
      payload: { text: 'hello', thread_id: 'thread-1', attachments: [] },
    },
  ],
  ['groups.stop', (s: OriaCoreGroupApi) => s.stopGroup(room), room],
  ['groups.retry', (s: OriaCoreGroupApi) => s.retryGroupTask(attempt), attempt],
  ['groups.discard', (s: OriaCoreGroupApi) => s.discardGroupTask(attempt), attempt],
  [
    'groups.approve',
    (s: OriaCoreGroupApi) =>
      s.approveGroupTask({ ...attempt, choice: 'deny', request_id: 'request-1' }),
    { ...attempt, choice: 'deny', request_id: 'request-1' },
  ],
  [
    'groups.attachment.upload',
    (s: OriaCoreGroupApi) =>
      s.uploadGroupAttachment({
        ...room,
        upload_id: 'upload-1',
        kind: 'file',
        name: 'note.txt',
        mime: 'text/plain',
        data_base64: 'aGk=',
      }),
    {
      ...room,
      upload_id: 'upload-1',
      kind: 'file',
      name: 'note.txt',
      mime: 'text/plain',
      data_base64: 'aGk=',
    },
  ],
  [
    'groups.attachment.download',
    (s: OriaCoreGroupApi) =>
      s.downloadGroupAttachment({ ...room, event_id: 'message-1', attachment_id: 'attachment-1' }),
    { ...room, event_id: 'message-1', attachment_id: 'attachment-1' },
  ],
] as const;

function setup() {
  const request = vi.fn<OriaCoreSupervisorPort['request']>();
  const service = createOriaCoreGroupService({ supervisor: { request } });
  return { request, service };
}

describe('Oria Core native groups bridge', () => {
  it.each(calls)(
    'forwards %s with exact wire fields and preserves the result',
    async (method, invoke, params) => {
      const { request, service } = setup();
      const receipt = { gateway_receipt: method, nested: { preserved: true } };
      request.mockResolvedValue(receipt);
      expect(await invoke(service)).toBe(receipt);
      expect(request).toHaveBeenCalledExactlyOnceWith(method, params);
    }
  );

  it('leaves list defaults to the gateway and does not add a profile scope', async () => {
    const { request, service } = setup();
    request.mockResolvedValue({ rooms: [], next_offset: null });
    expect(await service.listGroups()).toEqual({ rooms: [], next_offset: null });
    expect(request).toHaveBeenCalledExactlyOnceWith('groups.list', {});
  });

  it('preserves an explicit owner profile separately from roster member profiles', async () => {
    const { request, service } = setup();
    await service.createGroup({
      profile: 'owner',
      room_id: 'room-1',
      name: 'Room',
      members: [
        { member_id: 'a', profile: 'research', handle: 'research' },
        { member_id: 'b', profile: 'writer', handle: 'writer' },
      ],
    });
    expect(request).toHaveBeenCalledExactlyOnceWith('groups.create', {
      profile: 'owner',
      room_id: 'room-1',
      name: 'Room',
      members: [
        { member_id: 'a', profile: 'research', handle: 'research' },
        { member_id: 'b', profile: 'writer', handle: 'writer' },
      ],
    });
  });

  it('preserves omitted context routing and optional cancellation IDs', async () => {
    const { request, service } = setup();
    await service.updateGroupContext({ ...room, event_id: 'ctx', purpose: '', notes: '' });
    await service.sendGroupMessage({
      ...room,
      event_id: 'message-2',
      payload: { text: 'hello', thread_id: 'thread-1' },
    });
    await service.disbandGroup(room);
    expect(request.mock.calls).toEqual([
      ['groups.context', { ...room, event_id: 'ctx', purpose: '', notes: '' }],
      [
        'groups.send',
        { ...room, event_id: 'message-2', payload: { text: 'hello', thread_id: 'thread-1' } },
      ],
      ['groups.disband', room],
    ]);
  });

  it.each(calls)(
    'propagates %s RPC errors without fabricating a receipt',
    async (_method, invoke) => {
      const { request, service } = setup();
      const error = new OriaCoreJsonRpcError(-32000, 'runtime_coordination_required', {
        reason: 'runtime_coordination_required',
      });
      request.mockRejectedValue(error);
      await expect(invoke(service)).rejects.toBe(error);
    }
  );
});

const ipcChannels = {
  'groups.capabilities': 'oria-engine:groups-capabilities',
  'groups.list': 'oria-engine:groups-list',
  'groups.create': 'oria-engine:groups-create',
  'groups.state': 'oria-engine:groups-state',
  'groups.log': 'oria-engine:groups-log',
  'groups.rename': 'oria-engine:groups-rename',
  'groups.members.update': 'oria-core:groups:update-members',
  'groups.context': 'oria-engine:groups-context',
  'groups.disband': 'oria-engine:groups-disband',
  'groups.send': 'oria-engine:groups-send',
  'groups.stop': 'oria-engine:groups-stop',
  'groups.retry': 'oria-engine:groups-retry',
  'groups.discard': 'oria-engine:groups-discard',
  'groups.approve': 'oria-engine:groups-approve',
  'groups.attachment.upload': 'oria-engine:groups-attachment-upload',
  'groups.attachment.download': 'oria-engine:groups-attachment-download',
} as const;

describe('Oria Core groups preload and lifecycle', () => {
  it.each(calls)(
    'routes %s through the typed preload IPC channel',
    async (method, call, params) => {
      const invoke = vi.fn().mockResolvedValue({ receipt: 'unchanged' });
      const api = createOriaCoreRuntimeApi({ invoke } as unknown as IpcRenderer);
      expect(await call(api)).toEqual({ receipt: 'unchanged' });
      const args = method === 'groups.capabilities' ? [] : [params];
      expect(invoke).toHaveBeenCalledExactlyOnceWith(ipcChannels[method], ...args);
    }
  );

  it('exposes the same typed runtime API under oriaCoreRuntime and hermes', async () => {
    const invoke = vi.fn().mockResolvedValue({ rooms: [], next_offset: null });
    const api = createElectronApi({ invoke, on: vi.fn() } as unknown as IpcRenderer);
    expect(api.oriaCoreRuntime).toBe(api.oriaCore);
    await api.oriaCoreRuntime.listGroups();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('oria-engine:groups-list', {});
  });

  it('passes omitted list options as an empty object from preload', async () => {
    const invoke = vi.fn().mockResolvedValue({ rooms: [], next_offset: null });
    const api = createOriaCoreRuntimeApi({ invoke } as unknown as IpcRenderer);
    await api.listGroups();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('oria-engine:groups-list', {});
  });

  it.each(calls)(
    'blocks %s before initialization without contacting the gateway',
    async (_method, call) => {
      const { request, service } = setup();
      let initialized = false;
      const gated = gateOriaCoreInitialization(service as OriaCoreRuntimeService, {
        status: async () => ({ initialized }),
      });
      await expect(call(gated)).rejects.toThrow('ORIA_CORE_INITIALIZATION_REQUIRED');
      expect(request).not.toHaveBeenCalled();
      initialized = true;
      await call(gated);
      expect(request).toHaveBeenCalledOnce();
    }
  );

  it.each(calls)('rejects %s when the runtime is invalid', async (_method, call) => {
    await expect(
      call(createInvalidOriaCoreRuntimeService(new Error('missing runtime')))
    ).rejects.toThrow('Oria Core runtime is invalid');
  });

  it('composes native group calls into the runtime service without a REST sidecar', async () => {
    const { request } = setup();
    request.mockResolvedValue({ rooms: [], next_offset: null });
    const supervisor = {
      request,
      getStatus: () => ({ state: 'ready', version: 'test', commit: 'test' }),
      onStatus: () => () => undefined,
      onGatewayEvent: () => () => undefined,
    } as unknown as OriaCoreSupervisorPort;
    const service = createOriaCoreRuntimeService(supervisor);
    expect(await service.listGroups()).toEqual({ rooms: [], next_offset: null });
    expect(request).toHaveBeenCalledExactlyOnceWith('groups.list', {});
    request.mockClear();
    const snapshot = { room: { room_id: 'room-1', revision: 5 } };
    request.mockResolvedValue(snapshot);
    expect(await service.updateGroupMembers({ ...room, add_members: ['writer'] })).toBe(snapshot);
    expect(request).toHaveBeenCalledExactlyOnceWith('groups.members.update', {
      ...room,
      add_members: ['writer'],
    });
  });
});
