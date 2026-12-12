import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildGoalGrillPrompt,
  buildStrategyPivotPrompt,
  createGroupGoal,
  evaluateGroupStagnation,
  readGroupGoal,
  removeGroupGoal,
  resetGroupGoalStorage,
  saveGroupGoal,
  setGroupGoalStageStatus,
  type GroupGoalRecord,
} from '../../src/modules/bot-shell/model/groupGoalState';

const storageKey = 'new-cc-bot-group-goals:v1';
const goalFixture = (): GroupGoalRecord => ({
  version: 0,
  goalId: 'goal-1',
  roomId: 'room-1',
  title: 'Ship the prototype',
  criteria: ['Keyboard flow works', 'Owner reviews evidence'],
  stages: [
    {
      id: 'research',
      title: 'Collect evidence',
      ownerBot: 'Ada',
      status: 'pending',
      updatedAt: 10,
    },
    { id: 'build', title: 'Build prototype', ownerBot: 'Lin', status: 'pending', updatedAt: 10 },
  ],
  status: 'active',
  stagnationCount: 0,
  lastProgressAt: 10,
  updatedAt: 10,
});

beforeEach(() => resetGroupGoalStorage());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetGroupGoalStorage();
});

describe('group goal creation and stage transitions', () => {
  it('creates aligning goals without treating an empty stage list as complete', () => {
    const goal = createGroupGoal(
      'room-1',
      { title: '  Ship it  ', criteria: ['  Working demo ', ''] },
      50
    );
    expect(goal).toMatchObject({
      roomId: 'room-1',
      title: 'Ship it',
      criteria: ['Working demo'],
      stages: [],
      status: 'aligning',
      stagnationCount: 0,
      lastProgressAt: 50,
      updatedAt: 50,
    });
    expect(goal.goalId).toBeTruthy();
    expect(evaluateGroupStagnation(goal, { noStageProgress: true, now: 60 }).status).toBe(
      'aligning'
    );
  });

  it('creates distinct pending stages and does not mutate or retain caller arrays', () => {
    const input = {
      title: 'Ship it',
      criteria: ['demo'],
      stages: [{ title: '  Research ', ownerBot: 'Ada' }],
    };
    const goal = createGroupGoal('room-1', input, 50);
    expect(goal.status).toBe('active');
    expect(goal.stages[0]).toMatchObject({
      title: 'Research',
      ownerBot: 'Ada',
      status: 'pending',
      updatedAt: 50,
    });
    expect(goal.stages[0].id).toBeTruthy();
    input.criteria.push('later');
    input.stages[0].title = 'changed';
    expect(goal.criteria).toEqual(['demo']);
    expect(goal.stages[0].title).toBe('Research');
    expect(createGroupGoal('room-1', input, 50).goalId).not.toBe(goal.goalId);
  });

  it.each([
    ['pending', 'in_progress', true],
    ['pending', 'done', true],
    ['blocked', 'in_progress', true],
    ['in_progress', 'done', true],
    ['in_progress', 'in_progress', false],
    ['done', 'done', false],
    ['done', 'in_progress', false],
    ['in_progress', 'blocked', false],
    ['blocked', 'pending', false],
  ] as const)('counts %s -> %s as progress: %s', (from, to, progress) => {
    const goal = goalFixture();
    goal.stages[0].status = from;
    goal.status = 'stagnated';
    goal.stagnationCount = 3;
    goal.stagnationReason = { code: 'attempts_without_progress', params: { count: 3 } };
    const before = structuredClone(goal);
    const next = setGroupGoalStageStatus(goal, 'research', to, 'Evidence', 100);
    expect(next.stages[0]).toMatchObject({ status: to, note: 'Evidence' });
    expect(next.lastProgressAt).toBe(progress ? 100 : 10);
    expect(next.stagnationCount).toBe(progress ? 0 : 3);
    expect(next.status).toBe(progress ? 'active' : 'stagnated');
    expect(next.stagnationReason).toEqual(progress ? undefined : goal.stagnationReason);
    expect(goal).toEqual(before);
  });

  it('does not refresh the stage progress timestamp on repeated statuses or note edits', () => {
    const goal = goalFixture();
    goal.stages[0] = { ...goal.stages[0], status: 'in_progress', note: 'Old', updatedAt: 10 };
    const next = setGroupGoalStageStatus(goal, 'research', 'in_progress', 'New note', 100);
    expect(next.updatedAt).toBe(100);
    expect(next.stages[0].updatedAt).toBe(10);
    expect(next.lastProgressAt).toBe(10);
    expect(evaluateGroupStagnation(next, { now: 110 }).lastProgressAt).toBe(10);
  });

  it('completes only all done nonempty stages and reopens completed goals', () => {
    const first = setGroupGoalStageStatus(goalFixture(), 'research', 'done', undefined, 20);
    expect(first.status).toBe('active');
    const complete = setGroupGoalStageStatus(first, 'build', 'done', 'Verified', 30);
    expect(complete).toMatchObject({ status: 'completed', stagnationCount: 0, lastProgressAt: 30 });
    expect(setGroupGoalStageStatus(complete, 'build', 'pending', undefined, 40).status).toBe(
      'active'
    );
    expect(setGroupGoalStageStatus(complete, 'build', 'in_progress', undefined, 40).status).toBe(
      'active'
    );
  });

  it('does not reinterpret a reopened done stage as fresh progress on the next run', () => {
    const goal = goalFixture();
    goal.stages = goal.stages.map((stage) => ({ ...stage, status: 'done' as const }));
    goal.status = 'completed';
    const reopened = setGroupGoalStageStatus(goal, 'research', 'in_progress', undefined, 40);
    expect(evaluateGroupStagnation(reopened, { now: 50 }).lastProgressAt).toBe(10);
  });

  it('leaves unknown stages and exact repeated updates untouched', () => {
    const goal = goalFixture();
    expect(setGroupGoalStageStatus(goal, 'missing', 'done', undefined, 20)).toBe(goal);
    expect(setGroupGoalStageStatus(goal, 'research', 'pending', undefined, 20)).toBe(goal);
  });
});

describe('group goal stagnation', () => {
  it.each([
    { runFailed: true },
    { noStageProgress: true },
    { runFailed: true, noStageProgress: true },
  ])('increments once per stalled signal and pivots at two: %j', (signal) => {
    const goal = goalFixture();
    const first = evaluateGroupStagnation(goal, { ...signal, now: 20 });
    expect(first).toMatchObject({ status: 'active', stagnationCount: 1, lastProgressAt: 10 });
    const second = evaluateGroupStagnation(first, { ...signal, now: 30 });
    expect(second).toMatchObject({ status: 'stagnated', stagnationCount: 2, lastProgressAt: 10 });
    expect(second.stagnationReason).toBeTruthy();
    expect(goal.stagnationCount).toBe(0);
  });

  it('resets stalls on explicit progress and starts a fresh two-stall sequence', () => {
    const stale = {
      ...goalFixture(),
      status: 'stagnated' as const,
      stagnationCount: 5,
      stagnationReason: { code: 'attempts_without_progress' as const, params: { count: 5 } },
    };
    const progress = evaluateGroupStagnation(stale, { noStageProgress: false, now: 50 });
    expect(progress).toMatchObject({ status: 'active', stagnationCount: 0, lastProgressAt: 50 });
    expect(progress.stagnationReason).toBeUndefined();
    const first = evaluateGroupStagnation(progress, { noStageProgress: true, now: 60 });
    expect(first.status).toBe('active');
    expect(evaluateGroupStagnation(first, { noStageProgress: true, now: 70 }).status).toBe(
      'stagnated'
    );
  });

  it('counts a failed attempt even with a stage change', () => {
    const goal = { ...goalFixture(), stages: [], status: 'aligning' as const, stagnationCount: 2 };
    expect(
      evaluateGroupStagnation(goal, { noStageProgress: false, runFailed: true, now: 50 })
    ).toMatchObject({
      status: 'stagnated',
      stagnationCount: 3,
      lastProgressAt: 10,
    });
  });

  it('recognizes newer advanced stage timestamps once and not an already active stage every turn', () => {
    const goal = goalFixture();
    goal.stages[0] = { ...goal.stages[0], status: 'in_progress', updatedAt: 30 };
    goal.stagnationCount = 1;
    const next = evaluateGroupStagnation(goal, { now: 40 });
    expect(next).toMatchObject({ lastProgressAt: 40, stagnationCount: 0 });
    expect(evaluateGroupStagnation(next, { noStageProgress: true, now: 50 }).stagnationCount).toBe(
      1
    );
    expect(evaluateGroupStagnation(next, { now: 50 }).lastProgressAt).toBe(40);
  });

  it('does not override explicit no-progress signals with stage timestamps', () => {
    const goal = goalFixture();
    goal.stages[0] = { ...goal.stages[0], status: 'done', updatedAt: 30 };
    expect(evaluateGroupStagnation(goal, { noStageProgress: true, now: 40 }).stagnationCount).toBe(
      1
    );
  });

  it('counts a failed attempt once even when a stage advanced', () => {
    const goal = goalFixture();
    goal.status = 'stagnated';
    goal.stagnationCount = 3;
    goal.stages[0] = { ...goal.stages[0], status: 'done', updatedAt: 30 };
    expect(evaluateGroupStagnation(goal, { runFailed: true, now: 40 })).toMatchObject({
      status: 'stagnated',
      stagnationCount: 4,
      lastProgressAt: 10,
    });
  });

  it('records the time of completion when all stages advanced before evaluation', () => {
    const goal = goalFixture();
    goal.stages = goal.stages.map((stage) => ({ ...stage, status: 'done', updatedAt: 30 }));
    expect(evaluateGroupStagnation(goal, { now: 40 })).toMatchObject({
      status: 'completed',
      lastProgressAt: 40,
      updatedAt: 40,
    });
  });

  it('does not infer stage progress from a summary or a blocked stage timestamp', () => {
    const goal = goalFixture();
    goal.stages[0] = { ...goal.stages[0], status: 'blocked', updatedAt: 30 };
    goal.stagnationCount = 1;
    expect(
      evaluateGroupStagnation(goal, { summaryText: 'Everything is complete!', now: 40 })
    ).toMatchObject({
      status: 'active',
      stagnationCount: 1,
      lastProgressAt: 10,
    });
  });

  it('keeps verified completion stable despite failure signals and clears stale pivot state', () => {
    const goal = goalFixture();
    goal.stages = goal.stages.map((stage) => ({ ...stage, status: 'done' as const }));
    goal.status = 'completed';
    goal.stagnationCount = 9;
    goal.stagnationReason = { code: 'attempts_without_progress', params: { count: 9 } };
    const before = structuredClone(goal);
    const next = evaluateGroupStagnation(goal, { runFailed: true, noStageProgress: true, now: 40 });
    expect(next).toMatchObject({ status: 'completed', stagnationCount: 0 });
    expect(next.stagnationReason).toBeUndefined();
    expect(goal).toEqual(before);
  });
});

describe('group goal persistence', () => {
  it('migrates legacy hints to a structured reason and does not persist fixed English copy', () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        'room-1': {
          ...goalFixture(),
          version: undefined,
          status: 'stagnated',
          stagnationCount: 2,
          strategyPivotHint: 'Repeated attempts have not advanced a stage.',
        },
      })
    );
    const goal = readGroupGoal('room-1')!;
    expect(goal).toMatchObject({
      version: 0,
      stagnationReason: { code: 'attempts_without_progress', params: { count: 2 } },
    });
    saveGroupGoal(goal);
    expect(localStorage.getItem(storageKey)).not.toContain('Repeated attempts');
    expect(buildStrategyPivotPrompt(goal, [], 'zh')).toContain('连续 2 次');
  });
  it('rejects stale compare-and-set writes and deletions without losing external edits', () => {
    saveGroupGoal(goalFixture());
    const stale = readGroupGoal('room-1')!;
    saveGroupGoal({ ...stale, criteria: ['External acceptance check'] });
    expect(saveGroupGoal({ ...stale, title: 'Stale title' }).status).toBe('conflict');
    expect(removeGroupGoal('room-1', stale).status).toBe('conflict');
    expect(readGroupGoal('room-1')).toMatchObject({
      version: 2,
      criteria: ['External acceptance check'],
      title: 'Ship the prototype',
    });
  });

  it('persists per room, reloads external edits, deletes one room, and resets storage', () => {
    const first = goalFixture();
    const second = { ...goalFixture(), roomId: 'room-2', goalId: 'goal-2' };
    saveGroupGoal(first);
    saveGroupGoal(second);
    expect(readGroupGoal('room-1')).toEqual({ ...first, version: 1 });
    expect(readGroupGoal('room-2')).toEqual({ ...second, version: 1 });
    const persisted = JSON.parse(localStorage.getItem(storageKey)!);
    persisted['room-1'].title = 'External edit';
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    expect(readGroupGoal('room-1')?.title).toBe('External edit');
    removeGroupGoal('room-1');
    expect(readGroupGoal('room-1')).toBeNull();
    expect(readGroupGoal('room-2')).toEqual({ ...second, version: 1 });
    resetGroupGoalStorage();
    expect(readGroupGoal('room-2')).toBeNull();
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it('does not expose mutable cached records to callers', () => {
    saveGroupGoal(goalFixture());
    const first = readGroupGoal('room-1')!;
    first.stages[0].title = 'Caller changed';
    first.criteria.push('Caller criterion');
    expect(readGroupGoal('room-1')?.stages[0].title).toBe('Collect evidence');
    expect(readGroupGoal('room-1')?.criteria).toHaveLength(2);
  });

  it.each(['{broken', '[]', 'null', '42', '"text"'])(
    'tolerates malformed JSON or envelopes and recovers on save: %s',
    (raw) => {
      localStorage.setItem(storageKey, raw);
      expect(readGroupGoal('room-1')).toBeNull();
      expect(() => removeGroupGoal('missing')).not.toThrow();
      saveGroupGoal(goalFixture());
      expect(readGroupGoal('room-1')?.title).toBe('Ship the prototype');
    }
  );

  it.each([
    { status: 'imaginary' },
    { roomId: 'wrong-room' },
    { criteria: 'text' },
    { stages: {} },
    { stagnationCount: -1 },
    { updatedAt: 'yesterday' },
    { title: '' },
    { stages: [{ id: 'x', title: 'Stage', status: 'imaginary', updatedAt: 10 }] },
    { stages: [{ id: 'x', title: 'Stage', status: 'pending', ownerBot: 7, updatedAt: 10 }] },
  ])('ignores invalid records without losing valid rooms: %j', (invalid) => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        'room-1': { ...goalFixture(), ...invalid },
        'room-2': { ...goalFixture(), roomId: 'room-2' },
      })
    );
    expect(readGroupGoal('room-1')).toBeNull();
    expect(readGroupGoal('room-2')?.title).toBe('Ship the prototype');
    saveGroupGoal({ ...goalFixture(), roomId: 'room-3' });
    expect(readGroupGoal('room-2')).not.toBeNull();
  });

  it('uses fallback memory on write failure, keeps other rooms, and respects later external writes', () => {
    saveGroupGoal({ ...goalFixture(), roomId: 'room-2' });
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => saveGroupGoal(goalFixture())).not.toThrow();
    expect(readGroupGoal('room-1')?.title).toBe('Ship the prototype');
    expect(readGroupGoal('room-2')).not.toBeNull();
    removeGroupGoal('room-2');
    expect(readGroupGoal('room-2')).toBeNull();
    write.mockRestore();
    localStorage.setItem(
      storageKey,
      JSON.stringify({ 'room-1': { ...goalFixture(), title: 'External authority' } })
    );
    expect(readGroupGoal('room-1')?.title).toBe('External authority');
  });

  it('survives throwing read access, delete access, and resets fallback memory', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => saveGroupGoal(goalFixture())).not.toThrow();
    expect(readGroupGoal('room-1')).toEqual({ ...goalFixture(), version: 1 });
    expect(() => resetGroupGoalStorage()).not.toThrow();
    expect(readGroupGoal('room-1')).toBeNull();
  });

  it('works in SSR without window and with unavailable localStorage', () => {
    vi.stubGlobal('window', undefined);
    expect(readGroupGoal('room-1')).toBeNull();
    expect(() => saveGroupGoal(goalFixture())).not.toThrow();
    expect(readGroupGoal('room-1')).toEqual({ ...goalFixture(), version: 1 });
    removeGroupGoal('room-1');
    expect(readGroupGoal('room-1')).toBeNull();
    vi.unstubAllGlobals();
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('disabled');
    });
    expect(() => saveGroupGoal(goalFixture())).not.toThrow();
    expect(readGroupGoal('room-1')).toEqual({ ...goalFixture(), version: 1 });
  });
});

describe('localized group goal prompts', () => {
  it.each(['zh', 'en'] as const)(
    'includes contextual goals, criteria, stages, owners and members in %s',
    (language) => {
      const goal = goalFixture();
      const grill = buildGoalGrillPrompt(goal, 'Launch room', ['Ada', 'Lin'], language);
      const pivot = buildStrategyPivotPrompt(
        {
          ...goal,
          stagnationReason: {
            code: 'attempts_without_progress',
            params: { count: 2, latestResult: 'Repeated timeout' },
          },
        },
        ['Ada', 'Lin'],
        language
      );
      for (const prompt of [grill, pivot]) {
        for (const text of [
          'Ship the prototype',
          'Keyboard flow works',
          'Collect evidence',
          'Ada',
          'Lin',
        ])
          expect(prompt).toContain(text);
      }
      expect(grill).toContain('Launch room');
      expect(pivot).toContain('Repeated timeout');
      if (language === 'zh') {
        expect(grill).toMatch(/验收|成功标准/);
        expect(grill).toContain('阻塞');
        expect(pivot).toContain('最小');
        expect(pivot).toMatch(/替代|不同/);
      } else {
        expect(grill).toMatch(/success criteria/i);
        expect(grill).toMatch(/blockers/i);
        expect(pivot).toMatch(/smallest verifiable next action/i);
        expect(pivot).toMatch(/alternative strategy/i);
      }
    }
  );

  it.each(['zh', 'en'] as const)('handles absent goals and members in %s', (language) => {
    const prompt = buildGoalGrillPrompt(null, '', [], language);
    const pivot = buildStrategyPivotPrompt(
      { ...goalFixture(), stages: [], criteria: [] },
      [],
      language
    );
    expect(prompt.trim()).not.toBe('');
    expect(pivot.trim()).not.toBe('');
    expect(prompt).not.toMatch(/undefined|null/);
    expect(pivot).not.toMatch(/undefined|null/);
  });
});
