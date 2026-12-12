import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createOriaCoreRuntimeApi } from '../../electron/preload-api/oria-engine';
import { OriaCoreJsonRpcError } from '../../electron/modules/oria-engine/json-rpc-client';
import type { OriaCoreGroupApi } from '../../electron/modules/oria-engine/service-types';
import { INVOKE_CHANNELS } from '../../electron/shared/ipc-channels';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windowType: 'main' as string | undefined,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    },
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: () =>
      harness.windowType === undefined ? undefined : { type: harness.windowType },
  },
}));

const routes = [
  ['capabilities', 'getGroupCapabilities'],
  ['list', 'listGroups'],
  ['create', 'createGroup'],
  ['state', 'getGroupState'],
  ['log', 'getGroupLog'],
  ['rename', 'renameGroup'],
  ['update-members', 'updateGroupMembers'],
  ['context', 'updateGroupContext'],
  ['disband', 'disbandGroup'],
  ['send', 'sendGroupMessage'],
  ['stop', 'stopGroup'],
  ['retry', 'retryGroupTask'],
  ['discard', 'discardGroupTask'],
  ['approve', 'approveGroupTask'],
  ['attachment-upload', 'uploadGroupAttachment'],
  ['attachment-download', 'downloadGroupAttachment'],
] as const;

const task = {
  profile: null,
  room_id: 'room-1',
  member_id: 'member-1',
  task_id: 'task-1',
  execution_generation: 7,
};
const mutations = [
  [
    'create',
    {
      room_id: 'room-1',
      name: 'Room',
      members: [
        { member_id: 'member-1', profile: 'research', handle: 'research' },
        { member_id: 'member-2', profile: 'writer', handle: 'writer' },
      ],
    },
  ],
  ['rename', { room_id: 'room-1', event_id: 'rename-1', name: 'Renamed' }],
  [
    'update-members',
    {
      room_id: 'room-1',
      add_members: ['writer', 'writer'],
      remove_members: ['research'],
      lead: 'writer',
      expected_version: 4,
    },
  ],
  ['context', { room_id: 'room-1', event_id: 'context-1', purpose: '', notes: '' }],
  ['disband', { room_id: 'room-1', cancel_id: 'cancel-1' }],
  [
    'send',
    { room_id: 'room-1', event_id: 'message-1', payload: { text: 'Hello', thread_id: 'thread-1' } },
  ],
  ['stop', { room_id: 'room-1' }],
  ['retry', task],
  ['discard', task],
  ['approve', { ...task, choice: 'once', request_id: 'request-1' }],
  [
    'attachment-upload',
    {
      room_id: 'room-1',
      upload_id: 'upload-1',
      kind: 'file',
      name: 'note.txt',
      mime: 'text/plain',
      data_base64: 'SGVsbG8=',
    },
  ],
] as const;

const groupChannel = (suffix: string) =>
  suffix === 'update-members' ? 'oria-core:groups:update-members' : `oria-engine:groups-${suffix}`;

describe('Oria Core groups IPC', () => {
  const event = { sender: { id: 41, isDestroyed: () => false } };
  let service: Record<keyof OriaCoreGroupApi, ReturnType<typeof vi.fn>>;
  let rememberSender: ReturnType<typeof vi.fn>;

  function invoke(suffix: string, input?: unknown) {
    const handler = harness.handlers.get(groupChannel(suffix));
    expect(handler, `missing groups-${suffix} handler`).toBeTypeOf('function');
    return handler!(event, input);
  }

  beforeEach(async () => {
    harness.handlers.clear();
    harness.windowType = 'main';
    service = Object.fromEntries(
      routes.map(([, method]) => [method, vi.fn(async () => ({ method }))])
    ) as typeof service;
    rememberSender = vi.fn(() => event.sender.id);
    const { registerOriaCoreGroupHandlers } =
      await import('../../electron/modules/oria-engine/ipc-group-handlers');
    registerOriaCoreGroupHandlers({
      service: service as unknown as OriaCoreGroupApi,
      rememberSender,
      readForOwner: (source, read) => read(rememberSender(source)),
    });
  });

  it('registers all group routes with the fixed preload arities', () => {
    expect([...harness.handlers.keys()].sort()).toEqual(
      routes.map(([suffix]) => groupChannel(suffix)).sort()
    );
    for (const [suffix] of routes) {
      expect(INVOKE_CHANNELS[groupChannel(suffix) as keyof typeof INVOKE_CHANNELS]).toEqual({
        type: 'invoke',
        preloadParamCount: suffix === 'capabilities' ? 0 : 1,
      });
    }
  });

  it.each(mutations)('requires the main window before validating groups-%s', (suffix, input) => {
    for (const windowType of ['thread', 'quick', undefined]) {
      harness.windowType = windowType;
      expect(() => invoke(suffix, input)).toThrow('Main window');
      expect(() => invoke(suffix, { invalid: true })).toThrow('Main window');
    }
    expect(rememberSender).not.toHaveBeenCalled();
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it('allows reads from another window, remembers its owner and defaults list input', async () => {
    harness.windowType = 'thread';
    const reads = [
      ['capabilities', undefined, 'getGroupCapabilities'],
      ['list', undefined, 'listGroups'],
      ['state', { room_id: 'room-1', profile: null }, 'getGroupState'],
      ['log', { room_id: 'room-1', since_seq: 0, limit: 500 }, 'getGroupLog'],
      [
        'attachment-download',
        { room_id: 'room-1', event_id: 'message-1', attachment_id: `att_${'a'.repeat(32)}` },
        'downloadGroupAttachment',
      ],
    ] as const;
    for (const [suffix, input, method] of reads) {
      await expect(invoke(suffix, input)).resolves.toEqual({ method });
    }
    expect(service.getGroupCapabilities).toHaveBeenCalledWith();
    expect(service.listGroups).toHaveBeenCalledWith({});
    expect(service.getGroupState).toHaveBeenCalledWith({ room_id: 'room-1', profile: null });
    expect(service.getGroupLog).toHaveBeenCalledWith({
      room_id: 'room-1',
      since_seq: 0,
      limit: 500,
    });
    expect(service.downloadGroupAttachment).toHaveBeenCalledWith({
      room_id: 'room-1',
      event_id: 'message-1',
      attachment_id: `att_${'a'.repeat(32)}`,
    });
    expect(rememberSender).toHaveBeenCalledTimes(5);
    expect(rememberSender).toHaveBeenCalledWith(event);
  });

  it.each(mutations)(
    'dispatches valid groups-%s without an ownerId argument',
    async (suffix, input) => {
      const method = routes.find(([route]) => route === suffix)![1];
      await expect(invoke(suffix, input)).resolves.toEqual({ method });
      expect(service[method]).toHaveBeenCalledExactlyOnceWith(input);
      expect(rememberSender).toHaveBeenCalledExactlyOnceWith(event);
    }
  );

  it('rejects malformed and unknown request fields before dispatch', () => {
    const invalidRequests = [
      ['capabilities', {}],
      ['list', { limit: 0 }],
      ['list', { limit: 501 }],
      ['list', { offset: -1 }],
      ['list', { profile: 4 }],
      ['state', { room_id: '' }],
      ['state', { roomId: 'room-1' }],
      ['log', { room_id: 'room-1', since_seq: 0.5 }],
      ['create', { room_id: 'room-1', name: 'Room', members: [{}], authority_gateway_id: 'spoof' }],
      [
        'create',
        { room_id: 'room-1', name: 'Room', members: [{ profile: 'research', handle: 'research' }] },
      ],
      [
        'create',
        {
          room_id: 'room-1',
          name: 'Room',
          members: [
            { member_id: 'member-1', profile: 'research', handle: 'research', metadata: {} },
          ],
        },
      ],
      ['rename', { room_id: 'room-1', event_id: 'rename-1', name: ' ' }],
      ['update-members', { room_id: '' }],
      ['update-members', { room_id: 'room-1', add_members: 'writer' }],
      ['update-members', { room_id: 'room-1', add_members: [''] }],
      ['update-members', { room_id: 'room-1', add_members: ['../writer'] }],
      ['update-members', { room_id: 'room-1', remove_members: [null] }],
      ['update-members', { room_id: 'room-1', lead: 3 }],
      ['update-members', { room_id: 'room-1', lead: '' }],
      ['update-members', { room_id: 'room-1', expected_version: -1 }],
      ['update-members', { room_id: 'room-1', expected_version: 1.5 }],
      ['update-members', { room_id: 'room-1', expected_version: true }],
      ['update-members', { room_id: 'room-1', expected_version: '4' }],
      ['update-members', { room_id: 'room-1', members: ['writer'] }],
      [
        'context',
        { room_id: 'room-1', event_id: 'context-1', purpose: '', notes: '', routing: 'auto' },
      ],
      ['disband', { room_id: 'room-1', cancel_id: 4 }],
      ['send', { room_id: 'room-1', payload: { text: 'Hello', thread_id: 'thread-1' } }],
      ['send', { room_id: 'room-1', event_id: 'message-1', payload: [] }],
      ['send', { room_id: 'room-1', event_id: 'message-1', payload: { text: 'Hello' } }],
      [
        'send',
        {
          room_id: 'room-1',
          event_id: 'message-1',
          payload: { text: undefined, thread_id: 'thread-1' },
        },
      ],
      [
        'send',
        {
          room_id: 'room-1',
          event_id: 'message-1',
          payload: { text: 'Hello', thread_id: 'thread-1', actor: 'spoof' },
        },
      ],
      [
        'send',
        {
          room_id: 'room-1',
          event_id: 'message-1',
          payload: {
            text: '',
            thread_id: 'thread-1',
            attachments: [
              {
                attachment_id: `att_${'a'.repeat(32)}`,
                kind: 'file',
                name: 'note.txt',
                size: 4,
                mime: 'text/plain',
                sha256: 'receipt-only',
              },
            ],
          },
        },
      ],
      ['stop', { room_id: 'room-1', force: true }],
      ['approve', { ...task, choice: 'always', request_id: 'request-1' }],
      ['approve', { ...task, choice: 'once', request_id: '' }],
      [
        'attachment-upload',
        {
          room_id: 'room-1',
          upload_id: 'upload-1',
          kind: 'audio',
          name: 'a.wav',
          mime: 'audio/wav',
          data_base64: '',
        },
      ],
      ['attachment-download', { room_id: 'room-1', event_id: 'message-1' }],
    ] as const;
    for (const [suffix, input] of invalidRequests) {
      expect(() => invoke(suffix, input), suffix).toThrow('Invalid Oria Core');
    }
    expect(rememberSender).not.toHaveBeenCalled();
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  });

  it.each(['retry', 'discard', 'approve'])(
    'requires every attempt fence for groups-%s',
    (suffix) => {
      const input =
        suffix === 'approve' ? { ...task, choice: 'deny', request_id: 'request-1' } : task;
      for (const field of ['member_id', 'task_id', 'execution_generation']) {
        const missing = { ...input } as Record<string, unknown>;
        delete missing[field];
        expect(() => invoke(suffix, missing)).toThrow('Invalid Oria Core');
      }
      for (const generation of [0, -1, 1.5, true, '7']) {
        expect(() => invoke(suffix, { ...input, execution_generation: generation })).toThrow(
          'Invalid Oria Core'
        );
      }
      expect(rememberSender).not.toHaveBeenCalled();
    }
  );

  it('preserves the native send manifest and original client event identity', async () => {
    const payload = {
      text: 'Hello',
      thread_id: 'thread-1',
      attachments: [
        {
          attachment_id: `att_${'a'.repeat(32)}`,
          kind: 'file',
          name: 'note.txt',
          size: 4,
          mime: 'text/plain',
        },
      ],
    };
    await invoke('send', {
      profile: 'research',
      room_id: 'room-1',
      event_id: 'message-1',
      payload,
    });
    expect(service.sendGroupMessage).toHaveBeenCalledWith({
      profile: 'research',
      room_id: 'room-1',
      event_id: 'message-1',
      payload,
    });
  });

  it('passes open legacy roster rows and opaque event payloads through on reads', async () => {
    const state = {
      room: {
        room_id: 'room-1',
        name: 'Room',
        members: [{ profile: null, metadata: { seats: [1, 2] } }],
        authority_gateway_id: 'gateway-1',
        authority_epoch: 3,
        revision: 4,
        created_at: 1000.5,
        updated_at: 1001.5,
      },
    };
    const log = {
      events: [
        {
          room_id: 'room-1',
          seq: 4,
          event_id: 'event-1',
          kind: 'message.member',
          actor: { kind: 'member', id: 'member-1' },
          authority_epoch: 3,
          created_at: 1001.5,
          payload: { future_gateway_field: { nested: [null, false, { key: 'value' }] } },
        },
      ],
      cursor: 4,
      latest_seq: 4,
      has_more: false,
      authority: { gateway_id: 'gateway-1', epoch: 3 },
    };
    service.getGroupState.mockResolvedValueOnce(state);
    service.getGroupLog.mockResolvedValueOnce(log);
    await expect(invoke('state', { room_id: 'room-1' })).resolves.toBe(state);
    await expect(invoke('log', { room_id: 'room-1' })).resolves.toBe(log);
  });

  it('keeps a preparation retry display list as the exact member fence', async () => {
    const input = {
      ...task,
      member_id: 'research, writer',
      task_id: 'prepare:room-1',
      execution_generation: 1,
    };
    await invoke('retry', input);
    expect(service.retryGroupTask).toHaveBeenCalledExactlyOnceWith(input);
  });

  it('does not normalize a stale task fence into another valid attempt', async () => {
    const input = { ...task, task_id: 'task-1 ', member_id: 'member-1 ' };
    await invoke('discard', input);
    expect(service.discardGroupTask).toHaveBeenCalledExactlyOnceWith(input);
  });

  it('preserves nullable context and cancellation options', async () => {
    const context = {
      room_id: 'room-1',
      event_id: 'context-1',
      purpose: '',
      notes: '',
      routing: null,
      lead_member_id: null,
    };
    await invoke('context', context);
    await invoke('stop', { room_id: 'room-1', cancel_id: null });
    await invoke('disband', { room_id: 'room-1', cancel_id: '' });
    expect(service.updateGroupContext).toHaveBeenCalledWith(context);
    expect(service.stopGroup).toHaveBeenCalledWith({ room_id: 'room-1', cancel_id: null });
    expect(service.disbandGroup).toHaveBeenCalledWith({ room_id: 'room-1', cancel_id: '' });
  });

  it('preserves omitted member options separately from explicit null lead and version zero', async () => {
    await invoke('update-members', { room_id: 'room-1' });
    await invoke('update-members', {
      room_id: 'room-1',
      add_members: [],
      remove_members: [],
      lead: null,
      expected_version: 0,
    });
    expect(service.updateGroupMembers.mock.calls).toEqual([
      [{ room_id: 'room-1' }],
      [{ room_id: 'room-1', add_members: [], remove_members: [], lead: null, expected_version: 0 }],
    ]);
  });

  it('preserves member version conflicts through the preload serialization boundary', async () => {
    service.updateGroupMembers.mockRejectedValueOnce(
      new OriaCoreJsonRpcError(4001, 'version_conflict', {
        reason: 'version_conflict',
        field: 'expected_version',
        detail: 'expected version 4; current version is 5',
        revision: 5,
      })
    );
    const api = createOriaCoreRuntimeApi({
      invoke: async (channel: string, input: unknown) =>
        JSON.parse(JSON.stringify(await harness.handlers.get(channel)!(event, input))),
    } as never);
    await expect(
      api.updateGroupMembers({
        room_id: 'room-1',
        remove_members: ['research'],
        expected_version: 4,
      })
    ).rejects.toMatchObject({
      code: 4001,
      message: 'version_conflict',
      data: {
        reason: 'version_conflict',
        field: 'expected_version',
        detail: 'expected version 4; current version is 5',
        revision: 5,
      },
    });
  });

  it.each(routes)(
    'preserves groups-%s RPC refusal fields across Electron serialization',
    async (suffix, method) => {
      service[method].mockRejectedValueOnce(
        new OriaCoreJsonRpcError(4001, 'stale_generation', {
          reason: 'stale_generation',
          execution_generation: 9,
        })
      );
      const readInputs: Record<string, unknown> = {
        capabilities: undefined,
        list: {},
        state: { room_id: 'room-1' },
        log: { room_id: 'room-1' },
        'attachment-download': {
          room_id: 'room-1',
          event_id: 'message-1',
          attachment_id: `att_${'a'.repeat(32)}`,
        },
      };
      const input = mutations.find(([route]) => route === suffix)?.[1] ?? readInputs[suffix];
      // Electron clones successful IPC values and exposes only a thrown Error's message.
      const api = createOriaCoreRuntimeApi({
        invoke: async (channel: string, value: unknown) => {
          const handler = harness.handlers.get(channel)!;
          try {
            return JSON.parse(JSON.stringify(await handler(event, value)));
          } catch (error) {
            throw new Error(error instanceof Error ? error.message : String(error));
          }
        },
      } as never);
      const call = api[method] as (value: unknown) => Promise<unknown>;
      await expect(call(input)).rejects.toMatchObject({
        message: 'stale_generation',
        code: 4001,
        data: { reason: 'stale_generation', execution_generation: 9 },
      });
    }
  );
});
