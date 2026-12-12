import { describe, expect, it } from 'vitest';
import { formatTime, safeDate } from '../../src/widgets/memory-starmap/starmapNotes';

describe('safeDate', () => {
  it('rejects values that would throw or produce an invalid date', () => {
    expect(safeDate(Number.NaN)).toBeUndefined();
    expect(safeDate(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(safeDate(8.64e15 + 1)).toBeUndefined();
    expect(safeDate(-8.64e15 - 1)).toBeUndefined();
    expect(safeDate(new Date(NaN))).toBeUndefined();
    expect(safeDate('not-a-date')).toBeUndefined();
    expect(safeDate('')).toBeUndefined();
    expect(safeDate(null)).toBeUndefined();
  });

  it('returns a date for valid timestamps', () => {
    expect(safeDate('2026-12-04T08:45:00Z')?.toISOString()).toBe('2026-12-04T08:45:00.000Z');
    expect(safeDate(0)?.getTime()).toBe(0);
    expect(safeDate(-8.64e15)?.getTime()).toBe(-8.64e15);
    expect(safeDate(8.64e15)?.getTime()).toBe(8.64e15);
  });
});

describe('formatTime', () => {
  it('returns an empty string for missing or unrepresentable values', () => {
    expect(formatTime(undefined, false)).toBe('');
    expect(formatTime(0, false)).toBe('');
    expect(formatTime(Number.NaN, false)).toBe('');
    expect(formatTime(8.64e15 + 1, false)).toBe('');
    expect(formatTime('not-a-date', true)).toBe('');
  });

  it('formats a valid timestamp', () => {
    expect(formatTime('2026-12-04T08:45:00Z', false)).toMatch(/12\/04/);
  });
});
