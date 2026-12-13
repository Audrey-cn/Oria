import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBotGroups } from '../../src/modules/bot-shell/hooks/useBotGroups';
import {
  createGroupGoal,
  readGroupGoal,
  saveGroupGoal,
} from '../../src/modules/bot-shell/model/groupGoalState';
import type {
  BotGroupEvent,
  BotGroupRoom,
  BotGroupState,
} from '../../src/modules/bot-shell/model/groupTypes';
import type {
  PublicOriaCoreGroupApi,
  PublicOriaCoreGroupLogResult,
} from '../../src/types/electron-api-oria-core';

const room = (id: string, name = id): BotGroupRoom => ({
  room_id: id,
  name,
  members: [],
  authority_gateway_id: 'gateway',
  authority_epoch: 1,
  revision: 1,
  created_at: 1,
  updated_at: 1,
});
const state = (id: string, working = false): BotGroupState => ({
  room: room(id),
  context: { purpose: '', notes: '', routing: 'lead', lead_member_id: 'm1' },
  driver_status: {
    running: true,
    working,
    blocked: false,
    counts: {},
    pending_actions: [],
    peer_routes: [],
  },
});
const event = (seq: number, id = `e${seq}`, roomId = 'a'): BotGroupEvent => ({
  room_id: roomId,
  seq,
  event_id: id,
  kind: 'message.user',
  actor: { kind: 'user', id: 'local' },
  payload: { text: `message ${seq}`, thread_id: 'thread' },
  created_at: seq,
});
// A stalled attempt includes its human trigger and the gateway's final settle.
const stalledAttempt = (seq: number, kind = 'turn.settled'): BotGroupEvent[] => [
  event(seq, `discussion-${seq}`),
  {
    ...event(seq + 1),
    kind,
    payload: {
      discussion_event_id: `discussion-${seq}`,
      turn_id: `turn-${seq}`,
      ...(kind === 'turn.failed' ? { error: 'Repeated timeout' } : {}),
    },
  },
  {
    ...event(seq + 2),
    kind: 'room.activity',
    payload: { discussion_event_id: `discussion-${seq}`, status: 'settled' },
  },
];
const log = (
  events: BotGroupEvent[] = [],
  cursor = 0,
  hasMore = false
): PublicOriaCoreGroupLogResult => ({
  events,
  cursor,
  latest_seq: cursor,
  has_more: hasMore,
  authority: { gateway_id: 'gateway', epoch: 1 },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
let api: ReturnType<typeof makeApi>;
function makeApi() {
  return {
    listGroups: vi.fn<PublicOriaCoreGroupApi['listGroups']>(async () => ({
      rooms: [room('a'), room('b')],
    })),
    getGroupState: vi.fn<PublicOriaCoreGroupApi['getGroupState']>(async ({ room_id }) =>
      state(room_id)
    ),
    getGroupLog: vi.fn<PublicOriaCoreGroupApi['getGroupLog']>(async () => log()),
    createGroup: vi.fn<PublicOriaCoreGroupApi['createGroup']>(
      async ({ room_id, name, members }) => ({
        room: { ...room(room_id, name), members },
      })
    ),
    updateGroupContext: vi.fn<PublicOriaCoreGroupApi['updateGroupContext']>(async (input) => ({
      context: {
        purpose: input.purpose,
        notes: input.notes,
        routing: input.routing ?? 'lead',
        lead_member_id: input.lead_member_id ?? '',
      },
      event: event(1, input.event_id, input.room_id),
    })),
    sendGroupMessage: vi.fn<PublicOriaCoreGroupApi['sendGroupMessage']>(async (input) => ({
      event: event(1, input.event_id, input.room_id),
      accepted: true,
      driver_started: true,
    })),
    stopGroup: vi.fn<PublicOriaCoreGroupApi['stopGroup']>(async () => ({ cancelled: 1 })),
    retryGroupTask: vi.fn<PublicOriaCoreGroupApi['retryGroupTask']>(async (input) => ({
      retried: true,
      task: { ...input, thread_id: 't', turn_id: 'turn', status: 'queued', cancel_generation: 0 },
    })),
    discardGroupTask: vi.fn<PublicOriaCoreGroupApi['discardGroupTask']>(async (input) => ({
      discarded: true,
      task: {
        ...input,
        thread_id: 't',
        turn_id: 'turn',
        status: 'cancelled',
        cancel_generation: 0,
      },
    })),
    approveGroupTask: vi.fn<PublicOriaCoreGroupApi['approveGroupTask']>(async () => ({
      approved: true,
      result: {},
    })),
    renameGroup: vi.fn<PublicOriaCoreGroupApi['renameGroup']>(async ({ room_id, name }) => ({
      room: room(room_id, name),
    })),
    disbandGroup: vi.fn<PublicOriaCoreGroupApi['disbandGroup']>(async ({ room_id }) => ({
      tombstone: { room_id, disbanded_at: 10, idempotent: false },
    })),
  };
}
const members = [
  { member_id: 'm1', profile: 'alpha', handle: 'alpha' },
  { member_id: 'm2', profile: 'beta', handle: 'beta' },
];
beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  sessionStorage.clear();
  api = makeApi();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCoreRuntime: api },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('hosted Bot groups', () => {
  it('avoids replacing the startup list on initial focus, then resyncs on return', async () => {
    renderHook(() => useBotGroups());
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    expect(api.listGroups).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    expect(api.listGroups).toHaveBeenCalledTimes(2);
  });

  it('compares stage changes to the start of a user send, including edits during its pending receipt', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    const stageId = result.current.goalController.goal!.stages[0].id;
    act(() => result.current.goalController.setStageStatus(stageId, 'in_progress'));
    await act(async () => result.current.sendMessage('Continue'));
    const sourceId = api.sendGroupMessage.mock.calls[0][0].event_id;
    history = [
      event(1, sourceId),
      {
        ...event(2),
        kind: 'turn.settled',
        payload: { discussion_event_id: sourceId },
      },
      {
        ...event(3),
        kind: 'room.activity',
        payload: { discussion_event_id: sourceId, status: 'settled' },
      },
    ];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);

    const receipt = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['sendGroupMessage']>>>();
    api.sendGroupMessage.mockReturnValueOnce(receipt.promise);
    let sent!: Promise<boolean>;
    act(() => {
      sent = result.current.sendMessage('Try again');
    });
    act(() => result.current.goalController.setStageStatus(stageId, 'blocked'));
    const nextSource = api.sendGroupMessage.mock.calls[1][0].event_id;
    await act(async () =>
      receipt.resolve({ event: event(4, nextSource), accepted: true, driver_started: true })
    );
    await act(async () => {
      await sent;
    });
    history.push(
      event(4, nextSource),
      {
        ...event(5),
        kind: 'turn.settled',
        payload: { discussion_event_id: nextSource },
      },
      {
        ...event(6),
        kind: 'room.activity',
        payload: { discussion_event_id: nextSource, status: 'settled' },
      }
    );
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
  });
  it('migrates a cursorless goal without skipping a discussion that was open at its last edit', async () => {
    const legacy = createGroupGoal('a', { title: 'Ship', stages: [{ title: 'Build' }] }, 10000);
    saveGroupGoal({ ...legacy, logProgress: undefined, updatedAt: 20000 });
    const history: BotGroupEvent[] = [
      { ...event(1, 'open-discussion'), created_at: 15 },
      {
        ...event(2),
        created_at: 25,
        kind: 'turn.failed',
        payload: { discussion_event_id: 'open-discussion' },
      },
      {
        ...event(3),
        created_at: 26,
        kind: 'room.activity',
        payload: { discussion_event_id: 'open-discussion', status: 'settled' },
      },
    ];
    api.getGroupLog.mockResolvedValue(log(history, 3));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);
  });
  it('does not interpret uncorrelated member terminals as separate user attempts', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    history = [
      { ...event(1), kind: 'turn.failed' },
      { ...event(2), kind: 'turn.failed' },
    ];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
  });
  it('cycles the newest stage status and does not edit a goal replaced in another window', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    const external = readGroupGoal('a')!;
    saveGroupGoal({
      ...external,
      stages: external.stages.map((stage) => ({ ...stage, status: 'in_progress' })),
    });
    act(() => result.current.goalController.cycleStageStatus(external.stages[0].id));
    expect(readGroupGoal('a')!.stages[0].status).toBe('done');
    const previous = readGroupGoal('a')!;
    saveGroupGoal(createGroupGoal('a', { title: 'New goal' }), previous);
    act(() => result.current.goalController.addStage('Stale edit'));
    expect(result.current.goalController.conflict).toBe(true);
    expect(result.current.goalController.goal).toMatchObject({ title: 'New goal', stages: [] });
  });

  it('does not count repeated replies as fresh content or uncommitted messages as progress', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const seq = attempt * 4 + 1;
      const id = `discussion-${attempt}`;
      history.push(
        event(seq, id),
        {
          ...event(seq + 1, `reply-${attempt}`),
          kind: 'message.member',
          payload: {
            discussion_event_id: id,
            text:
              attempt === 2 ? 'An orphan reply with no settlement.' : 'Build: verified the API.',
          },
        },
        {
          ...event(seq + 2),
          kind: 'turn.settled',
          payload: {
            discussion_event_id: id,
            ...(attempt === 2 ? {} : { message_event_id: `reply-${attempt}` }),
          },
        },
        {
          ...event(seq + 3),
          kind: 'room.activity',
          payload: { discussion_event_id: id, status: 'settled' },
        }
      );
      await act(async () => result.current.refresh());
      expect(result.current.goalController.goal!.stagnationCount).toBe(attempt);
    }
    expect(result.current.goalController.goal!.status).toBe('stagnated');
  });

  it('evaluates a discussion at its final settle, never once per member or pass turn', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    const failedTurn = (seq: number, discussion: string): BotGroupEvent => ({
      ...event(seq),
      kind: 'turn.failed',
      payload: { discussion_event_id: discussion, turn_id: `turn-${seq}`, error: 'Timeout' },
    });
    const finished = (seq: number, discussion: string): BotGroupEvent => ({
      ...event(seq),
      kind: 'room.activity',
      payload: { discussion_event_id: discussion, status: 'settled' },
    });
    history = [
      event(1, 'discussion-1'),
      failedTurn(2, 'discussion-1'),
      failedTurn(3, 'discussion-1'),
    ];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    history.push(finished(4, 'discussion-1'));
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal).toMatchObject({
      status: 'active',
      stagnationCount: 1,
    });
    history.push(
      event(5, 'pass-discussion'),
      {
        ...event(6),
        kind: 'turn.settled',
        payload: { discussion_event_id: 'pass-discussion', passed: true },
      },
      finished(7, 'pass-discussion')
    );
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);
    history.push(
      event(8, 'discussion-2'),
      failedTurn(9, 'discussion-2'),
      finished(10, 'discussion-2')
    );
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal).toMatchObject({
      status: 'stagnated',
      stagnationCount: 2,
    });
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(2);
  });

  it('recognizes committed new assistant content and stage changes within an entire attempt', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    history = [
      event(1, 'discussion-1'),
      {
        ...event(2, 'reply'),
        kind: 'message.member',
        payload: {
          discussion_event_id: 'discussion-1',
          text: 'Build: verified the prototype API.',
        },
      },
      {
        ...event(3),
        kind: 'turn.settled',
        payload: { discussion_event_id: 'discussion-1', message_event_id: 'reply', passed: false },
      },
      {
        ...event(4),
        kind: 'turn.settled',
        payload: { discussion_event_id: 'discussion-1', passed: true },
      },
      {
        ...event(5),
        kind: 'room.activity',
        payload: { discussion_event_id: 'discussion-1', status: 'settled' },
      },
    ];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    history.push(event(6, 'discussion-2'), {
      ...event(7),
      kind: 'turn.started',
      payload: { discussion_event_id: 'discussion-2', turn_id: 'build' },
    });
    await act(async () => result.current.refresh());
    act(() =>
      result.current.goalController.setStageStatus(
        result.current.goalController.goal!.stages[0].id,
        'blocked'
      )
    );
    history.push(
      {
        ...event(8),
        kind: 'turn.settled',
        payload: { discussion_event_id: 'discussion-2', turn_id: 'build' },
      },
      {
        ...event(9),
        kind: 'room.activity',
        payload: { discussion_event_id: 'discussion-2', status: 'settled' },
      }
    );
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
  });

  it('consumes attempts completed while unmounted once and preserves the goal boundary on remount', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const first = renderHook(() => useBotGroups());
    await settle();
    act(() => first.result.current.selectGroup('a'));
    await settle();
    act(() =>
      first.result.current.goalController.createGoal({
        title: 'Ship',
        stages: [{ title: 'Build' }],
      })
    );
    history = [event(1, 'discussion-1')];
    await act(async () => first.result.current.refresh());
    first.unmount();
    history.push(
      { ...event(2), kind: 'turn.failed', payload: { discussion_event_id: 'discussion-1' } },
      {
        ...event(3),
        kind: 'room.activity',
        payload: { discussion_event_id: 'discussion-1', status: 'settled' },
      },
      event(4, 'discussion-2'),
      { ...event(5), kind: 'turn.failed', payload: { discussion_event_id: 'discussion-2' } },
      {
        ...event(6),
        kind: 'room.activity',
        payload: { discussion_event_id: 'discussion-2', status: 'settled' },
      }
    );
    const restored = renderHook(() => useBotGroups());
    await settle();
    act(() => restored.result.current.selectGroup('a'));
    await settle();
    expect(restored.result.current.goalController.goal).toMatchObject({
      status: 'stagnated',
      stagnationCount: 2,
    });
    expect(readGroupGoal('a')?.logProgress).toMatchObject({
      lastConsumedSeq: 6,
      lastAttemptId: 'discussion-2',
    });
    restored.unmount();
    const again = renderHook(() => useBotGroups());
    await settle();
    act(() => again.result.current.selectGroup('a'));
    await settle();
    expect(again.result.current.goalController.goal!.stagnationCount).toBe(2);
  });

  it('refreshes cached goals on storage events and reapplies edits to the latest version', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    saveGroupGoal({ ...readGroupGoal('a')!, title: 'Updated elsewhere' });
    act(() =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'new-cc-bot-group-goals:v1' }))
    );
    expect(result.current.goalController.goal!.title).toBe('Updated elsewhere');
    saveGroupGoal({ ...readGroupGoal('a')!, criteria: ['External criterion'] });
    act(() => result.current.goalController.addStage('Verify', 'beta'));
    expect(readGroupGoal('a')).toMatchObject({
      title: 'Updated elsewhere',
      criteria: ['External criterion'],
    });
    expect(readGroupGoal('a')!.stages.map((stage) => stage.title)).toEqual(['Build', 'Verify']);
    expect(readGroupGoal('a')!.version).toBe(4);
    act(() => result.current.goalController.setCriteria(['  Smoke test passes ', '']));
    expect(readGroupGoal('a')!.criteria).toEqual(['Smoke test passes']);
    // localStorage cannot atomically lock two renderers between read and set.
    // An equal-version replacement must still surface the lost-update conflict.
    const concurrent = JSON.parse(localStorage.getItem('new-cc-bot-group-goals:v1')!);
    concurrent.a.criteria = ['Concurrent window criterion'];
    localStorage.setItem('new-cc-bot-group-goals:v1', JSON.stringify(concurrent));
    act(() =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'new-cc-bot-group-goals:v1' }))
    );
    expect(result.current.goalController.conflict).toBe(true);
    expect(result.current.goalController.goal!.criteria).toEqual(['Concurrent window criterion']);
  });

  it('updates membership with the latest room revision and reloads the roster and state', async () => {
    let updated = false;
    const revised = { ...room('a', 'Team'), revision: 4, members };
    api.getGroupState.mockImplementation(async ({ room_id }) => ({
      ...state(room_id),
      room: room_id === 'a' ? { ...revised, revision: updated ? 5 : 4 } : room(room_id),
    }));
    const updateGroupMembers = vi.fn(async () => {
      updated = true;
      return {};
    });
    Object.assign(api, { updateGroupMembers });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    const listCalls = api.listGroups.mock.calls.length;
    await act(async () => {
      expect(
        await result.current.updateGroupMembers('a', {
          add_members: ['gamma'],
          remove_members: ['beta'],
          lead: 'm1',
        })
      ).toBe(true);
    });
    expect(updateGroupMembers).toHaveBeenCalledWith({
      room_id: 'a',
      add_members: ['gamma'],
      remove_members: ['beta'],
      lead: 'm1',
      expected_version: 4,
    });
    expect(api.listGroups.mock.calls.length).toBe(listCalls + 1);
    expect(result.current.state?.room.revision).toBe(5);
    expect(result.current.error).toBeNull();
  });

  it('reports unsupported membership updates and RPC failures without changing the room', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    await act(async () => {
      expect(await result.current.updateGroupMembers('a', { lead: null })).toBe(false);
    });
    expect(result.current.error).toMatch(/member|成员/i);
    Object.assign(api, {
      updateGroupMembers: vi.fn().mockRejectedValue(new Error('version conflict')),
    });
    await act(async () => {
      expect(await result.current.updateGroupMembers('a', { remove_members: ['beta'] })).toBe(
        false
      );
    });
    expect(result.current.error).toContain('version conflict');
    expect(result.current.state?.room.revision).toBe(1);
  });

  it('keeps a membership request fenced to its room when the selection changes', async () => {
    const pending = deferred<unknown>();
    const updateGroupMembers = vi.fn(() => pending.promise);
    Object.assign(api, { updateGroupMembers });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    let update!: Promise<boolean>;
    act(() => {
      update = result.current.updateGroupMembers('a', { lead: null });
    });
    await act(async () => {
      expect(await result.current.updateGroupMembers('a', { lead: 'm2' })).toBe(false);
    });
    act(() => result.current.selectGroup('b'));
    await settle();
    await act(async () => {
      pending.resolve({ room: { ...room('a', 'Updated'), revision: 9 } });
      expect(await update).toBe(true);
    });
    expect(updateGroupMembers).toHaveBeenCalledTimes(1);
    expect(result.current.activeGroupId).toBe('b');
    expect(result.current.state?.room.room_id).toBe('b');
    expect(result.current.groups.find((entry) => entry.room_id === 'a')?.revision).toBe(9);
  });

  it('keeps room goals isolated, persists edits and exposes localized contextual prompts', async () => {
    api.listGroups.mockResolvedValue({ rooms: [{ ...room('a', 'Release'), members }, room('b')] });
    const { result, unmount } = renderHook(() => useBotGroups());
    await settle();
    expect(result.current.goalController.goal).toBeNull();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() => {
      result.current.goalController.createGoal({ title: 'Ship release', criteria: ['Tests pass'] });
      result.current.goalController.addStage('Implement', 'alpha');
      result.current.goalController.addStage('Verify', 'beta');
    });
    const stages = result.current.goalController.goal!.stages;
    expect(stages.map((stage) => stage.title)).toEqual(['Implement', 'Verify']);
    expect(result.current.goalController.buildGoalGrillPrompt('en')).toContain('Ship release');
    expect(result.current.goalController.buildGoalGrillPrompt('zh')).toContain('alpha');
    act(() => result.current.goalController.cycleStageStatus(stages[0].id));
    expect(result.current.goalController.goal!.stages[0].status).toBe('in_progress');
    act(() => result.current.goalController.setStageStatus(stages[0].id, 'done', 'Validated'));
    act(() => result.current.selectGroup('b'));
    await settle();
    expect(result.current.goalController.goal).toBeNull();
    act(() => result.current.goalController.createGoal({ title: 'Other room' }));
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.goalController.goal!.stages[0].note).toBe('Validated');
    act(() => result.current.goalController.removeStage(stages[1].id));
    expect(result.current.goalController.goal!.status).toBe('completed');
    unmount();
    const restored = renderHook(() => useBotGroups());
    await settle();
    act(() => restored.result.current.selectGroup('a'));
    await settle();
    expect(restored.result.current.goalController.goal!.title).toBe('Ship release');
    act(() => restored.result.current.goalController.clearGoal());
    expect(restored.result.current.goalController.goal).toBeNull();
    act(() => restored.result.current.selectGroup('b'));
    await settle();
    expect(restored.result.current.goalController.goal!.title).toBe('Other room');
  });

  it('counts each complete attempt once, resets on progress and fences pre-goal failures', async () => {
    let history: BotGroupEvent[] = stalledAttempt(1, 'turn.failed');
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({
        title: 'Ship',
        stages: [{ title: 'Build' }, { title: 'Verify' }],
      })
    );
    const stageId = result.current.goalController.goal!.stages[0].id;
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    history = [...history, ...stalledAttempt(4)];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);
    history = [...history, ...stalledAttempt(7, 'turn.failed')];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.status).toBe('stagnated');
    expect(result.current.goalController.goal!.stagnationReason).toEqual({
      code: 'attempts_without_progress',
      params: { count: 2, latestResult: 'Repeated timeout' },
    });
    expect(result.current.goalController.buildStrategyPivotPrompt('en')).toContain('Ship');
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(2);
    act(() => result.current.goalController.dismissStagnation());
    expect(result.current.goalController.goal).toMatchObject({
      status: 'active',
      stagnationCount: 0,
    });
    history = [
      ...history,
      event(10, 'progress-discussion'),
      {
        ...event(11),
        kind: 'turn.started',
        payload: { discussion_event_id: 'progress-discussion', turn_id: 'progress-turn' },
      },
    ];
    await act(async () => result.current.refresh());
    act(() => result.current.goalController.setStageStatus(stageId, 'in_progress'));
    history = [
      ...history,
      {
        ...event(12),
        kind: 'turn.settled',
        payload: { discussion_event_id: 'progress-discussion', turn_id: 'progress-turn' },
      },
      {
        ...event(13),
        kind: 'room.activity',
        payload: { discussion_event_id: 'progress-discussion', status: 'settled' },
      },
    ];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal).toMatchObject({
      status: 'active',
      stagnationCount: 0,
    });
    history = [...history, ...stalledAttempt(14), ...stalledAttempt(17)];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.status).toBe('stagnated');
    // An unchanged in-progress stage and a note edit are not progress.
    act(() => result.current.goalController.setStageStatus(stageId, 'in_progress', 'Still trying'));
    expect(result.current.goalController.goal!.status).toBe('stagnated');
    act(() => result.current.goalController.setStageStatus(stageId, 'done'));
    const lastId = result.current.goalController.goal!.stages[1].id;
    act(() => result.current.goalController.setStageStatus(lastId, 'done'));
    history = [...history, ...stalledAttempt(20, 'turn.failed')];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal).toMatchObject({
      status: 'completed',
      stagnationCount: 0,
    });
  });

  it('ignores cancelled turns, prevents stale goal edits, and fences old runs from replacement goals', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    expect(() => result.current.goalController.createGoal({ title: 'No room' })).toThrow();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Original', stages: [{ title: 'Build' }] })
    );
    const staleController = result.current.goalController;
    history = [
      event(1, 'old-discussion'),
      {
        ...event(2),
        kind: 'turn.started',
        payload: { discussion_event_id: 'old-discussion', turn_id: 'old-turn' },
      },
    ];
    await act(async () => result.current.refresh());
    act(() =>
      result.current.goalController.createGoal({
        title: 'Replacement',
        stages: [{ title: 'Review' }],
      })
    );
    history = [
      ...history,
      {
        ...event(3),
        kind: 'turn.failed',
        payload: { discussion_event_id: 'old-discussion', turn_id: 'old-turn' },
      },
      {
        ...event(4),
        kind: 'room.activity',
        payload: { discussion_event_id: 'old-discussion', status: 'settled' },
      },
      ...stalledAttempt(5, 'turn.cancelled'),
    ];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal).toMatchObject({
      title: 'Replacement',
      stagnationCount: 0,
    });
    act(() => result.current.selectGroup('b'));
    await settle();
    act(() => {
      staleController.addStage('Wrong room');
      staleController.clearGoal();
    });
    expect(result.current.goalController.goal).toBeNull();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.goalController.goal!.stages.map((stage) => stage.title)).toEqual([
      'Review',
    ]);
    const id = result.current.goalController.goal!.stages[0].id;
    act(() => {
      result.current.goalController.addStage('  ');
      result.current.goalController.setStageStatus('missing', 'done');
      result.current.goalController.removeStage('missing');
      result.current.goalController.removeStage(id);
    });
    expect(result.current.goalController.goal).toMatchObject({ stages: [], status: 'aligning' });
  });

  it('recognizes progress when start and completion arrive together and consumes each advance once', async () => {
    let history: BotGroupEvent[] = [];
    api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    const id = result.current.goalController.goal!.stages[0].id;
    // The UI advances while the poll that will reveal the start is still outstanding.
    act(() => result.current.goalController.setStageStatus(id, 'in_progress'));
    history = stalledAttempt(1);
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    history = [...history, ...stalledAttempt(4)];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);
    history = [...history, ...stalledAttempt(7, 'turn.failed')];
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.status).toBe('stagnated');
  });

  it('does not let a send receipt skip terminal turns on earlier unread log pages', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({ title: 'Ship', stages: [{ title: 'Build' }] })
    );
    api.sendGroupMessage.mockResolvedValueOnce({
      event: event(10, 'receipt'),
      accepted: true,
      driver_started: true,
    });
    api.getGroupLog.mockResolvedValueOnce(log([event(1, 'discussion-1')], 1));
    await act(async () => result.current.sendMessage('Continue'));
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    api.getGroupLog.mockResolvedValueOnce(log(stalledAttempt(1, 'turn.failed').slice(1), 3));
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(1);
    api.getGroupLog.mockResolvedValueOnce(log(stalledAttempt(4), 6));
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.status).toBe('stagnated');
  });

  it.each([false, true])(
    'fences a previous discussion from a replacement goal with delayed start: %s',
    async (includeStart) => {
      let history: BotGroupEvent[] = [];
      api.getGroupLog.mockImplementation(async () => log(history, history.at(-1)?.seq ?? 0));
      const { result } = renderHook(() => useBotGroups());
      await settle();
      act(() => result.current.selectGroup('a'));
      await settle();
      act(() =>
        result.current.goalController.createGoal({
          title: 'Old goal',
          stages: [{ title: 'Build' }],
        })
      );
      history = [event(1, 'old-discussion')];
      await act(async () => result.current.refresh());
      act(() =>
        result.current.goalController.createGoal({
          title: 'Replacement',
          stages: [{ title: 'Review' }],
        })
      );
      const coordinates = { discussion_event_id: 'old-discussion', turn_id: 'old-turn' };
      history = [
        ...history,
        ...(includeStart ? [{ ...event(2), kind: 'turn.started', payload: coordinates }] : []),
        { ...event(3), kind: 'turn.failed', payload: coordinates },
        {
          ...event(4),
          kind: 'room.activity',
          payload: { discussion_event_id: 'old-discussion', status: 'settled' },
        },
      ];
      await act(async () => result.current.refresh());
      expect(result.current.goalController.goal!.stagnationCount).toBe(0);
      const next = { discussion_event_id: 'new-discussion', turn_id: 'new-turn' };
      history = [
        ...history,
        event(5, 'new-discussion'),
        { ...event(6), kind: 'turn.failed', payload: next },
        {
          ...event(7),
          kind: 'room.activity',
          payload: { discussion_event_id: 'new-discussion', status: 'settled' },
        },
      ];
      await act(async () => result.current.refresh());
      expect(result.current.goalController.goal!.stagnationCount).toBe(1);
    }
  );

  it('attributes background turn failures to their room goal and ignores network errors and send receipts', async () => {
    let working = true;
    let failed = false;
    api.getGroupState.mockImplementation(async ({ room_id }) =>
      state(room_id, room_id === 'a' && working)
    );
    api.getGroupLog.mockImplementation(async ({ room_id }) =>
      room_id === 'a' && failed
        ? log([...stalledAttempt(2, 'turn.failed'), ...stalledAttempt(5, 'turn.failed')], 7)
        : log()
    );
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({
        title: 'Background',
        stages: [{ title: 'Build' }],
      })
    );
    await act(async () => result.current.sendMessage('Continue'));
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    api.getGroupState.mockRejectedValueOnce(new Error('Network failure'));
    await act(async () => result.current.refresh());
    expect(result.current.goalController.goal!.stagnationCount).toBe(0);
    act(() => result.current.selectGroup('b'));
    await settle();
    act(() =>
      result.current.goalController.createGoal({
        title: 'Foreground',
        stages: [{ title: 'Write' }],
      })
    );
    working = false;
    failed = true;
    await tick(1200);
    expect(result.current.goalController.goal).toMatchObject({
      title: 'Foreground',
      stagnationCount: 0,
    });
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.goalController.goal).toMatchObject({
      title: 'Background',
      status: 'stagnated',
      stagnationCount: 2,
    });
  });

  it('keeps inline group creation on the current conversation and exposes the actual room', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    const onCreated = vi.fn();
    await act(async () => {
      expect(
        await result.current.createGroupRoom(
          { name: 'Inline team', members, purpose: 'Ship the feature' },
          { select: false, onCreated }
        )
      ).toBe(true);
    });
    const id = api.createGroup.mock.calls[0][0].room_id;
    expect(result.current.activeGroupId).toBe('a');
    expect(result.current.groups.some((group) => group.room_id === id)).toBe(true);
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ room_id: id }));
    expect(api.updateGroupContext).toHaveBeenCalledWith(
      expect.objectContaining({ room_id: id, purpose: 'Ship the feature' })
    );
  });

  it('silently syncs group lists on profile events, completed turns and focus, then unsubscribes', async () => {
    const profiles = new Set<() => void>();
    const turns = new Set<(event: { type: string }) => void>();
    Object.assign(api, {
      onProfilesChanged: (listener: () => void) => {
        profiles.add(listener);
        return () => profiles.delete(listener);
      },
      onEvent: (listener: (event: { type: string }) => void) => {
        turns.add(listener);
        return () => turns.delete(listener);
      },
    });
    const { result, unmount } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    const snapshot = result.current.state;
    const pending = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['listGroups']>>>();
    api.listGroups.mockReturnValueOnce(pending.promise);
    act(() => profiles.forEach((listener) => listener()));
    expect(result.current.loading).toBe(false);
    expect(result.current.state).toBe(snapshot);
    await act(async () => pending.resolve({ rooms: [room('a'), room('chief-created')] }));
    expect(result.current.groups.map((item) => item.room_id)).toContain('chief-created');
    expect(result.current.activeGroupId).toBe('a');
    const count = api.listGroups.mock.calls.length;
    act(() => turns.forEach((listener) => listener({ type: 'message.complete' })));
    await settle();
    expect(api.listGroups.mock.calls.length).toBe(count + 1);
    act(() => window.dispatchEvent(new Event('focus')));
    await settle();
    expect(api.listGroups.mock.calls.length).toBe(count + 2);
    unmount();
    expect(profiles.size).toBe(0);
    expect(turns.size).toBe(0);
  });

  it('initializes the optional shared purpose in a new group context', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    await act(async () => {
      await result.current.createGroupRoom({ name: 'Team', members, purpose: 'Plan a release' });
    });
    expect(api.updateGroupContext).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'Plan a release' })
    );
  });
  it('disables cleanly on old hosts without the runtime group capability', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: {} } });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    expect(result.current.available).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.groups).toEqual([]);
    expect(await result.current.createGroupRoom({ name: 'Team', members })).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it.each([
    new Error('method unavailable'),
    Object.assign(new Error('RPC failed'), { code: -32601 }),
    new Error('unknown method: groups.list — not available on this Hermes backend'),
    new Error('Hosted groups are unavailable in browser mock mode'),
  ])('disables after an explicit unavailable list RPC: %s', async (cause) => {
    api.listGroups.mockRejectedValue(cause);
    const { result } = renderHook(() => useBotGroups());
    await settle();
    expect(result.current.available).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.activeGroupId).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('keeps groups available after a transient initial failure and recovers on refresh', async () => {
    api.listGroups.mockRejectedValueOnce(new Error('Hermes Gateway is not ready (starting)'));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    expect(result.current.available).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe('Oria Core is starting. Please wait.');
    await act(async () => result.current.refresh());
    expect(result.current.available).toBe(true);
    expect(result.current.groups.map((item) => item.room_id)).toEqual(['a', 'b']);
    expect(result.current.error).toBeNull();
  });

  it('allows creation after a transient initial list failure without requiring a refresh', async () => {
    api.listGroups.mockRejectedValue(new Error('network unavailable'));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    await act(async () => {
      expect(await result.current.createGroupRoom({ name: 'Team', members })).toBe(true);
    });
    const id = api.createGroup.mock.calls[0][0].room_id;
    expect(result.current.available).toBe(true);
    expect(result.current.activeGroupId).toBe(id);
    expect(result.current.groups.some((item) => item.room_id === id)).toBe(true);
    expect(result.current.error).toContain('network unavailable');
  });

  it('loads all list pages and preserves loaded rooms on a later list failure', async () => {
    api.listGroups
      .mockResolvedValueOnce({ rooms: [room('a')], next_offset: 100 })
      .mockResolvedValueOnce({ rooms: [room('b')], next_offset: null });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    expect(result.current.groups.map((item) => item.room_id)).toEqual(['a', 'b']);
    expect(api.listGroups.mock.calls[1]?.[0]).toMatchObject({ offset: 100 });
    api.listGroups.mockRejectedValueOnce(new Error('offline'));
    await act(async () => result.current.refresh());
    expect(result.current.available).toBe(true);
    expect(result.current.groups.map((item) => item.room_id)).toEqual(['a', 'b']);
    expect(result.current.error).toContain('offline');
  });

  it('creates a room, initializes lead context and selects the durable room', async () => {
    api.listGroups.mockResolvedValue({ rooms: [] });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    let created = false;
    await act(async () => {
      created = await result.current.createGroupRoom({ name: 'Team', members });
    });
    expect(created).toBe(true);
    const input = api.createGroup.mock.calls[0][0];
    expect(input).toEqual({ room_id: expect.any(String), name: 'Team', members });
    expect(input.room_id.length).toBeGreaterThan(10);
    expect(api.updateGroupContext).toHaveBeenCalledWith({
      room_id: input.room_id,
      event_id: expect.any(String),
      purpose: '',
      notes: '',
      routing: 'lead',
      lead_member_id: 'm1',
    });
    expect(result.current.activeGroupId).toBe(input.room_id);
    expect(result.current.groups.some((item) => item.room_id === input.room_id)).toBe(true);
  });

  it('keeps a newly created room selected with a recoverable context error', async () => {
    api.updateGroupContext.mockRejectedValueOnce(new Error('context rejected'));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    await act(async () => {
      expect(
        await result.current.createGroupRoom({ name: 'Team', members, routing: 'everyone' })
      ).toBe(true);
    });
    const id = api.createGroup.mock.calls[0][0].room_id;
    expect(api.updateGroupContext.mock.calls[0][0]).toMatchObject({
      routing: 'everyone',
      lead_member_id: '',
    });
    expect(result.current.activeGroupId).toBe(id);
    expect(result.current.error).toContain('context rejected');
    await tick(4000);
    expect(result.current.error).toContain('context rejected');
    await act(async () => {
      expect(
        await result.current.updateContext({
          purpose: '',
          notes: '',
          routing: 'everyone',
          lead_member_id: '',
        })
      ).toBe(true);
    });
    expect(result.current.error).toBeNull();
    expect(api.createGroup).toHaveBeenCalledTimes(1);
  });

  it('drains log pages immediately, orders and dedupes events, and never decreases the cursor', async () => {
    api.getGroupLog
      .mockResolvedValueOnce(log([event(3), event(1)], 3, true))
      .mockResolvedValueOnce(log([event(2), event(3), event(4, 'e2')], 4))
      .mockResolvedValueOnce(log([event(5)], 2));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.events.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(api.getGroupLog.mock.calls.slice(0, 2).map(([input]) => input.since_seq)).toEqual([
      0, 3,
    ]);
    await tick(4000);
    expect(result.current.events.map((item) => item.seq)).toEqual([1, 2, 3, 5]);
    await tick(4000);
    expect(api.getGroupLog.mock.calls[3][0].since_seq).toBe(5);
  });

  it('opens a cold room as loading and publishes its paginated log together', async () => {
    const latest = deferred<PublicOriaCoreGroupLogResult>();
    api.getGroupLog
      .mockResolvedValueOnce(log([event(1)], 1, true))
      .mockReturnValueOnce(latest.promise);
    const commits: boolean[] = [];
    const { result } = renderHook(() => {
      const groups = useBotGroups();
      if (groups.activeGroupId === 'a') commits.push(groups.loading);
      return groups;
    });
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(commits[0]).toBe(true);
    expect(result.current.events).toEqual([]);
    await act(async () => latest.resolve(log([event(2)], 2)));
    expect(result.current.events.map(({ seq }) => seq)).toEqual([1, 2]);
  });

  it('keeps a loaded room interactive while its room catalog refresh is pending', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    const catalog = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['listGroups']>>>();
    api.listGroups.mockReturnValueOnce(catalog.promise);
    act(() => {
      void result.current.refresh();
    });
    await settle();
    expect(result.current.loading).toBe(false);
    await act(async () => catalog.resolve({ rooms: [room('a')] }));
  });

  it('retains complete pages after a log error and continues from the last good cursor', async () => {
    api.getGroupLog
      .mockResolvedValueOnce(log([event(1)], 1, true))
      .mockRejectedValueOnce(new Error('Second history page unavailable'))
      .mockResolvedValueOnce(log([event(2)], 2));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.historyStatus).toBe('error');
    expect(result.current.events.map(({ seq }) => seq)).toEqual([1]);
    await tick(4000);
    expect(api.getGroupLog.mock.calls.at(-1)?.[0].since_seq).toBe(1);
    expect(result.current.events.map(({ seq }) => seq)).toEqual([1, 2]);
    expect(result.current.historyStatus).toBe('ready');
  });

  it('polls working rooms at 1200ms and idle rooms at 4000ms', async () => {
    api.getGroupState.mockResolvedValueOnce(state('a', true)).mockResolvedValue(state('a'));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    await tick(1199);
    expect(api.getGroupState).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(api.getGroupState).toHaveBeenCalledTimes(2);
    await tick(3999);
    expect(api.getGroupState).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(api.getGroupState).toHaveBeenCalledTimes(3);
  });

  it('fences pending state and logs after a room switch and unmount', async () => {
    const oldState = deferred<BotGroupState>();
    const oldLog = deferred<PublicOriaCoreGroupLogResult>();
    api.getGroupState.mockImplementation(({ room_id }) =>
      room_id === 'a' ? oldState.promise : Promise.resolve(state(room_id))
    );
    api.getGroupLog.mockImplementation(({ room_id }) =>
      room_id === 'a' ? oldLog.promise : Promise.resolve(log([event(1, 'b1', 'b')], 1))
    );
    const { result, unmount } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() => result.current.selectGroup('b'));
    await settle();
    await act(async () => {
      oldState.resolve(state('a'));
      oldLog.resolve(log([event(9)], 9));
    });
    expect(result.current.state?.room.room_id).toBe('b');
    expect(result.current.events.map((item) => item.event_id)).toEqual(['b1']);
    unmount();
    const calls = api.getGroupState.mock.calls.length;
    await tick(12000);
    expect(api.getGroupState).toHaveBeenCalledTimes(calls);
  });

  it('ignores a discarded StrictMode initial list response', async () => {
    const stale = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['listGroups']>>>();
    api.listGroups.mockReturnValueOnce(stale.promise).mockResolvedValue({ rooms: [room('b')] });
    const { result } = renderHook(() => useBotGroups(), { wrapper: StrictMode });
    await settle();
    await act(async () => {
      stale.resolve({ rooms: [room('a')] });
    });
    expect(result.current.groups.map((item) => item.room_id)).toEqual(['b']);
  });

  it('sends exact message wire data, rejects duplicates and keeps the captured room', async () => {
    const sent = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['sendGroupMessage']>>>();
    api.sendGroupMessage.mockReturnValueOnce(sent.promise);
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.sendMessage('Hello');
    });
    expect(result.current.sending).toBe(true);
    expect(result.current.busy).toBe(true);
    await act(async () => {
      expect(await result.current.sendMessage('duplicate')).toBe(false);
    });
    expect(api.sendGroupMessage).toHaveBeenCalledTimes(1);
    const input = api.sendGroupMessage.mock.calls[0][0];
    expect(input).toEqual({
      room_id: 'a',
      event_id: expect.any(String),
      payload: { text: 'Hello', thread_id: expect.any(String) },
    });
    act(() => result.current.selectGroup('b'));
    await settle();
    await act(async () => {
      sent.resolve({ event: event(4), accepted: true, driver_started: true });
      expect(await pending).toBe(true);
    });
    expect(result.current.activeGroupId).toBe('b');
    expect(result.current.events).toEqual([]);
    await act(async () => {
      expect(await result.current.sendMessage('Followup', 'same-thread')).toBe(true);
    });
    expect(api.sendGroupMessage.mock.calls[1][0].payload).toEqual({
      text: 'Followup',
      thread_id: 'same-thread',
    });
  });

  it('keeps sending and running room summaries current after switching to another room', async () => {
    const sent = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['sendGroupMessage']>>>();
    api.sendGroupMessage.mockReturnValueOnce(sent.promise);
    let working = false;
    api.getGroupState.mockImplementation(async ({ room_id }) =>
      state(room_id, room_id === 'a' && working)
    );
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.sendMessage('Keep working in the background');
    });
    act(() => result.current.selectGroup('b'));
    await settle();
    expect(result.current.roomStates?.a).toMatchObject({
      sending: true,
      running: true,
      busy: true,
    });
    expect(result.current.roomStates?.b).toMatchObject({ sending: false, running: false });
    expect(result.current.sending).toBe(false);
    expect(result.current.busy).toBe(false);
    await act(async () => {
      working = true;
      sent.resolve({ event: event(1), accepted: true, driver_started: true });
      expect(await pending).toBe(true);
    });
    expect(result.current.roomStates?.a).toMatchObject({
      sending: false,
      running: true,
      busy: false,
    });
    expect(result.current.roomStates?.a.state?.driver_status?.working).toBe(true);
    expect(result.current.state?.room.room_id).toBe('b');
    working = false;
    await tick(1200);
    expect(result.current.roomStates?.a).toMatchObject({ sending: false, running: false });
    expect(result.current.roomStates?.a.state?.driver_status?.working).toBe(false);
    expect(result.current.state?.room.room_id).toBe('b');
    const completedCalls = api.getGroupState.mock.calls.filter(
      ([input]) => input.room_id === 'a'
    ).length;
    await tick(8000);
    expect(api.getGroupState.mock.calls.filter(([input]) => input.room_id === 'a')).toHaveLength(
      completedCalls
    );
  });

  it('tracks a working state response that arrives after navigating away', async () => {
    const pending = deferred<BotGroupState>();
    api.getGroupState.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    act(() => result.current.selectGroup('b'));
    await settle();
    await act(async () => pending.resolve(state('a', true)));
    expect(result.current.roomStates?.a.running).toBe(true);
    expect(result.current.state?.room.room_id).toBe('b');
    await tick(1200);
    expect(result.current.roomStates?.a.running).toBe(false);
    expect(result.current.state?.room.room_id).toBe('b');
  });

  it('does not keep completed rooms running because they have a retry action', async () => {
    const completed = state('a');
    completed.driver_status!.pending_actions = [{ kind: 'retry', task_id: 'deferred-task' }];
    api.getGroupState.mockImplementation(async ({ room_id }) =>
      room_id === 'a' ? completed : state(room_id)
    );
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.roomStates?.a.running).toBe(false);
    act(() => result.current.selectGroup('b'));
    await settle();
    await tick(4000);
    expect(api.getGroupState.mock.calls.filter(([input]) => input.room_id === 'a')).toHaveLength(1);
  });

  it('localizes group message rejection feedback in Chinese', async () => {
    api.sendGroupMessage.mockResolvedValueOnce({
      event: event(1),
      accepted: false,
      driver_started: false,
    });
    const { result } = renderHook(() => useBotGroups('zh'));
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    await act(async () => {
      expect(await result.current.sendMessage('你好')).toBe(false);
    });
    expect(result.current.error).toBe('群组消息未被接受，请重试。');
  });

  it('fences old polling against the state refresh after an action', async () => {
    const old = deferred<BotGroupState>();
    api.getGroupState
      .mockResolvedValueOnce(state('a'))
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ ...state('a'), room: { ...room('a'), revision: 3 } });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    let refreshing!: Promise<void>;
    act(() => {
      refreshing = result.current.refresh();
    });
    await settle();
    await act(async () => {
      expect(await result.current.stopRoom()).toBe(true);
    });
    expect(result.current.state?.room.revision).toBe(3);
    await act(async () => {
      old.resolve({ ...state('a'), room: { ...room('a'), revision: 2 } });
      await refreshing;
    });
    expect(result.current.state?.room.revision).toBe(3);
  });

  it('uses exact task-attempt and approval fences and scopes action errors to their room', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    const task = { room_id: 'a', member_id: 'm1', task_id: 'task', execution_generation: 7 };
    await act(async () => {
      expect(await result.current.retryTask(task)).toBe(true);
    });
    await act(async () => {
      expect(await result.current.discardTask(task)).toBe(true);
    });
    await act(async () => {
      expect(await result.current.approveTask({ ...task, request_id: 'request-7' }, 'once')).toBe(
        true
      );
    });
    await act(async () => {
      expect(await result.current.approveTask({ ...task, request_id: 'request-8' }, 'deny')).toBe(
        true
      );
    });
    expect(api.retryGroupTask).toHaveBeenCalledWith(task);
    expect(api.discardGroupTask).toHaveBeenCalledWith(task);
    expect(api.approveGroupTask).toHaveBeenNthCalledWith(1, {
      ...task,
      request_id: 'request-7',
      choice: 'once',
    });
    expect(api.approveGroupTask).toHaveBeenNthCalledWith(2, {
      ...task,
      request_id: 'request-8',
      choice: 'deny',
    });
    api.stopGroup.mockRejectedValueOnce(new Error('cannot stop'));
    await act(async () => {
      expect(await result.current.stopRoom()).toBe(false);
    });
    expect(result.current.error).toContain('cannot stop');
    act(() => result.current.selectGroup('b'));
    await settle();
    expect(result.current.error).toBeNull();
    expect(await result.current.retryTask(task)).toBe(false);
  });

  it('removes a disbanded room and clears its selection', async () => {
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    await act(async () => {
      expect(await result.current.disbandRoom()).toBe(true);
    });
    expect(result.current.groups.map((item) => item.room_id)).toEqual(['b']);
    expect(result.current.activeGroupId).toBeNull();
    expect(result.current.state).toBeNull();
    expect(result.current.events).toEqual([]);
  });

  it('resumes polling after an action while an older poll remains unresolved', async () => {
    const stale = deferred<BotGroupState>();
    api.getGroupState
      .mockResolvedValueOnce(state('a'))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue(state('a', true));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    await tick(4000);
    expect(api.getGroupState).toHaveBeenCalledTimes(2);
    await act(async () => {
      expect(await result.current.stopRoom()).toBe(true);
    });
    expect(result.current.state?.driver_status?.working).toBe(true);
    await tick(1199);
    expect(api.getGroupState).toHaveBeenCalledTimes(3);
    await tick(1);
    expect(api.getGroupState).toHaveBeenCalledTimes(4);
    await act(async () => {
      stale.resolve(state('a'));
    });
    expect(result.current.state?.driver_status?.working).toBe(true);
  });

  it('keeps room state and events during transient errors, scoped to the active room', async () => {
    api.getGroupLog.mockResolvedValueOnce(log([event(1)], 1));
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    api.getGroupState.mockRejectedValueOnce(new Error('state offline'));
    api.getGroupLog.mockRejectedValueOnce(new Error('log offline'));
    await tick(4000);
    expect(result.current.state?.room.room_id).toBe('a');
    expect(result.current.events.map((item) => item.seq)).toEqual([1]);
    expect(result.current.error).toContain('state offline');
    expect(result.current.error).toContain('log offline');
    act(() => result.current.selectGroup('b'));
    await settle();
    expect(result.current.error).toBeNull();
    act(() => result.current.selectGroup('a'));
    await settle();
    expect(result.current.error).toBeNull();
    expect(api.getGroupLog.mock.calls.at(-1)?.[0].since_seq).toBe(1);
    expect(result.current.events.map((item) => item.seq)).toEqual([1]);
  });

  it('creates groups in FIFO order after the preceding room finishes context setup', async () => {
    const first = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['createGroup']>>>();
    const second = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['createGroup']>>>();
    const context = deferred<void>();
    const updateContext = api.updateGroupContext.getMockImplementation()!;
    api.createGroup.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    api.updateGroupContext.mockImplementationOnce(async (input) => {
      await context.promise;
      return updateContext(input);
    });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    const firstCreated = vi.fn();
    const secondCreated = vi.fn();
    let firstCreation!: Promise<boolean>;
    let secondCreation!: Promise<boolean>;
    await act(async () => {
      firstCreation = result.current.createGroupRoom(
        { name: 'First', members },
        { select: false, onCreated: firstCreated }
      );
      secondCreation = result.current.createGroupRoom(
        { name: 'Second', members },
        { select: false, onCreated: secondCreated }
      );
    });
    expect(result.current.creating).toBe(true);
    expect(api.createGroup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'First' })
    );
    await act(async () => first.resolve({ room: room('first') }));
    expect(api.updateGroupContext).toHaveBeenCalledWith(
      expect.objectContaining({ room_id: 'first' })
    );
    expect(api.createGroup).toHaveBeenCalledTimes(1);
    await act(async () => {
      context.resolve();
      expect(await firstCreation).toBe(true);
    });
    expect(firstCreated).toHaveBeenCalledExactlyOnceWith(room('first'));
    expect(api.createGroup).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'Second' }));
    expect(result.current.creating).toBe(true);
    await act(async () => {
      second.resolve({ room: room('second') });
      expect(await secondCreation).toBe(true);
    });
    expect(secondCreated).toHaveBeenCalledExactlyOnceWith(room('second'));
    expect(result.current.creating).toBe(false);
  });

  it('disbands the captured room without clearing a newer selection', async () => {
    const pending = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['disbandGroup']>>>();
    api.disbandGroup.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    let removing!: Promise<boolean>;
    act(() => {
      removing = result.current.disbandRoom();
    });
    act(() => result.current.selectGroup('b'));
    await settle();
    await act(async () => {
      pending.resolve({ tombstone: { room_id: 'a', disbanded_at: 10, idempotent: false } });
      expect(await removing).toBe(true);
    });
    expect(result.current.activeGroupId).toBe('b');
    expect(result.current.groups.map((item) => item.room_id)).toEqual(['b']);
    expect(result.current.state?.room.room_id).toBe('b');
  });

  it('preserves the acknowledged rename when list and state snapshots lag its revision', async () => {
    api.renameGroup.mockResolvedValueOnce({ room: { ...room('a', 'Renamed'), revision: 2 } });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    await act(async () => {
      expect(await result.current.renameRoom('Renamed')).toBe(true);
    });
    expect(api.renameGroup).toHaveBeenCalledWith({
      room_id: 'a',
      event_id: expect.any(String),
      name: 'Renamed',
    });
    expect(result.current.activeGroup?.name).toBe('Renamed');
    expect(result.current.state?.room.name).toBe('Renamed');
    await tick(4000);
    expect(result.current.activeGroup?.name).toBe('Renamed');
  });

  it('blocks room mutations until initial routing context has finished', async () => {
    const context = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['updateGroupContext']>>>();
    api.updateGroupContext.mockReturnValueOnce(context.promise);
    const { result } = renderHook(() => useBotGroups());
    await settle();
    let creation!: Promise<boolean>;
    act(() => {
      creation = result.current.createGroupRoom({ name: 'Team', members });
    });
    await settle();
    const id = result.current.activeGroupId!;
    expect(result.current.creating).toBe(true);
    expect(result.current.busy).toBe(true);
    await act(async () => {
      expect(await result.current.sendMessage('Too early')).toBe(false);
      expect(await result.current.stopRoom()).toBe(false);
      expect(
        await result.current.retryTask({
          room_id: id,
          member_id: 'm1',
          task_id: 't',
          execution_generation: 1,
        })
      ).toBe(false);
    });
    expect(api.sendGroupMessage).not.toHaveBeenCalled();
    expect(api.stopGroup).not.toHaveBeenCalled();
    expect(api.retryGroupTask).not.toHaveBeenCalled();
    await act(async () => {
      context.resolve({
        context: { purpose: '', notes: '', routing: 'lead', lead_member_id: 'm1' },
        event: event(1, 'context', id),
      });
      expect(await creation).toBe(true);
    });
    await act(async () => {
      expect(await result.current.sendMessage('Ready')).toBe(true);
    });
  });

  it('shows a send receipt immediately without skipping unseen log pages', async () => {
    api.sendGroupMessage.mockResolvedValueOnce({
      event: event(10, 'acknowledged'),
      accepted: true,
      driver_started: true,
    });
    const { result } = renderHook(() => useBotGroups());
    await settle();
    act(() => result.current.selectGroup('a'));
    await settle();
    api.getGroupLog
      .mockResolvedValueOnce(log([event(1)], 1, true))
      .mockResolvedValueOnce(log([event(2)], 2));
    await act(async () => {
      expect(await result.current.sendMessage('Hello')).toBe(true);
    });
    expect(result.current.events.map((item) => item.seq)).toEqual([1, 2, 10]);
    expect(api.getGroupLog.mock.calls.slice(1, 3).map(([input]) => input.since_seq)).toEqual([
      0, 1,
    ]);
    await tick(4000);
    expect(api.getGroupLog.mock.calls[3][0].since_seq).toBe(2);
  });

  it('keeps direct selection when navigation clears an already-null group during creation', async () => {
    const pending = deferred<Awaited<ReturnType<PublicOriaCoreGroupApi['createGroup']>>>();
    api.createGroup.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useBotGroups());
    await settle();
    let creation!: Promise<boolean>;
    act(() => {
      creation = result.current.createGroupRoom({ name: 'Team', members });
    });
    expect(result.current.activeGroupId).toBeNull();
    act(() => result.current.selectGroup(null));
    await act(async () => {
      pending.resolve({ room: room('created') });
      expect(await creation).toBe(true);
    });
    expect(result.current.activeGroupId).toBeNull();
    expect(result.current.groups.some((item) => item.room_id === 'created')).toBe(true);
  });
});
