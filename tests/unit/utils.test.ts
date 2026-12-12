import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateId, formatTime, copyText } from '../../src/shared/utils/helpers';
import { formatRelativeTime } from '../../src/shared/utils/formatRelativeTime';

// ── generateId ──

describe('generateId', () => {
  it('returns a string containing only [0-9a-z]', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateId()).toMatch(/^[0-9a-z]+$/);
    }
  });

  it('produces unique values across many calls', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => generateId()));
    expect(ids.size).toBe(1000);
  });
});

// ── formatTime ──

describe('formatTime', () => {
  it('formats a Date object to a non-empty string', () => {
    const d = new Date(2026, 0, 15, 14, 30, 0);
    const result = formatTime(d);
    expect(typeof result).toBe('string');
    expect(result).not.toBe('--:--');
    expect(result.length).toBeGreaterThan(0);
  });

  it('accepts a string date', () => {
    const result = formatTime('2026-01-15T14:30:00');
    expect(result).not.toBe('--:--');
    expect(typeof result).toBe('string');
  });

  it('accepts a timestamp number', () => {
    const ts = new Date(2026, 0, 15, 9, 5).getTime();
    const result = formatTime(ts);
    expect(result).not.toBe('--:--');
  });

  it('returns fallback for invalid date string', () => {
    expect(formatTime('not-a-date')).toBe('--:--');
  });

  it('returns fallback for NaN', () => {
    expect(formatTime(NaN)).toBe('--:--');
  });

  it('returns fallback for invalid Date object', () => {
    expect(formatTime(new Date('garbage'))).toBe('--:--');
  });

  it('uses zh-CN locale by default', () => {
    const d = new Date(2026, 0, 15, 14, 30, 0);
    const result = formatTime(d);
    // Should contain time digits, not just fallback
    expect(result).not.toBe('--:--');
  });
});

// ── copyText ──

describe('copyText', () => {
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        clipboard: {
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      writable: true,
      configurable: true,
    });
  });

  it('returns true when clipboard API succeeds', async () => {
    await expect(copyText('hello')).resolves.toBe(true);
    expect(globalThis.navigator.clipboard.writeText).toHaveBeenCalledWith('hello');
  });

  it('handles empty string', async () => {
    await expect(copyText('')).resolves.toBe(true);
  });

  it('handles long text', async () => {
    const long = 'x'.repeat(10000);
    await expect(copyText(long)).resolves.toBe(true);
    expect(globalThis.navigator.clipboard.writeText).toHaveBeenCalledWith(long);
  });
});

// ── formatRelativeTime ──

describe('formatRelativeTime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns empty string for invalid date string', () => {
    expect(formatRelativeTime('garbage')).toBe('');
  });

  it('returns empty string for NaN', () => {
    expect(formatRelativeTime(NaN)).toBe('');
  });

  it('returns empty string for invalid Date object', () => {
    expect(formatRelativeTime(new Date('bad'))).toBe('');
  });

  it('returns "刚刚" within 1 minute (zh-CN)', () => {
    const d = new Date(Date.now() - 30_000);
    expect(formatRelativeTime(d, 'zh-CN')).toBe('刚刚');
  });

  it('returns "just now" within 1 minute (en)', () => {
    const d = new Date(Date.now() - 30_000);
    expect(formatRelativeTime(d, 'en')).toBe('just now');
  });

  it('returns relative minutes (past)', () => {
    const d = new Date(Date.now() - 5 * 60_000);
    const result = formatRelativeTime(d, 'en');
    expect(result).toMatch(/ago/);
    expect(result).toMatch(/5/);
  });

  it('returns relative hours', () => {
    const d = new Date(Date.now() - 3 * 3600_000);
    const result = formatRelativeTime(d, 'en');
    expect(result).toMatch(/ago/);
    expect(result).toMatch(/3/);
  });

  it('returns relative days in Chinese', () => {
    const d = new Date(Date.now() - 2 * 86_400_000);
    const result = formatRelativeTime(d, 'zh-CN');
    // numeric: 'auto' may output "前天" or "2天前" depending on ICU
    expect(result.length).toBeGreaterThan(0);
    expect(result).not.toBe('');
  });

  it('handles future dates', () => {
    const d = new Date(Date.now() + 60_000); // 1 minute later
    const result = formatRelativeTime(d, 'en');
    expect(result).toMatch(/in 1 minute/);
  });

  it('accepts ISO string input', () => {
    const d = new Date(Date.now() - 60_000).toISOString();
    const result = formatRelativeTime(d, 'en');
    expect(result).toMatch(/minute/);
  });

  it('accepts timestamp number input', () => {
    const ts = Date.now() - 60_000;
    const result = formatRelativeTime(ts, 'en');
    expect(result).toMatch(/minute/);
  });
});
