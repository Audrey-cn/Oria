import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/oria-usage-tracker-test' } }));

import { findPricing } from '@electron/modules/usage-tracker/service';

describe('usage-tracker pricing match', () => {
  it('prices gpt-4o-mini at its own rate instead of the gpt-4o prefix', () => {
    const pricing = findPricing('gpt-4o-mini');
    expect(pricing?.inputPer1k).toBe(0.00015);

    const cost = (1000 / 1000) * pricing!.inputPer1k + (0 / 1000) * pricing!.outputPer1k;
    expect(cost).toBeCloseTo(0.00015, 10);
  });

  it('matches the longest key for versioned model ids', () => {
    expect(findPricing('gpt-4o-mini-2024-07-18')?.inputPer1k).toBe(0.00015);
    expect(findPricing('gpt-4o-2024-08-06')?.inputPer1k).toBe(0.0025);
  });

  it('matches exact keys and returns undefined for unknown models', () => {
    expect(findPricing('gpt-4o')?.inputPer1k).toBe(0.0025);
    expect(findPricing('unknown-model')).toBeUndefined();
  });
});
