import { describe, expect, it } from 'vitest';

import {
  buildDailyCron,
  buildWeeklyCron,
  cronDeliverOptions,
  cronDeliverSource,
  cronDeliveryDirty,
  defaultCronScheduleDraft,
  isValidCronExpression,
  parseSimpleCron,
  resolveCronDeliver,
  resolveCronScheduleDraft,
} from '../../src/shared/lib/cronScheduleDraft';

describe('cron schedule draft', () => {
  it('builds 15 8 * * 1 from every Monday at 08:15', () => {
    expect(buildWeeklyCron(1, '08:15')).toBe('15 8 * * 1');
    expect(buildWeeklyCron(0, '09:05')).toBe('5 9 * * 0');
    expect(buildDailyCron('08:15')).toBe('15 8 * * *');
    expect(resolveCronScheduleDraft(defaultCronScheduleDraft(''), 1)).toBe('15 8 * * 1');
  });

  it('keeps legacy and custom expressions untouched instead of reseeding', () => {
    for (const value of [
      '0 9 * * *',
      '0 9 * * 1-5',
      '0 * * * *',
      '0 9 * * 1',
      '30 9 * * 1-5',
      'every day at 9am',
    ]) {
      const draft = defaultCronScheduleDraft(value);
      expect(resolveCronScheduleDraft(draft, 1)).toBe(value);
    }
    expect(defaultCronScheduleDraft('in 1h').mode).toBe('custom');
  });

  it('reads simple daily and weekly expressions', () => {
    expect(parseSimpleCron('15 8 * * 1')).toEqual({ time: '08:15', weekday: 1 });
    expect(parseSimpleCron('30 9 * * *')).toEqual({ time: '09:30', weekday: null });
    expect(parseSimpleCron('60 8 * * 1')).toBeNull();
  });

  it('validates cron syntax and keeps the legacy validator compatible', () => {
    expect(isValidCronExpression('15 8 * * 1')).toBe(true);
    expect(isValidCronExpression('0 9 * * mon-fri')).toBe(true);
    expect(isValidCronExpression('75 8 * * 1')).toBe(false);
    expect(isValidCronExpression('0 9 * *')).toBe(false);
  });
});

describe('cron delivery draft', () => {
  const targets = [
    { id: 'local', name: 'Local', homeTargetSet: true },
    { id: 'telegram', name: 'Telegram', homeTargetSet: true },
  ];

  it('lists runtime targets and keeps an unlisted old value selectable', () => {
    const options = cronDeliverOptions(targets, 'discord-old', 'en');
    expect(options.map((option) => option.value)).toEqual(['local', 'telegram', 'discord-old']);
    expect(options.at(-1)?.kind).toBe('legacy');
  });

  it('marks the local default and names its source without rewriting saved values', () => {
    expect(resolveCronDeliver('', targets)).toBe('local');
    expect(resolveCronDeliver('', [])).toBe('local');
    expect(resolveCronDeliver('discord-old', targets)).toBe('discord-old');
    expect(resolveCronDeliver('', [targets[1]])).toBe('local');
    expect(cronDeliverSource(null, targets)).toBe('local-default');
    expect(cronDeliverSource('telegram', targets)).toBe('runtime');
    expect(cronDeliverSource('telegram', null)).toBe('unknown');
  });

  it('blocks a run while delivery differs from the saved value', () => {
    expect(cronDeliveryDirty('', '', targets)).toBe(false);
    expect(cronDeliveryDirty('telegram', 'telegram', targets)).toBe(false);
    expect(cronDeliveryDirty('telegram', 'discord-old', targets)).toBe(true);
    expect(cronDeliveryDirty('local', '', targets)).toBe(false);
  });
});
