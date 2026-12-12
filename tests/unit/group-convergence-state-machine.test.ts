import { describe, expect, it } from 'vitest';
import {
  classifyGroupTurnIntent,
  createGroupConvergence,
  evaluateGroupConvergence,
  groupConvergencePrompt,
  groupMemberDisplayText,
  groupSupervisorIsOpen,
  isGroupSupervisorDispatch,
  nextGroupSupervisorDispatch,
  observedGroupToolSource,
  recordGroupConvergenceRound,
  recordGroupConvergenceSummary,
} from '../../src/modules/bot-shell/model/groupConvergence';
import type { BotGroupEvent, BotGroupState } from '../../src/modules/bot-shell/model/groupTypes';

describe('group turn intent', () => {
  it.each([
    'What do you think about adopting Redis?',
    'Brainstorm possible product names',
    'Compare the pros and cons of these approaches',
    'Can you write down the pros and cons?',
    'How do I write a report?',
    'Discuss how we might fix the flaky tests',
    '大家聊聊这个方案的利弊',
    '脑暴一下产品名称，各抒己见',
    '你们觉得应该怎么修复这个问题？',
    'Hello',
  ])('recognizes discussion intent in %s', (prompt) => {
    expect(classifyGroupTurnIntent(prompt)).toBe('discussion');
  });

  it.each([
    'Implement the feature and run the tests',
    'Can you debug this stack trace?',
    'Fetch fresh usage data and generate a report',
    'Brainstorm names, then save the shortlist to names.md',
    'Compare the options and produce a decision memo',
    'Fix it',
    '请修复登录故障并运行测试',
    '讨论方案，然后把结论写入文件',
    '搜集资料并生成一份报告',
    '请写一份周报',
    'Prepare a status report',
  ])('recognizes delivery intent in %s', (prompt) => {
    expect(classifyGroupTurnIntent(prompt)).toBe('task');
  });
});

const group: BotGroupState = {
  room: {
    room_id: 'group',
    name: 'Studio',
    authority_gateway_id: 'gateway',
    authority_epoch: 1,
    revision: 1,
    created_at: 1,
    updated_at: 1,
    members: [
      { member_id: 'lead', profile: 'chief', handle: 'chief' },
      { member_id: 'writer', profile: 'writer', handle: 'writer' },
    ],
  },
  context: { purpose: '', notes: '', routing: 'lead', lead_member_id: 'lead' },
  driver_status: {
    running: true,
    working: false,
    blocked: false,
    pending_actions: [],
    counts: {},
    peer_routes: [],
  },
};

function user(seq: number, text: string): BotGroupEvent {
  return {
    room_id: 'group',
    event_id: `user:${seq}`,
    seq,
    created_at: seq,
    authority_epoch: 1,
    kind: 'message.user',
    actor: { kind: 'user', id: 'desktop' },
    payload: { text, thread_id: 'thread' },
  };
}

function finished(source: BotGroupEvent, text: string, member = 'writer'): BotGroupEvent[] {
  const { event_id: discussion_event_id, seq } = source;
  const shared = { discussion_event_id, thread_id: 'thread' };
  const messageId = `message:${seq}`;
  return [
    {
      ...source,
      kind: 'message.member',
      actor: { kind: 'member', id: member },
      seq: seq + 1,
      event_id: messageId,
      payload: { ...shared, text, member_id: member },
    },
    {
      ...source,
      kind: 'turn.settled',
      actor: { kind: 'member', id: member },
      seq: seq + 2,
      event_id: `settled:${seq}`,
      payload: { ...shared, passed: false, message_event_id: messageId, member_id: member },
    },
    {
      ...source,
      kind: 'room.activity',
      actor: { kind: 'gateway', id: 'gateway' },
      seq: seq + 3,
      event_id: `activity:${seq}`,
      payload: { ...shared, status: 'bounded' },
    },
  ];
}

describe('hosted supervisor dispatch', () => {
  it('requests one same-thread lead synthesis after the committed perspectives', () => {
    const root = user(1, groupConvergencePrompt('Brainstorm product names', group));
    expect(root.payload.text).toContain('one concise perspective');
    const round = finished(root, 'Cedar fits our audience.');
    expect(nextGroupSupervisorDispatch(group, [root, ...round.slice(0, -1)])).toBeNull();
    const events = [root, ...round];
    const dispatch = nextGroupSupervisorDispatch(group, events)!;
    expect(dispatch).toEqual({
      room_id: 'group',
      event_id: 'oria-supervisor:user:1',
      payload: {
        thread_id: 'thread',
        text: expect.stringContaining('@chief Give one concise closing summary'),
      },
    });
    expect(nextGroupSupervisorDispatch(group, events)).toEqual(dispatch);
    const closing = user(5, dispatch.payload.text);
    expect(isGroupSupervisorDispatch(closing)).toBe(true);
    expect(nextGroupSupervisorDispatch(group, [...events, closing])).toBeNull();
    expect(
      groupSupervisorIsOpen(group, [
        ...events,
        closing,
        ...finished(closing, 'Cedar has support.', 'lead'),
      ])
    ).toBe(false);
  });

  it('continues productive work across native bounds and closes after two unchanged batches', () => {
    let source = user(1, groupConvergencePrompt('Implement threading', group));
    const events: BotGroupEvent[] = [];
    for (let index = 0; index < 14; index += 1) {
      const revision = Math.min(index, 11);
      events.push(
        source,
        ...finished(
          source,
          `Updated the artifact.\nORIA_GROUP_PROGRESS {"artifacts":["group.ts#${revision}"]}`
        )
      );
      const dispatch = nextGroupSupervisorDispatch(group, events)!;
      expect(dispatch.payload.text).toContain(
        index < 13 ? 'Continue the original task' : 'concrete blocker'
      );
      source = user(source.seq + 4, dispatch.payload.text);
    }
  });

  it('preserves a live tool observation through replay and ignores older tool activity', () => {
    const root = user(1, groupConvergencePrompt('Fix the error', group));
    const first = [root, ...finished(root, 'Still investigating.')];
    const work = user(5, nextGroupSupervisorDispatch(group, first)!.payload.text);
    const activity = {
      member_id: 'lead',
      status: 'running',
      thread_id: 'thread',
      tool: 'terminal',
      started_at: 5,
    };
    const running: BotGroupState = {
      ...group,
      driver_status: { ...group.driver_status!, working: true, member_activity: [activity] },
    };
    expect(observedGroupToolSource(running, [root, work])).toBe(work.event_id);
    expect(
      observedGroupToolSource(running, [root, work, user(6, work.payload.text as string)])
    ).toBeUndefined();
    const second = [...first, work, ...finished(work, 'The tool ran.', 'lead')];
    expect(nextGroupSupervisorDispatch(group, second)?.payload.text).toContain('concrete blocker');
    const dispatch = nextGroupSupervisorDispatch(group, second, work.event_id)!;
    expect(dispatch.payload.text).toContain('tool-observed');
    const resumed = user(9, dispatch.payload.text);
    const replay = [...second, resumed, ...finished(resumed, 'Waiting for results.', 'lead')];
    expect(nextGroupSupervisorDispatch(group, replay)?.payload.text).toContain(
      'Continue the original task'
    );
  });

  it('gates on room authority, Stop, newer user input, and pending actions', () => {
    const root = user(1, groupConvergencePrompt('Run the tests', group));
    const events = [root, ...finished(root, 'Running tests.')];
    expect(nextGroupSupervisorDispatch(group, events)).not.toBeNull();
    expect(nextGroupSupervisorDispatch(group, [...events, user(5, 'Please wait.')])).toBeNull();
    expect(
      nextGroupSupervisorDispatch(group, [
        ...events,
        { ...user(5, ''), kind: 'room.stop_requested' },
      ])
    ).toBeNull();
    expect(
      nextGroupSupervisorDispatch({ ...group, room: { ...group.room, authority_epoch: 2 } }, events)
    ).toBeNull();
    expect(
      nextGroupSupervisorDispatch(
        {
          ...group,
          driver_status: { ...group.driver_status!, pending_actions: [{ kind: 'approval' }] },
        },
        events
      )
    ).toBeNull();
    expect(
      groupConvergencePrompt('Run the tests', {
        ...group,
        context: { ...group.context!, routing: 'everyone' },
      })
    ).toBe('Run the tests');
  });

  it('accepts checklist completion only from a committed lead response and hides valid progress footers', () => {
    const root = user(1, groupConvergencePrompt('Create the report', group));
    const report = 'Report saved.\nORIA_GROUP_PROGRESS {"leadChecklist":{"report":true}}';
    expect(groupMemberDisplayText(report)).toBe('Report saved.');
    expect(groupMemberDisplayText('Draft\nORIA_GROUP_PROGRESS incomplete')).toBe(
      'Draft\nORIA_GROUP_PROGRESS incomplete'
    );
    expect(
      nextGroupSupervisorDispatch(group, [root, ...finished(root, report, 'writer')])?.payload.text
    ).toContain('Continue the original task');
    expect(
      nextGroupSupervisorDispatch(group, [root, ...finished(root, report, 'lead')])?.payload.text
    ).toContain('completed deliverables');
  });
});

describe('group convergence', () => {
  it('requests only remaining perspectives, then one summary and user input', () => {
    let state = createGroupConvergence('discussion', ['writer', 'reviewer', 'writer']);
    expect(evaluateGroupConvergence(state)).toEqual({
      action: 'DELEGATE',
      memberIds: ['writer', 'reviewer'],
    });
    state = recordGroupConvergenceRound(state, { memberIds: ['writer', 'unrelated'] });
    state = recordGroupConvergenceRound(state, { memberIds: ['writer'] });
    expect(evaluateGroupConvergence(state)).toEqual({
      action: 'DELEGATE',
      memberIds: ['reviewer'],
    });
    expect(recordGroupConvergenceSummary(state)).toBe(state);
    state = recordGroupConvergenceRound(state, { memberIds: ['reviewer'] });
    expect(evaluateGroupConvergence(state)).toEqual({
      action: 'CONVERGE_DONE',
      reason: 'perspectives_collected',
    });
    expect(recordGroupConvergenceRound(state, { memberIds: ['writer'] })).toBe(state);
    state = recordGroupConvergenceSummary(state);
    expect(state.phase).toBe('awaiting_user');
    expect(evaluateGroupConvergence(state)).toEqual({ action: 'AWAITING_USER' });
    expect(recordGroupConvergenceSummary(state)).toBe(state);
  });

  it('continues through a long task with tool, artifact, or checklist progress', () => {
    let state = createGroupConvergence('task');
    for (let index = 0; index < 90; index += 1) {
      state = recordGroupConvergenceRound(state, {});
      expect(state.consecutiveStallRounds).toBe(1);
      state = recordGroupConvergenceRound(
        state,
        [
          { toolExecutions: [`tool-${index}`] },
          { artifactChanges: [`report.md@${index}`] },
          { checklist: { [`step-${index}`]: true } },
        ][index % 3]
      );
      expect(state.consecutiveStallRounds).toBe(0);
      expect(evaluateGroupConvergence(state)).toEqual({ action: 'DELEGATE' });
    }
  });

  it('counts repeated evidence as stalls and closes after exactly two', () => {
    const evidence = {
      toolExecutions: ['exec-12'],
      artifactChanges: ['report.md#rev2'],
      checklist: { draft: true, validate: false },
    };
    let state = recordGroupConvergenceRound(createGroupConvergence('task'), evidence);
    state = recordGroupConvergenceRound(state, evidence);
    expect(evaluateGroupConvergence(state)).toEqual({ action: 'DELEGATE' });
    state = recordGroupConvergenceRound(state, evidence);
    expect(state.consecutiveStallRounds).toBe(2);
    expect(evaluateGroupConvergence(state)).toEqual({
      action: 'CONVERGE_DONE',
      reason: 'stall_budget',
    });
    expect(recordGroupConvergenceRound(state, { toolExecutions: ['late'] })).toBe(state);
    expect(evaluateGroupConvergence(recordGroupConvergenceSummary(state))).toEqual({
      action: 'AWAITING_USER',
    });
  });

  it('requires a nonempty complete checklist owned by the lead', () => {
    let state = recordGroupConvergenceRound(createGroupConvergence('task'), { leadChecklist: {} });
    expect(evaluateGroupConvergence(state)).toEqual({ action: 'DELEGATE' });
    state = recordGroupConvergenceRound(state, { leadChecklist: { draft: true, verify: false } });
    expect(evaluateGroupConvergence(state)).toEqual({ action: 'DELEGATE' });
    state = recordGroupConvergenceRound(state, { checklist: { verify: true } });
    expect(evaluateGroupConvergence(state)).toEqual({
      action: 'CONVERGE_DONE',
      reason: 'checklist_complete',
    });
  });
});
