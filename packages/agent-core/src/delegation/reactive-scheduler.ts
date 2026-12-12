/**
 * reactive-scheduler — zero-polling timer primitive for agent wakeups.
 *
 * A timer normally wakes its owner when it fires. When `timerCondition` is
 * `"any"` (or a specific sender id), an incoming message cancels the timer
 * early so the agent reacts to the real message instead of a stale wakeup.
 */

import type { AgentMailboxBus } from './agent-mailbox';

export type TimerCondition = 'never' | 'any' | (string & {});

export interface ScheduleTimerInput {
  ownerId: string;
  durationSeconds: number;
  prompt: string;
  /** `"never"` (default) or `"any"` / a sender id that cancels this timer early. */
  timerCondition?: TimerCondition;
}

export interface ScheduledTimer {
  scheduleId: string;
  ownerId: string;
  prompt: string;
  timerCondition: TimerCondition;
  fireAtMs: number;
}

export interface ReactiveSchedulerOptions {
  mailbox?: AgentMailboxBus;
  /** Observability hook invoked whenever a timer fires (after mailbox delivery). */
  onFire?: (timer: ScheduledTimer) => void;
}

interface TimerEntry {
  record: ScheduledTimer;
  handle: ReturnType<typeof setTimeout>;
}

function unrefTimer(handle: ReturnType<typeof setTimeout>): void {
  (handle as { unref?: () => void }).unref?.();
}

export class ReactiveScheduler {
  private readonly options: ReactiveSchedulerOptions;
  private readonly timers = new Map<string, TimerEntry>();
  private seq = 0;
  private disposed = false;

  constructor(options: ReactiveSchedulerOptions = {}) {
    this.options = options;
  }

  scheduleTimer(input: ScheduleTimerInput): { scheduleId: string; fireAtMs: number } {
    if (this.disposed) throw new Error('ReactiveScheduler has been disposed.');
    const ownerId = typeof input.ownerId === 'string' ? input.ownerId.trim() : '';
    if (!ownerId) throw new Error('scheduleTimer requires a non-empty "ownerId".');
    if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0) {
      throw new Error('scheduleTimer requires a positive "durationSeconds".');
    }
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!prompt) throw new Error('scheduleTimer requires a non-empty "prompt".');
    const timerCondition = input.timerCondition ?? 'never';
    if (typeof timerCondition !== 'string' || !timerCondition.trim()) {
      throw new Error('scheduleTimer "timerCondition" must be "never", "any", or a sender id.');
    }

    this.seq += 1;
    const scheduleId = `timer-${this.seq}`;
    const fireAtMs = Date.now() + Math.round(input.durationSeconds * 1000);
    const record: ScheduledTimer = { scheduleId, ownerId, prompt, timerCondition, fireAtMs };
    const handle = setTimeout(() => this.fire(scheduleId), Math.max(0, fireAtMs - Date.now()));
    unrefTimer(handle);
    this.timers.set(scheduleId, { record, handle });
    return { scheduleId, fireAtMs };
  }

  /** Cancel timers for `ownerId` that were waiting on `"any"` or this exact sender. */
  notifyIncomingMessage(ownerId: string, senderId: string): number {
    let cancelled = 0;
    for (const [scheduleId, entry] of [...this.timers]) {
      const condition = entry.record.timerCondition;
      if (entry.record.ownerId !== ownerId || condition === 'never') continue;
      if (condition === 'any' || condition === senderId) {
        clearTimeout(entry.handle);
        this.timers.delete(scheduleId);
        cancelled += 1;
      }
    }
    return cancelled;
  }

  list(ownerId?: string): ScheduledTimer[] {
    return [...this.timers.values()]
      .map((entry) => entry.record)
      .filter((record) => ownerId === undefined || record.ownerId === ownerId)
      .map((record) => ({ ...record }));
  }

  /** Cancel a timer. With `ownerId`, only that owner's timers can be cancelled. */
  cancel(scheduleId: string, ownerId?: string): boolean {
    const entry = this.timers.get(scheduleId);
    if (!entry) return false;
    if (ownerId !== undefined && entry.record.ownerId !== ownerId) return false;
    clearTimeout(entry.handle);
    this.timers.delete(scheduleId);
    return true;
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.timers.values()) {
      clearTimeout(entry.handle);
      unrefTimer(entry.handle);
    }
    this.timers.clear();
  }

  private fire(scheduleId: string): void {
    const entry = this.timers.get(scheduleId);
    if (!entry || this.disposed) return;
    this.timers.delete(scheduleId);
    this.options.mailbox?.send({
      from: scheduleId,
      to: entry.record.ownerId,
      priority: 'high',
      content: entry.record.prompt,
    });
    this.options.onFire?.({ ...entry.record });
  }
}
