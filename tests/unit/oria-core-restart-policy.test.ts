import { describe, expect, it } from 'vitest';

import { decideRestart } from '../../electron/modules/oria-engine/restart-policy';

const NOW = 1_786_500_000_000;
const MINUTE = 60_000;

describe('decideRestart', () => {
  it('grants the first restart with the first backoff step', () => {
    expect(decideRestart({ recentRestarts: [], now: NOW })).toEqual({
      restart: true,
      delayMs: 1_000,
      reason: 'crash-recovery',
    });
  });

  it('climbs the backoff ladder with each restart inside the window', () => {
    const one = decideRestart({ recentRestarts: [NOW - 900], now: NOW });
    const two = decideRestart({ recentRestarts: [NOW - 2_900, NOW - 900], now: NOW });
    expect(one.delayMs).toBe(2_000);
    expect(two.delayMs).toBe(5_000);
  });

  it('exhausts at the default ceiling (3 restarts within 5 minutes)', () => {
    const decision = decideRestart({
      recentRestarts: [NOW - 4 * MINUTE, NOW - 2 * MINUTE, NOW - 1_000],
      now: NOW,
    });
    expect(decision).toEqual({ restart: false, delayMs: 0, reason: 'exhausted' });
  });

  it('forgets restarts that fell out of the window', () => {
    const decision = decideRestart({
      recentRestarts: [NOW - 6 * MINUTE, NOW - 6 * MINUTE, NOW - 6 * MINUTE],
      now: NOW,
    });
    // All three are older than the 5 minute window → ladder is clear again.
    expect(decision).toEqual({ restart: true, delayMs: 1_000, reason: 'crash-recovery' });
  });

  it('ignores future timestamps (clock skew guard)', () => {
    const decision = decideRestart({
      recentRestarts: [NOW + MINUTE, NOW + MINUTE, NOW + MINUTE],
      now: NOW,
    });
    expect(decision.restart).toBe(true);
  });

  it('keeps the last backoff step beyond the ladder length', () => {
    const decision = decideRestart({
      recentRestarts: [NOW - 1_000, NOW - 500],
      now: NOW,
      maxRestarts: 5,
      backoffMs: [10, 20],
    });
    expect(decision).toEqual({ restart: true, delayMs: 20, reason: 'crash-recovery' });
  });

  it('honors custom ceilings and windows', () => {
    const exhausted = decideRestart({
      recentRestarts: [NOW - 100],
      now: NOW,
      maxRestarts: 1,
      windowMs: 30_000,
    });
    expect(exhausted.reason).toBe('exhausted');

    const granted = decideRestart({
      recentRestarts: [NOW - 40_000],
      now: NOW,
      maxRestarts: 1,
      windowMs: 30_000,
    });
    expect(granted.restart).toBe(true);
  });

  it('falls back to a zero delay with an empty backoff ladder', () => {
    const decision = decideRestart({ recentRestarts: [], now: NOW, backoffMs: [] });
    expect(decision).toEqual({ restart: true, delayMs: 0, reason: 'crash-recovery' });
  });
});
