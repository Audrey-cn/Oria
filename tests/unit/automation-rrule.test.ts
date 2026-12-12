import { describe, expect, it } from 'vitest';
import { computeNextRun } from '../../electron/modules/automations/service';

describe('automation RRULE scheduling regression', () => {
  it('keeps daily and weekly recurrence calculation intact', () => {
    const after = new Date(2026, 6, 28, 10, 30);
    const daily = computeNextRun('FREQ=DAILY;BYHOUR=11', after);
    const weekly = computeNextRun('FREQ=WEEKLY;BYDAY=WE;BYHOUR=9', after);

    expect([daily?.getFullYear(), daily?.getMonth(), daily?.getDate(), daily?.getHours()]).toEqual([
      2026, 6, 28, 11,
    ]);
    expect([
      weekly?.getFullYear(),
      weekly?.getMonth(),
      weekly?.getDate(),
      weekly?.getHours(),
    ]).toEqual([2026, 6, 29, 9]);
  });
});
