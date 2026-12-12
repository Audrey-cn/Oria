import { afterEach, describe, expect, it } from 'vitest';

import {
  currentProcessStartMarker,
  electronProcessStartMarker,
  parentWatchdogEnv,
  spawnTag,
} from '../../electron/modules/oria-engine/parent-watchdog-env';

// Contract parity with the official helper in
// runtime/oria-engine/apps/desktop/electron/parent-process-identity.ts
// (covered by its own vendored test) — these pin the New CC mirror.

describe('parent watchdog identity (official contract)', () => {
  afterEach(() => {
    delete (process as { getCreationTime?: () => unknown }).getCreationTime;
  });

  it('uses Electron creation time only for its own PID', () => {
    expect(electronProcessStartMarker(42, 42, 1_723_456_789_123.75)).toBe('winms:1723456789123');
    expect(electronProcessStartMarker(43, 42, 1_723_456_789_123)).toBeNull();
  });

  it('rejects unavailable or invalid creation times', () => {
    expect(electronProcessStartMarker(42, 42, null)).toBeNull();
    expect(electronProcessStartMarker(42, 42, Number.NaN)).toBeNull();
    expect(electronProcessStartMarker(42, 42, 0)).toBeNull();
  });

  it('emits an exact identity when the marker is available', () => {
    expect(parentWatchdogEnv(42, 'winms:1723456789123', 'nonce-1')).toEqual({
      ORIA_CORE_PARENT_NONCE: 'nonce-1',
      ORIA_CORE_PARENT_PID: '42',
      ORIA_CORE_PARENT_START_MARKER: 'winms:1723456789123',
      ORIA_CORE_SPAWN: 'v1:-:serve:42:1723456789.123',
    });
  });

  it('atomically falls back to a PID-only identity with no marker/nonce keys', () => {
    // The keys must be absent — the Python watchdog treats half-specified
    // pairs as "disarm" (keep serving after orphan), so we never emit them
    // without a usable marker (R13-D01 F1).
    expect(parentWatchdogEnv(42, null, 'unused-nonce')).toEqual({
      ORIA_CORE_PARENT_PID: '42',
      ORIA_CORE_SPAWN: 'v1:-:serve:42:-',
    });
    expect(() => parentWatchdogEnv(42, '', 'nonce-1')).toThrow(/non-empty/);
    expect(() => parentWatchdogEnv(42, 'winms:1723456789123', '')).toThrow(/non-empty/);
  });

  it('derives spawn tag seconds from a winms marker and dashes without one', () => {
    expect(spawnTag(42, 'winms:1723456789123')).toBe('v1:-:serve:42:1723456789.123');
    expect(spawnTag(42, null)).toBe('v1:-:serve:42:-');
    expect(spawnTag(42, 'win:638908765432100000')).toBe('v1:-:serve:42:-');
    expect(spawnTag(42, 'winms:garbage')).toBe('v1:-:serve:42:-');
  });

  it('only probes a marker on Windows where the backend probe can match it', () => {
    // Never invent a macOS/Linux marker format: their probes (ps:/linux:)
    // cannot match winms: and a Linux mismatch is conclusive — a healthy
    // backend would self-exit.
    expect(currentProcessStartMarker('linux')).toBeNull();
    expect(currentProcessStartMarker('darwin')).toBeNull();

    (process as { getCreationTime?: () => number }).getCreationTime = () => 1_723_456_789_123.75;
    expect(currentProcessStartMarker('win32')).toBe('winms:1723456789123');
  });
});
