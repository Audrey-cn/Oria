import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreGoal } from '../../src/modules/oria-shell/hooks/useOriaCoreGoal';
import { useOriaCorePermissionMode } from '../../src/modules/oria-shell/hooks/useOriaCorePermissionMode';
import { OriaCoreTurnQueueAuthority } from '../../src/modules/oria-shell/hooks/useOriaCoreTurnQueue';

const timeout = new Error('Oria Core JSON-RPC request session.mode.get timed out after 30000ms');
const ownerPending = new Error('Renderer 14 does not own Oria session first');
const timeoutTick = async () => {
  await act(async () => vi.advanceTimersByTimeAsync(5000).then(() => {}));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('workbench per-session reads', () => {
  it('drops a late goal refusal after switching the active session', async () => {
    const old = Promise.withResolvers<never>();
    const getGoalStatus = vi.fn(async () => ({ goal: null })).mockReturnValueOnce(old.promise);
    vi.stubGlobal('electronAPI', { oriaCore: { getGoalStatus } });
    const report = vi.fn();
    const { rerender } = renderHook((id: string) => useOriaCoreGoal(id, report), {
      initialProps: 'first',
    });
    await act(async () => rerender('second'));
    await act(async () => old.reject(new Error('Permission denied')));
    expect(report).not.toHaveBeenCalled();
  });

  it('recovers goal and permission reads once, while leaving writes alone', async () => {
    vi.useFakeTimers();
    const getGoalStatus = vi
      .fn(async () => ({ goal: { objective: 'Recovered' } }))
      .mockRejectedValueOnce(timeout);
    const getPermissionMode = vi
      .fn(async () => ({ currentModeId: 'default', availableModes: [] }))
      .mockRejectedValueOnce(ownerPending);
    const setPermissionMode = vi.fn().mockRejectedValue(timeout);
    const pauseGoal = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal('electronAPI', {
      oriaCore: { getGoalStatus, getPermissionMode, setPermissionMode, pauseGoal },
    });
    const report = vi.fn();
    const { result } = renderHook(() => ({
      mode: useOriaCorePermissionMode('first', report),
      goal: useOriaCoreGoal('first', report),
    }));
    await timeoutTick();
    expect(report).not.toHaveBeenCalled();
    expect(getGoalStatus).toHaveBeenCalledTimes(2);
    expect(getPermissionMode).toHaveBeenCalledTimes(2);
    expect(result.current.goal.snapshot?.objective).toBe('Recovered');
    expect(result.current.mode.state?.currentModeId).toBe('default');
    await act(async () => {
      expect(await result.current.mode.setMode('accept_edits')).toBe(false);
      expect(await result.current.goal.pause()).toBe(false);
    });
    await timeoutTick();
    expect(setPermissionMode).toHaveBeenCalledOnce();
    expect(pauseGoal).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(timeout.message);
  });

  it('keeps passive session reads quiet on an outage while user refreshes report failures', async () => {
    vi.useFakeTimers();
    const getGoalStatus = vi.fn().mockRejectedValue(ownerPending);
    const getPermissionMode = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal('electronAPI', { oriaCore: { getGoalStatus, getPermissionMode } });
    const report = vi.fn();
    const { result } = renderHook(() => ({
      mode: useOriaCorePermissionMode('first', report),
      goal: useOriaCoreGoal('first', report),
    }));
    await timeoutTick();
    expect(report).not.toHaveBeenCalled();
    expect(result.current.mode.state).toBeNull();
    await act(async () => {
      expect(await result.current.mode.refresh()).toBe(false);
      expect(await result.current.goal.refresh()).toBe(false);
    });
    expect(report).toHaveBeenCalledWith(ownerPending.message);
    expect(report).toHaveBeenCalledWith(timeout.message);
  });

  it('keeps canonical queue timeouts silent only for a background read', async () => {
    const reportError = vi.fn();
    const listTurnQueue = vi.fn().mockRejectedValue(timeout);
    const authority = new OriaCoreTurnQueueAuthority({
      reportError,
      listTurnQueue,
      enqueueTurn: vi.fn(),
      editQueuedTurn: vi.fn(),
      moveQueuedTurn: vi.fn(),
      removeQueuedTurn: vi.fn(),
      sendQueuedTurnNow: vi.fn(),
      resumeTurnQueue: vi.fn(),
      createIdempotencyKey: vi.fn(),
    });
    const target = { sessionId: 'first', profile: null };
    await authority.refresh(target, () => true, { background: true });
    expect(reportError).not.toHaveBeenCalled();
    await authority.refresh(target);
    expect(reportError).toHaveBeenCalledWith(timeout.message);
  });
});
