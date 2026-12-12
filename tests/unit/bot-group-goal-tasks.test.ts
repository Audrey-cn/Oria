import { afterEach, describe, expect, it } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import {
  acceptGroupGoalTaskDelivery,
  buildGroupGoalStageTaskInput,
  collectGroupGoalDelivery,
  groupGoalPausedStages,
  groupGoalStageLiveTask,
  resumeGroupGoalStageTask,
} from '../../src/modules/bot-shell/model/groupGoalTasks';
import {
  createGroupGoal,
  type GroupGoalRecord,
} from '../../src/modules/bot-shell/model/groupGoalState';
import type { BotGroupMember } from '../../src/modules/bot-shell/model/groupTypes';
import {
  removeBotBackendProfile,
  writeBotBackendConfig,
} from '../../src/modules/bot-shell/model/botBackendConfig';
import { setBotBasePermissionPosture } from '../../src/modules/bot-shell/model/botPermissionPolicy';
import { botProfileKey } from '../../src/modules/bot-shell/model/botProjection';
import { resetBotBackendStorage } from '../../src/shared/lib/botBackendStorage';

const members: BotGroupMember[] = [
  { member_id: 'dev-id', profile: 'development', handle: 'dev', display_name: 'Development' },
  { member_id: 'review-id', profile: 'review', handle: 'reviewer', display_name: 'Review' },
];
function goal(): GroupGoalRecord {
  const created = createGroupGoal(
    'room-a',
    {
      title: 'Ship a checked release',
      criteria: ['Tests pass', 'Review accepts the report'],
      stages: [
        { title: 'Implement', ownerBot: 'Development' },
        { title: 'Review', ownerBot: 'review-id' },
      ],
    },
    1
  );
  // createGroupGoal may return a mutation; recovery tests never share stage objects.
  return { ...created, stages: created.stages.map((stage) => ({ ...stage })) };
}
function delivered(
  current: GroupGoalRecord,
  index = 0,
  patch: Partial<BotTaskRecord> = {}
): BotTaskRecord {
  const stage = current.stages[index];
  return {
    id: `task-${index}`,
    botId: index ? 'review' : 'development',
    groupId: current.roomId,
    title: stage.title,
    prompt: 'Work',
    tier: 'long-running',
    backend: 'oriaCore',
    status: 'completed',
    createdAt: 1,
    updatedAt: 2,
    retryCount: 0,
    eventSeq: 1,
    approvals: [],
    budget: { maxDurationMs: 60_000, maxRetries: 0, checkpointIntervalMs: 1000 },
    tokenUsage: { input: 1, output: 1, total: 2 },
    metadata: {
      goalId: current.goalId,
      stageId: stage.id,
      stageOwner: stage.ownerBot,
      memberId: members[index].member_id,
    },
    delivery: {
      summary: index ? 'Review passed' : 'Implementation checked',
      artifacts: ['report.md'],
      pendingApprovals: [],
      durationMs: 1,
      tokenUsage: { input: 1, output: 1, total: 2 },
      deliveredAt: 2,
      acknowledgedAt: null,
    },
    ...patch,
  };
}
afterEach(() => {
  removeBotBackendProfile('development');
  removeBotBackendProfile('review');
  resetBotBackendStorage();
  localStorage.removeItem('oria:bot-permission-policy:v1');
});

describe('production group goal task bridge', () => {
  it('routes the assigned stage to a concrete Bot with its backend configuration and goal context', () => {
    const current = goal();
    writeBotBackendConfig('development', {
      engine: 'codex-cli',
      cwd: '/tmp/project',
      permissionMode: 'workspace-write',
    });
    const input = buildGroupGoalStageTaskInput(current, current.stages[0].id, members, 'en');
    expect(input).toMatchObject({
      botId: 'development',
      backend: 'codex-cli',
      cwd: '/tmp/project',
      groupId: 'room-a',
      tier: 'long-running',
      title: 'Implement',
      metadata: {
        goalId: current.goalId,
        stageId: current.stages[0].id,
        stageOwner: 'Development',
        memberId: 'dev-id',
        profileId: 'development',
        permissionMode: 'workspace-write',
      },
    });
    expect(input.prompt).toContain('Ship a checked release');
    expect(input.prompt).toContain('Tests pass');
    expect(input.prompt).toContain('Implement');
    expect(input.prompt).toContain('Development');
    expect(input.metadata).not.toHaveProperty('permissionPosture');
  });

  it.each(['codex-cli', 'claude-code'] as const)(
    "preserves the assigned Bot's stored autonomous posture for %s",
    (engine) => {
      const current = goal();
      expect(
        writeBotBackendConfig('development', {
          engine,
          cwd: '/tmp/project',
          permissionMode: 'workspace-write',
          permissionPosture: 'autonomous',
        })
      ).toBe(true);

      const input = buildGroupGoalStageTaskInput(current, current.stages[0].id, members);

      expect(input).toMatchObject({
        botId: 'development',
        backend: engine,
        cwd: '/tmp/project',
        metadata: { permissionMode: 'workspace-write', botPermissionPosture: 'autonomous' },
      });
    }
  );

  it.each(['codex-cli', 'claude-code'] as const)(
    'omits a cleared autonomous posture while retaining the selected %s permission mode',
    (engine) => {
      const current = goal();
      writeBotBackendConfig('development', {
        engine,
        permissionMode: 'workspace-write',
        permissionPosture: 'autonomous',
      });
      writeBotBackendConfig('development', {
        engine,
        permissionMode: 'read-only',
        permissionPosture: 'standard',
      });

      const input = buildGroupGoalStageTaskInput(current, current.stages[0].id, members);

      expect(input.metadata).toMatchObject({ permissionMode: 'read-only' });
      expect(input.metadata).not.toHaveProperty('permissionPosture');
    }
  );

  it('keeps group stage permission postures isolated between Bot profiles', () => {
    writeBotBackendConfig('development', {
      engine: 'codex-cli',
      permissionMode: 'workspace-write',
      permissionPosture: 'autonomous',
    });
    writeBotBackendConfig('review', { engine: 'claude-code', permissionMode: 'read-only' });
    setBotBasePermissionPosture(botProfileKey('review'), 'supervised');
    setBotBasePermissionPosture(botProfileKey('development'), 'autonomous');
    const current = goal();
    const development = buildGroupGoalStageTaskInput(current, current.stages[0].id, members);
    const accepted = acceptGroupGoalTaskDelivery(current, delivered(current));
    const review = buildGroupGoalStageTaskInput(accepted, accepted.stages[1].id, members);

    expect(development).toMatchObject({
      botId: 'development',
      backend: 'codex-cli',
      metadata: { permissionMode: 'workspace-write', botPermissionPosture: 'autonomous' },
    });
    expect(review).toMatchObject({
      botId: 'review',
      backend: 'claude-code',
      metadata: { permissionMode: 'read-only', botPermissionPosture: 'supervised' },
    });
    expect(development.metadata).not.toHaveProperty('permissionPosture');
    expect(review.metadata).not.toHaveProperty('permissionPosture');
  });

  it('refuses an unassigned or ambiguous member and unfinished earlier stages', () => {
    const current = goal();
    expect(() => buildGroupGoalStageTaskInput(current, current.stages[1].id, members)).toThrow();
    current.stages[0].ownerBot = 'absent';
    expect(() => buildGroupGoalStageTaskInput(current, current.stages[0].id, members)).toThrow();
    current.stages[0].ownerBot = 'Development';
    expect(() =>
      buildGroupGoalStageTaskInput(current, current.stages[0].id, [
        ...members,
        { member_id: 'another', profile: 'other', display_name: 'Development' },
      ])
    ).toThrow();
    current.stages[0].status = 'in_progress';
    expect(() => buildGroupGoalStageTaskInput(current, current.stages[0].id, members)).toThrow();
  });

  it('accepts completed evidence explicitly and includes it in the next owner task', () => {
    const current = goal();
    const accepted = acceptGroupGoalTaskDelivery(current, delivered(current), 10);
    expect(current.stages[0].status).toBe('pending');
    expect(accepted.stages[0]).toMatchObject({ status: 'done', updatedAt: 10 });
    expect(accepted.stages[0].note).toContain('Implementation checked');
    expect(accepted.stages[0].note).toContain('report.md');
    const next = buildGroupGoalStageTaskInput(accepted, accepted.stages[1].id, members);
    expect(next.botId).toBe('review');
    expect(next.prompt).toContain('Implementation checked');
    expect(next.prompt).toContain('report.md');
    expect(accepted.status).toBe('active');
  });

  it.each([
    { status: 'failed' },
    { status: 'cancelled' },
    { groupId: 'foreign-room' },
    { metadata: { goalId: 'replaced', stageId: 'old', stageOwner: 'Development' } },
    { delivery: undefined },
  ] as Partial<BotTaskRecord>[])('rejects stale, foreign or unfinished delivery %j', (patch) => {
    const current = goal();
    expect(() => acceptGroupGoalTaskDelivery(current, delivered(current, 0, patch))).toThrow();
    expect(current.status).toBe('active');
  });

  it('rejects another owner, whitespace evidence and out-of-order acceptance', () => {
    const current = goal();
    const wrongOwner = delivered(current);
    wrongOwner.metadata!.stageOwner = 'Review';
    expect(() => acceptGroupGoalTaskDelivery(current, wrongOwner)).toThrow();
    const empty = delivered(current);
    empty.delivery!.summary = '  ';
    expect(() => acceptGroupGoalTaskDelivery(current, empty)).toThrow();
    expect(() => acceptGroupGoalTaskDelivery(current, delivered(current, 1))).toThrow();
  });

  it('collects the completed team handoff from matching accepted evidence with deduplicated paths', () => {
    const current = goal();
    const implementation = delivered(current);
    const accepted = acceptGroupGoalTaskDelivery(current, implementation, 10);
    const review = delivered(accepted, 1);
    const completed = acceptGroupGoalTaskDelivery(accepted, review, 20);
    expect(completed.status).toBe('completed');
    const report = collectGroupGoalDelivery(completed, [implementation, review]);
    expect(report.artifacts).toEqual(['report.md']);
    expect(report.taskIds).toEqual(['task-0', 'task-1']);
    for (const text of [
      'Ship a checked release',
      'Tests pass',
      'Development',
      'review-id',
      'Implementation checked',
      'Review passed',
    ])
      expect(report.summary).toContain(text);
    expect(() => collectGroupGoalDelivery(current, [implementation])).toThrow();
    expect(() => collectGroupGoalDelivery(completed, [implementation])).toThrow();
    expect(() =>
      collectGroupGoalDelivery(completed, [implementation, { ...review, status: 'failed' }])
    ).toThrow();
  });
});

describe('group goal restart recovery', () => {
  function pausedTask(current: GroupGoalRecord, index = 0, patch: Partial<BotTaskRecord> = {}) {
    return {
      ...delivered(current, index, { delivery: undefined }),
      id: `paused-${index}`,
      status: 'paused',
      createdAt: 5,
      updatedAt: 6,
      eventSeq: 3,
      resumeHint: 'App restarted',
      ...patch,
    } as BotTaskRecord;
  }

  it('pairs only the exact group, goal, stage and owner paused task with its stage', () => {
    const current = goal();
    current.stages[0].status = 'in_progress';
    const task = pausedTask(current);
    const paused = groupGoalPausedStages(current, [
      task,
      pausedTask(current, 0, { groupId: 'other-room' }),
      pausedTask(current, 0, { metadata: { ...task.metadata, goalId: 'other-goal' } }),
      pausedTask(current, 0, { metadata: { ...task.metadata, stageOwner: 'Review' } }),
      pausedTask(current, 1),
    ]);
    expect(paused).toHaveLength(1);
    expect(paused[0]).toMatchObject({ goal: current, stageId: current.stages[0].id, task });
    expect(groupGoalPausedStages(current, [pausedTask(current, 1)])).toEqual([]);
    const acceptedFirst = acceptGroupGoalTaskDelivery(current, delivered(current));
    acceptedFirst.stages[1].status = 'in_progress';
    expect(
      groupGoalPausedStages(acceptedFirst, [pausedTask(acceptedFirst, 1)]).map((p) => p.stageId)
    ).toEqual([acceptedFirst.stages[1].id]);
    expect(groupGoalPausedStages(undefined, [task])).toEqual([]);
  });

  it('drops restart duplicates of the same task and older paused tasks for one stage', () => {
    const current = goal();
    current.stages[0].status = 'in_progress';
    const stale = pausedTask(current, 0, { id: 'stale', createdAt: 1, eventSeq: 1 });
    const task = pausedTask(current, 0);
    const snapshots = [task, { ...task, eventSeq: 2 }, stale];
    expect(groupGoalPausedStages(current, snapshots).map((entry) => entry.task)).toEqual([task]);
    for (const status of ['running', 'failed', 'completed', 'cancelled'] as const) {
      const newer = { ...task, status, eventSeq: task.eventSeq + 1 };
      expect(groupGoalPausedStages(current, [...snapshots, newer])).toEqual([]);
      expect(groupGoalPausedStages(current, [newer, ...snapshots])).toEqual([]);
    }
  });

  it('resumes the original task in place and refuses pending approvals or a fresh create', () => {
    const current = goal();
    current.stages[0].status = 'in_progress';
    const task = pausedTask(current);
    expect(resumeGroupGoalStageTask(current, task)).toBe(task.id);
    expect(() =>
      resumeGroupGoalStageTask(current, {
        ...task,
        status: 'awaiting_approval',
        approvals: [{ id: 'a1' } as never],
      })
    ).toThrow();
    // The next stage has not been unlocked yet, so it can neither resume nor create.
    expect(() => resumeGroupGoalStageTask(current, pausedTask(current, 1))).toThrow();
    expect(groupGoalStageLiveTask(current, current.stages[0].id, [task])).toBe(task);
    expect(groupGoalStageLiveTask(current, current.stages[1].id, [task])).toBeUndefined();
  });
});

// This consumer regression fails if board actions stop using the production bridge.
it('deploys and explicitly accepts stage evidence through the real group board', async () => {
  const { createElement, useState } = await import('react');
  const { render, screen, fireEvent, waitFor, cleanup } = await import('@testing-library/react');
  const { BotGroupTaskBoard } =
    await import('../../src/modules/bot-shell/components/BotGroupTaskBoard');
  const initial = goal();
  let current = initial;
  const calls: unknown[] = [];
  function Host() {
    const [value, setValue] = useState(initial);
    const [records, setRecords] = useState<BotTaskRecord[]>([]);
    current = value;
    const goalController = {
      goal: value,
      createGoal: () => value,
      addStage() {},
      setCriteria() {},
      cycleStageStatus() {},
      removeStage() {},
      clearGoal() {},
      buildGoalGrillPrompt: () => '',
      buildStrategyPivotPrompt: () => '',
      dismissStagnation() {},
      setStageStatus: (
        id: string,
        status: Parameters<
          typeof import('../../src/modules/bot-shell/model/groupGoalState').setGroupGoalStageStatus
        >[2],
        note?: string
      ) => {
        setValue((previous) => ({
          ...previous,
          stages: previous.stages.map((stage) =>
            stage.id === id ? { ...stage, status, note } : stage
          ),
        }));
      },
    };
    const taskController = {
      tasks: records,
      createTask: async (input: unknown) => {
        calls.push(input);
        const record = delivered(initial);
        setRecords([record]);
        return record;
      },
      acknowledgeTask: async () => {},
      error: null,
    };
    return createElement(BotGroupTaskBoard, {
      language: 'en',
      roomName: 'Release',
      members: ['Development', 'Review'],
      goalController,
      taskMembers: members,
      tasksController: taskController,
    } as unknown as import('../../src/modules/bot-shell/components/BotGroupTaskBoard').BotGroupTaskBoardProps);
  }
  try {
    render(createElement(Host));
    fireEvent.click(screen.getByRole('button', { name: 'Deploy stage: Implement' }));
    await waitFor(() => expect(current.stages[0].status).toBe('in_progress'));
    expect(calls).toHaveLength(1);
    expect(current.stages[1].status).toBe('pending');
    fireEvent.click(screen.getByRole('button', { name: 'Accept stage: Implement' }));
    await waitFor(() => expect(current.stages[0].status).toBe('done'));
    expect(current.stages[0].note).toContain('Implementation checked');
    expect(current.stages[0].note).toContain('report.md');
  } finally {
    cleanup();
  }
});

// Restart recovery through the real board: the original paused task waits for
// resume, resumes once, and never spawns a replacement task.
it('shows the restarted paused stage and resumes the original task once', async () => {
  const { createElement, useState } = await import('react');
  const { render, screen, fireEvent, waitFor, cleanup } = await import('@testing-library/react');
  const { BotGroupTaskBoard } =
    await import('../../src/modules/bot-shell/components/BotGroupTaskBoard');
  const restarted = goal();
  restarted.stages[0].status = 'in_progress';
  const original = {
    ...delivered(restarted, 0, { delivery: undefined }),
    id: 'original',
    status: 'paused',
    resumeHint: 'App restarted while paused',
  } as BotTaskRecord;
  const resumes: string[] = [];
  const creates: unknown[] = [];
  let records: BotTaskRecord[] = [
    original,
    { ...original, eventSeq: 0, updatedAt: 0 },
    { ...original, id: 'stale', createdAt: 0, eventSeq: 0 },
  ];
  function Host() {
    const [value, setValue] = useState(restarted);
    const [tasks, setTasks] = useState(records);
    records = tasks;
    return createElement(BotGroupTaskBoard, {
      language: 'zh',
      roomName: 'Release',
      members: ['Development', 'Review'],
      goalController: {
        goal: value,
        createGoal: () => value,
        addStage() {},
        setCriteria() {},
        cycleStageStatus() {},
        removeStage() {},
        clearGoal() {},
        buildGoalGrillPrompt: () => '',
        buildStrategyPivotPrompt: () => '',
        dismissStagnation() {},
        setStageStatus: (
          id: string,
          status: (typeof restarted.stages)[number]['status'],
          note?: string
        ) =>
          setValue((previous) => ({
            ...previous,
            stages: previous.stages.map((stage) =>
              stage.id === id ? { ...stage, status, note } : stage
            ),
          })),
      },
      taskMembers: members,
      tasksController: {
        tasks,
        error: null,
        createTask: async (input: unknown) => {
          creates.push(input);
          return undefined;
        },
        resumeTask: async (taskId: string) => {
          resumes.push(taskId);
          setTasks((previous) =>
            previous.map((task) => (task.id === taskId ? { ...task, status: 'running' } : task))
          );
        },
      },
    } as unknown as import('../../src/modules/bot-shell/components/BotGroupTaskBoard').BotGroupTaskBoardProps);
  }
  try {
    render(createElement(Host));
    expect(screen.getByRole('status').textContent).toContain('等你恢复 · 原任务保留');
    expect(screen.queryByRole('button', { name: '部署阶段: Implement' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: '部署阶段: Review' }) as HTMLButtonElement).disabled
    ).toBe(true);
    const resume = screen.getByRole('button', { name: '恢复阶段: Implement' });
    fireEvent.click(resume);
    fireEvent.click(resume);
    await waitFor(() => expect(records[0].status).toBe('running'));
    expect(resumes).toEqual(['original']);
    expect(creates).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '恢复阶段: Implement' })).toBeNull();
    expect(records.find((task) => task.id === 'stale')?.status).toBe('paused');
    expect(
      (screen.getByRole('button', { name: '部署阶段: Review' }) as HTMLButtonElement).disabled
    ).toBe(true);
  } finally {
    cleanup();
  }
});

it('shows pending approvals on the stage board and blocks resume until resolved', async () => {
  const { createElement } = await import('react');
  const { render, screen, fireEvent, cleanup } = await import('@testing-library/react');
  const { BotGroupTaskBoard } =
    await import('../../src/modules/bot-shell/components/BotGroupTaskBoard');
  const restarted = goal();
  restarted.stages[0].status = 'in_progress';
  const approving = {
    ...delivered(restarted, 0, { delivery: undefined }),
    id: 'approval',
    status: 'awaiting_approval',
    approvals: [{ id: 'ap-1', summary: 'Write files', requestedAt: 1 } as never],
  } as BotTaskRecord;
  const parked: BotTaskRecord = {
    ...delivered(restarted, 0, { delivery: undefined }),
    id: 'parked',
    status: 'paused',
  };
  const decisions: string[] = [];
  const resumes: string[] = [];
  try {
    render(
      createElement(BotGroupTaskBoard, {
        language: 'zh',
        roomName: 'Release',
        members: ['Development'],
        goalController: {
          goal: restarted,
          createGoal: () => restarted,
          addStage() {},
          setCriteria() {},
          cycleStageStatus() {},
          removeStage() {},
          clearGoal() {},
          buildGoalGrillPrompt: () => '',
          buildStrategyPivotPrompt: () => '',
          dismissStagnation() {},
          setStageStatus() {},
        },
        taskMembers: members,
        tasksController: {
          tasks: [approving, parked],
          error: null,
          resolveApproval: async (_taskId: string, _approvalId: string, decision: string) => {
            decisions.push(decision);
            return 'resolved' as const;
          },
          resumeTask: async (taskId: string) => {
            resumes.push(taskId);
          },
          createTask: async () => undefined,
        },
      } as unknown as import('../../src/modules/bot-shell/components/BotGroupTaskBoard').BotGroupTaskBoardProps)
    );
    expect(screen.getByText('Write files')).toBeTruthy();
    const resume = screen.queryByRole('button', { name: '恢复阶段: Implement' });
    expect(resume).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /批准这一步/ }));
    expect(decisions).toEqual(['approved']);
    expect(resumes).toEqual([]);
  } finally {
    cleanup();
  }
});
