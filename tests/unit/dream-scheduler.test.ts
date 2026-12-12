import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDreamScheduler } from '../../electron/modules/memory/dream-scheduler';

const minute = 60_000;
const hour = 60 * minute;
const lightDream = {
  getSettings: () => ({ dreamConsolidationMode: 'light-model' as const }),
  countNewMemories: () => 5,
};

describe('idle Dream scheduling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 6, 9));
  });
  afterEach(() => vi.useRealTimers());

  it('starts after ten idle minutes and measures idle time from the end of an active turn', async () => {
    const runDream = vi.fn();
    const scheduler = createDreamScheduler({ ...lightDream, getEnabled: () => true, runDream });
    await vi.advanceTimersByTimeAsync(9 * minute);
    const endTurn = scheduler.beginTurn();
    await vi.advanceTimersByTimeAsync(20 * minute);
    expect(runDream).not.toHaveBeenCalled();
    endTurn();
    await vi.advanceTimersByTimeAsync(10 * minute - 1);
    expect(runDream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(runDream).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('suppresses Dream while the persisted flag is false and re-arms on enable', async () => {
    let autoDreamEnabled = false;
    const runDream = vi.fn();
    const scheduler = createDreamScheduler({
      ...lightDream,
      getEnabled: () => autoDreamEnabled,
      runDream,
      idleMs: 100,
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runDream).not.toHaveBeenCalled();
    autoDreamEnabled = true;
    scheduler.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(runDream).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('honors the six-hour minimum across midnight even for failed attempts', async () => {
    vi.setSystemTime(new Date(2026, 11, 6, 23));
    const runDream = vi.fn().mockRejectedValueOnce(new Error('Vault unavailable'));
    const scheduler = createDreamScheduler({
      ...lightDream,
      getEnabled: () => true,
      runDream,
      idleMs: 100,
    });
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(6 * hour - 1);
    expect(runDream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runDream).toHaveBeenCalledTimes(2);
    scheduler.dispose();
  });

  it('honors the configured minimum interval and the desktop input idle time', async () => {
    vi.setSystemTime(new Date(2026, 11, 6, 23, 59, 59, 650));
    const runDream = vi.fn();
    const start = Date.now();
    const scheduler = createDreamScheduler({
      ...lightDream,
      getEnabled: () => true,
      runDream,
      idleMs: 100,
      minIntervalMs: 500,
      getSystemIdleMs: () => Math.max(0, Date.now() - start - 50),
    });
    await vi.advanceTimersByTimeAsync(149);
    expect(runDream).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(runDream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(runDream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runDream).toHaveBeenCalledTimes(2);
    scheduler.dispose();
  });

  it('aborts a running Dream on new work and waits for all turns to finish', async () => {
    vi.setSystemTime(new Date(2026, 11, 6, 23, 59, 59, 800));
    let signal: AbortSignal | undefined;
    const runDream = vi.fn((currentSignal: AbortSignal) => {
      signal = currentSignal;
      return new Promise<void>((resolve) =>
        currentSignal.addEventListener('abort', () => resolve(), { once: true })
      );
    });
    const scheduler = createDreamScheduler({
      ...lightDream,
      getEnabled: () => true,
      runDream,
      idleMs: 100,
      minIntervalMs: 200,
    });
    await vi.advanceTimersByTimeAsync(100);
    const endFirst = scheduler.beginTurn();
    const endSecond = scheduler.beginTurn();
    expect(signal?.aborted).toBe(true);
    endFirst();
    endFirst();
    await vi.advanceTimersByTimeAsync(300);
    expect(runDream).toHaveBeenCalledTimes(1);
    endSecond();
    await vi.advanceTimersByTimeAsync(100);
    expect(runDream).toHaveBeenCalledTimes(2);
    scheduler.dispose();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the pending timer and ignores refresh after dispose', async () => {
    const runDream = vi.fn();
    const scheduler = createDreamScheduler({
      ...lightDream,
      getEnabled: () => true,
      runDream,
      idleMs: 100,
    });
    expect(vi.getTimerCount()).toBe(1);
    scheduler.dispose();
    scheduler.refresh();
    scheduler.beginTurn()();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runDream).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
