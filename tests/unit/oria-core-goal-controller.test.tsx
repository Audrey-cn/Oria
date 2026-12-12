import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OriaCoreGoalAuthority,
  isLikelyGoalIntent,
  useOriaCoreGoal,
  type OriaCoreGoalAuthorityPorts,
  type OriaCoreGoalTarget,
} from '../../src/modules/oria-shell/hooks/useOriaCoreGoal';
import type {
  OriaCoreGoalCommandReceiptView,
  OriaCoreGoalSetReceiptView,
  OriaCoreGoalSnapshotView,
} from '../../src/modules/oria-shell/model/types';

const target: OriaCoreGoalTarget = { sessionId: 'session-1' };

function goal(overrides: Partial<OriaCoreGoalSnapshotView> = {}): OriaCoreGoalSnapshotView {
  return {
    sessionId: 'session-1',
    objective: 'ship it',
    status: 'active',
    turnsUsed: 0,
    maxTurns: 20,
    pausedReason: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function ports(overrides: Partial<OriaCoreGoalAuthorityPorts> = {}): OriaCoreGoalAuthorityPorts {
  const status: OriaCoreGoalCommandReceiptView = { goal: null, notice: 'No goal set' };
  const set: OriaCoreGoalSetReceiptView = {
    goal: goal(),
    notice: 'Goal set',
    kickoffPrompt: 'ship it',
  };
  return {
    getGoalStatus: vi.fn(async () => status),
    setGoal: vi.fn(async () => set),
    draftGoal: vi.fn(async () => set),
    pauseGoal: vi.fn(async () => ({ goal: goal({ status: 'paused' }), notice: 'Goal pause' })),
    resumeGoal: vi.fn(async () => ({ goal: goal({ status: 'active' }), notice: 'Goal resume' })),
    clearGoal: vi.fn(async () => ({ goal: null, notice: 'Goal clear' })),
    reportError: vi.fn(),
    ...overrides,
  };
}

describe('OriaCoreGoalAuthority', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  it('sets a goal, commits the Hermes snapshot, and returns the kickoff prompt', async () => {
    const authorityPorts = ports();
    const authority = new OriaCoreGoalAuthority(authorityPorts);

    await expect(authority.set(target, 'ship it')).resolves.toBe('ship it');

    expect(authorityPorts.setGoal).toHaveBeenCalledWith({
      sessionId: 'session-1',
      objective: 'ship it',
    });
    expect(authority.getSnapshot(target)).toEqual(goal());
  });

  it('drafts a goal with the Hermes-owned contract drafter and commits the receipt', async () => {
    const authorityPorts = {
      ...ports(),
      draftGoal: vi.fn(async () => ({
        goal: goal({ objective: 'ship it with checks' }),
        notice: 'Goal drafted',
        kickoffPrompt: 'ship it with checks',
      })),
    };
    const authority = new OriaCoreGoalAuthority(authorityPorts as any);

    await expect((authority as any).draft(target, 'ship it')).resolves.toBe('ship it with checks');

    expect(authorityPorts.draftGoal).toHaveBeenCalledWith({
      sessionId: 'session-1',
      objective: 'ship it',
    });
    expect(authority.getSnapshot(target)).toEqual(goal({ objective: 'ship it with checks' }));
  });

  it('maps pause, resume, and clear receipts into the latest snapshot', async () => {
    const authority = new OriaCoreGoalAuthority(ports());

    await expect(authority.pause(target)).resolves.toBe(true);
    expect(authority.getSnapshot(target)).toMatchObject({ status: 'paused' });
    await expect(authority.resume(target)).resolves.toBe(true);
    expect(authority.getSnapshot(target)).toMatchObject({ status: 'active' });
    await expect(authority.clear(target)).resolves.toBe(true);
    expect(authority.getSnapshot(target)).toBeNull();
  });

  it('suppresses stale status responses after a newer setGoal has committed', async () => {
    const slowStatus = deferred<OriaCoreGoalCommandReceiptView>();
    const authority = new OriaCoreGoalAuthority(
      ports({
        getGoalStatus: vi.fn(() => slowStatus.promise),
        setGoal: vi.fn(async () => ({
          goal: goal({ objective: 'new goal' }),
          notice: 'Goal set',
          kickoffPrompt: 'new goal',
        })),
      })
    );

    const staleRefresh = authority.refresh(target);
    await authority.set(target, 'new goal');
    slowStatus.resolve({ goal: goal({ objective: 'old goal' }), notice: 'Goal status' });

    await expect(staleRefresh).resolves.toBe(false);
    expect(authority.getSnapshot(target)).toMatchObject({ objective: 'new goal' });
  });

  it('reports rejected mutations and preserves the last committed snapshot', async () => {
    const authorityPorts = ports({
      setGoal: vi.fn(async () => ({
        goal: goal(),
        notice: 'Goal set',
        kickoffPrompt: 'ship it',
      })),
      pauseGoal: vi.fn().mockRejectedValue(new Error('Hermes unavailable')),
    });
    const authority = new OriaCoreGoalAuthority(authorityPorts);
    await authority.set(target, 'ship it');

    await expect(authority.pause(target)).resolves.toBe(false);

    expect(authority.getSnapshot(target)).toEqual(goal());
    expect(authorityPorts.reportError).toHaveBeenCalledWith('Hermes unavailable');
  });
});

describe('isLikelyGoalIntent', () => {
  it('detects explicit goal-like drafts without treating ordinary chat as a goal', () => {
    expect(isLikelyGoalIntent('Goal: migrate the Hermes composer controls')).toBe(true);
    expect(isLikelyGoalIntent('目标：把权限模式接进 Hermes 前端')).toBe(true);
    expect(isLikelyGoalIntent('Please make this our goal for the next run')).toBe(true);
    expect(isLikelyGoalIntent('Can you explain how this component works?')).toBe(false);
    expect(isLikelyGoalIntent('/source inspect the app')).toBe(false);
  });
});

describe('useOriaCoreGoal', () => {
  let renderer: RenderedTree | null = null;
  let latest: ReturnType<typeof useOriaCoreGoal> | null = null;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: ports({
          getGoalStatus: vi.fn(async () => ({ goal: goal(), notice: 'Goal status' })),
        }),
      },
    });
    latest = null;
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    vi.unstubAllGlobals();
  });

  function Probe({ sessionId }: { sessionId: string | null }) {
    latest = useOriaCoreGoal(sessionId, vi.fn());
    return null;
  }

  it('refreshes the active public session and exposes the snapshot', async () => {
    await act(async () => {
      renderer = create(<Probe sessionId="session-1" />);
    });

    await act(async () => {
      await latest!.refresh();
    });

    expect(window.electronAPI.oriaCore.getGoalStatus).toHaveBeenCalledWith({
      sessionId: 'session-1',
    });
    expect(latest!.snapshot).toEqual(goal());
  });

  it('updates snapshots after switching to a different public session', async () => {
    window.electronAPI.oriaCore.getGoalStatus = vi.fn(async ({ sessionId }) => ({
      goal: goal({ sessionId, objective: `goal for ${sessionId}` }),
      notice: 'Goal status',
    }));

    await act(async () => {
      renderer = create(<Probe sessionId="session-1" />);
    });
    await act(async () => {
      renderer!.update(<Probe sessionId="session-2" />);
    });
    await act(async () => {
      await latest!.refresh();
    });

    expect(latest!.snapshot).toMatchObject({
      sessionId: 'session-2',
      objective: 'goal for session-2',
    });
  });
});
