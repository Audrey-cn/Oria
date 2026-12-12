import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentMailboxBus } from './agent-mailbox';
import { ReactiveScheduler } from './reactive-scheduler';

describe('ReactiveScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers a single wakeup at the deadline and removes it from the pending list', () => {
    const mailbox = new AgentMailboxBus();
    const onFire = vi.fn(() => mailbox.pendingCount('worker'));
    const scheduler = new ReactiveScheduler({ mailbox, onFire });
    const timer = scheduler.scheduleTimer({
      ownerId: 'worker',
      durationSeconds: 2,
      prompt: 'Resume',
    });

    expect(timer.fireAtMs).toBe(3_000);
    vi.advanceTimersByTime(1_999);
    expect(mailbox.pendingCount('worker')).toBe(0);
    expect(onFire).not.toHaveBeenCalled();
    expect(scheduler.list('worker')).toEqual([
      { ...timer, ownerId: 'worker', prompt: 'Resume', timerCondition: 'never' },
    ]);

    vi.advanceTimersByTime(1);
    expect(onFire).toHaveBeenCalledExactlyOnceWith({
      ...timer,
      ownerId: 'worker',
      prompt: 'Resume',
      timerCondition: 'never',
    });
    expect(onFire).toHaveReturnedWith(1);
    expect(mailbox.drain('worker')).toEqual([
      expect.objectContaining({ from: timer.scheduleId, priority: 'high', content: 'Resume' }),
    ]);
    expect(scheduler.list()).toEqual([]);
  });

  it('cancels wakeups only for the matching owner and sender and clears timers on disposal', () => {
    const onFire = vi.fn();
    const scheduler = new ReactiveScheduler({ onFire });
    const input = { ownerId: 'worker', durationSeconds: 2, prompt: 'Resume' };
    const any = scheduler.scheduleTimer({ ...input, timerCondition: 'any' });
    const specific = scheduler.scheduleTimer({ ...input, timerCondition: 'lead' });
    const always = scheduler.scheduleTimer(input);
    const otherOwner = scheduler.scheduleTimer({
      ...input,
      ownerId: 'reviewer',
      timerCondition: 'any',
    });

    expect(scheduler.notifyIncomingMessage('worker', 'peer')).toBe(1);
    expect(scheduler.cancel(any.scheduleId)).toBe(false);
    expect(scheduler.list('worker').map((timer) => timer.scheduleId)).toEqual([
      specific.scheduleId,
      always.scheduleId,
    ]);
    expect(scheduler.notifyIncomingMessage('worker', 'lead')).toBe(1);
    expect(scheduler.cancel(otherOwner.scheduleId, 'worker')).toBe(false);
    expect(scheduler.cancel(otherOwner.scheduleId, 'reviewer')).toBe(true);
    expect(scheduler.list().map((timer) => timer.scheduleId)).toEqual([always.scheduleId]);

    scheduler.dispose();
    vi.advanceTimersByTime(2_000);
    expect(scheduler.list()).toEqual([]);
    expect(onFire).not.toHaveBeenCalled();
    expect(() => scheduler.scheduleTimer(input)).toThrow(/disposed/);
  });
});
