/**
 * Unit tests for cron-trigger module.
 * Pure logic — no I/O, no Electron deps.
 */
import { describe, it, expect } from 'vitest';
import {
  parseCronExpression,
  isValidCron,
  cronMatchesDate,
  nextCronRun,
  cronLabel,
} from '../../electron/modules/automations/cron-trigger';

describe('parseCronExpression', () => {
  it('parses a simple daily cron', () => {
    const result = parseCronExpression('0 9 * * *');
    expect(result.valid).toBe(true);
    expect(result.fields).toBeDefined();
    expect(result.fields!.minutes).toEqual([0]);
    expect(result.fields!.hours).toEqual([9]);
  });

  it('parses a weekday cron', () => {
    const result = parseCronExpression('30 8 * * 1-5');
    expect(result.valid).toBe(true);
    expect(result.fields!.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
  });

  it('parses a step expression', () => {
    const result = parseCronExpression('*/15 * * * *');
    expect(result.valid).toBe(true);
    expect(result.fields!.minutes).toEqual([0, 15, 30, 45]);
  });

  it('parses comma-separated values', () => {
    const result = parseCronExpression('0 9 * * 1,3,5');
    expect(result.valid).toBe(true);
    expect(result.fields!.daysOfWeek).toEqual([1, 3, 5]);
  });

  it('normalizes day-of-week 7 to 0 (Sunday)', () => {
    const result = parseCronExpression('0 9 * * 7');
    expect(result.valid).toBe(true);
    expect(result.fields!.daysOfWeek).toEqual([0]);
  });

  it('normalizes day-of-week 0,7 to just 0', () => {
    const result = parseCronExpression('0 9 * * 0,7');
    expect(result.valid).toBe(true);
    expect(result.fields!.daysOfWeek).toEqual([0]);
  });

  it('strips CRON: prefix', () => {
    const result = parseCronExpression('CRON:0 9 * * *');
    expect(result.valid).toBe(true);
    expect(result.fields!.minutes).toEqual([0]);
  });

  it('rejects expression with wrong field count', () => {
    const result = parseCronExpression('0 9 * *');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Expected 5 fields');
  });

  it('rejects expression with empty field', () => {
    const result = parseCronExpression('0 9 * * abc');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('day-of-week');
  });

  it('handles all wildcards', () => {
    const result = parseCronExpression('* * * * *');
    expect(result.valid).toBe(true);
    expect(result.fields!.minutes).toHaveLength(60);
    expect(result.fields!.hours).toHaveLength(24);
  });

  it('parses specific month', () => {
    const result = parseCronExpression('0 9 1 6 *');
    expect(result.valid).toBe(true);
    expect(result.fields!.daysOfMonth).toEqual([1]);
    expect(result.fields!.months).toEqual([6]);
  });

  it('parses range with step', () => {
    const result = parseCronExpression('0 0-23/2 * * *');
    expect(result.valid).toBe(true);
    expect(result.fields!.hours).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
  });
});

describe('isValidCron', () => {
  it('returns true for valid expression', () => {
    expect(isValidCron('0 9 * * *')).toBe(true);
  });

  it('returns false for invalid expression', () => {
    expect(isValidCron('invalid')).toBe(false);
  });

  it('returns true for every minute', () => {
    expect(isValidCron('* * * * *')).toBe(true);
  });
});

describe('cronMatchesDate', () => {
  it('matches daily at 9:00', () => {
    const date = new Date(2024, 0, 15, 9, 0); // Mon Jan 15, 9:00
    expect(cronMatchesDate('0 9 * * *', date)).toBe(true);
  });

  it('does not match wrong hour', () => {
    const date = new Date(2024, 0, 15, 10, 0);
    expect(cronMatchesDate('0 9 * * *', date)).toBe(false);
  });

  it('matches weekday expression on a weekday', () => {
    const date = new Date(2024, 0, 15, 9, 0); // Mon
    expect(cronMatchesDate('0 9 * * 1-5', date)).toBe(true);
  });

  it('does not match weekday expression on weekend', () => {
    const date = new Date(2024, 0, 13, 9, 0); // Sat
    expect(cronMatchesDate('0 9 * * 1-5', date)).toBe(false);
  });

  it('matches every 15 minutes at :00, :15, :30, :45', () => {
    expect(cronMatchesDate('*/15 * * * *', new Date(2024, 0, 1, 0, 0))).toBe(true);
    expect(cronMatchesDate('*/15 * * * *', new Date(2024, 0, 1, 0, 15))).toBe(true);
    expect(cronMatchesDate('*/15 * * * *', new Date(2024, 0, 1, 0, 30))).toBe(true);
    expect(cronMatchesDate('*/15 * * * *', new Date(2024, 0, 1, 0, 7))).toBe(false);
  });

  it('returns false for invalid expression', () => {
    expect(cronMatchesDate('invalid', new Date())).toBe(false);
  });
});

describe('nextCronRun', () => {
  it('returns next daily run', () => {
    const from = new Date(2024, 0, 15, 8, 0); // 8:00 AM
    const next = nextCronRun('0 9 * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getHours()).toBe(9);
    expect(next!.getMinutes()).toBe(0);
  });

  it('advances to next day if time already passed', () => {
    const from = new Date(2024, 0, 15, 10, 0); // 10:00 AM
    const next = nextCronRun('0 9 * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(16);
    expect(next!.getHours()).toBe(9);
  });

  it('handles weekday cron correctly', () => {
    // Friday afternoon - next should be Monday morning
    const from = new Date(2024, 0, 12, 15, 0); // Fri Jan 12, 3pm
    const next = nextCronRun('0 9 * * 1-5', from);
    expect(next).not.toBeNull();
    // Should be Mon Jan 15 at 9am
    expect(next!.getDay()).toBe(1);
    expect(next!.getHours()).toBe(9);
  });

  it('handles every 15 minutes', () => {
    const from = new Date(2024, 0, 1, 10, 7);
    const next = nextCronRun('*/15 * * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getMinutes()).toBe(15);
  });

  it('handles specific day-of-month', () => {
    const from = new Date(2024, 0, 15, 8, 0); // Jan 15
    const next = nextCronRun('0 9 1 * *', from);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(1);
    expect(next!.getMonth()).toBe(1); // February
  });

  it('returns null for invalid expression', () => {
    expect(nextCronRun('invalid', new Date())).toBeNull();
  });

  it('computes seconds to zero', () => {
    const from = new Date(2024, 0, 1, 8, 30, 45, 500);
    const next = nextCronRun('31 8 * * *', from);
    expect(next).not.toBeNull();
    expect(next!.getSeconds()).toBe(0);
    expect(next!.getMilliseconds()).toBe(0);
    expect(next!.getMinutes()).toBe(31);
  });
});

describe('cronLabel', () => {
  it('labels daily at 9am', () => {
    expect(cronLabel('0 9 * * *')).toBe('Daily at 09:00');
  });

  it('labels weekdays at 9am', () => {
    expect(cronLabel('0 9 * * 1-5')).toBe('Weekdays at 09:00');
  });

  it('labels specific day-of-week', () => {
    expect(cronLabel('0 9 * * 1')).toBe('Mons at 09:00');
  });

  it('labels hourly at :00', () => {
    expect(cronLabel('0 * * * *')).toBe('Hourly at :00');
  });

  it('labels every 15 minutes', () => {
    expect(cronLabel('*/15 * * * *')).toBe('Every 15 min');
  });

  it('falls back to CRON prefix for complex expressions', () => {
    expect(cronLabel('0 9 1 6 1')).toContain('CRON');
  });
});
