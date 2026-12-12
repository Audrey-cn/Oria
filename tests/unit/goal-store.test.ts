import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getGoal,
  setGoal,
  updateGoalStats,
  subscribeGoal,
  formatGoalDuration,
  GoalData,
} from '../../src/shared/goal-store';

function makeGoal(overrides: Partial<GoalData> = {}): GoalData {
  return {
    threadId: 't-1',
    objective: 'Test objective',
    status: 'running',
    tokenBudget: 1000,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

// Reset store state between tests by setting goal to null.
beforeEach(() => {
  setGoal(null);
});

describe('getGoal / setGoal', () => {
  it('returns null initially', () => {
    expect(getGoal()).toBeNull();
  });

  it('returns the value set by setGoal', () => {
    const goal = makeGoal();
    setGoal(goal);
    expect(getGoal()).toBe(goal);
  });

  it('returns null after setGoal(null)', () => {
    setGoal(makeGoal());
    setGoal(null);
    expect(getGoal()).toBeNull();
  });
});

describe('setGoal notifications', () => {
  it('notifies subscribers when goal changes', () => {
    const spy = vi.fn();
    subscribeGoal(spy);
    setGoal(makeGoal());
    expect(spy).toHaveBeenCalledTimes(1);
    setGoal(null);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('updateGoalStats', () => {
  it('merges stats into the current goal', () => {
    const goal = makeGoal({ tokensUsed: 10, status: 'running' });
    setGoal(goal);

    updateGoalStats({ tokensUsed: 42, status: 'completed' });

    const current = getGoal()!;
    expect(current.tokensUsed).toBe(42);
    expect(current.status).toBe('completed');
    // Other fields are preserved.
    expect(current.objective).toBe('Test objective');
  });

  it('updates the updatedAt timestamp', () => {
    const goal = makeGoal({ updatedAt: 1000 });
    setGoal(goal);

    const before = Date.now();
    updateGoalStats({ tokensUsed: 5 });
    const after = Date.now();

    const current = getGoal()!;
    expect(current.updatedAt).toBeGreaterThanOrEqual(before);
    expect(current.updatedAt).toBeLessThanOrEqual(after);
  });

  it('is a no-op when current goal is null', () => {
    // Ensure no crash when goal is null.
    updateGoalStats({ tokensUsed: 99 });
    expect(getGoal()).toBeNull();
  });

  it('notifies subscribers on stats update', () => {
    setGoal(makeGoal());
    const spy = vi.fn();
    subscribeGoal(spy);
    updateGoalStats({ turnsEvaluated: 3 });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('subscribeGoal', () => {
  it('returns an unsubscribe function that stops notifications', () => {
    const spy = vi.fn();
    const unsub = subscribeGoal(spy);

    setGoal(makeGoal());
    expect(spy).toHaveBeenCalledTimes(1);

    unsub();
    setGoal(null);
    // Should not be called again after unsubscribe.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('supports multiple subscribers independently', () => {
    const spy1 = vi.fn();
    const spy2 = vi.fn();
    const unsub1 = subscribeGoal(spy1);
    const unsub2 = subscribeGoal(spy2);

    setGoal(makeGoal());
    expect(spy1).toHaveBeenCalledTimes(1);
    expect(spy2).toHaveBeenCalledTimes(1);

    unsub1();
    setGoal(null);
    expect(spy1).toHaveBeenCalledTimes(1);
    expect(spy2).toHaveBeenCalledTimes(2);

    unsub2();
  });
});

describe('formatGoalDuration', () => {
  it('formats seconds correctly', () => {
    const goal = makeGoal({ createdAt: Date.now() - 30_000 });
    expect(formatGoalDuration(goal)).toMatch(/^\d+s$/);
  });

  it('formats minutes and seconds correctly', () => {
    const goal = makeGoal({ createdAt: Date.now() - 150_000 }); // 2m 30s
    const result = formatGoalDuration(goal);
    expect(result).toMatch(/^\d+m \d+s$/);
    expect(result).toMatch(/^2m 3\d?s$/);
  });

  it('formats hours and minutes correctly', () => {
    const goal = makeGoal({ createdAt: Date.now() - 3_720_000 }); // 1h 2m
    const result = formatGoalDuration(goal);
    expect(result).toMatch(/^\d+h \d+m$/);
    expect(result).toMatch(/^1h [12]m$/);
  });
});
