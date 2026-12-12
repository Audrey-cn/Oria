import { describe, it, expect } from 'vitest';
import { UsageAccumulator } from './usage-accumulator';

describe('UsageAccumulator', () => {
  it('sums input/output/cache tokens across steps', () => {
    const acc = new UsageAccumulator();
    acc.add({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 10 });
    acc.add({ inputTokens: 50, outputTokens: 10, cacheReadTokens: 40 });
    expect(acc.totals()).toEqual({
      inputTokens: 150,
      outputTokens: 30,
      totalTokens: 180,
      cacheReadTokens: 120,
      cacheWriteTokens: 10,
      steps: 2,
    });
  });

  it('tolerates missing fields', () => {
    const acc = new UsageAccumulator();
    acc.add({});
    acc.add({ outputTokens: 5 });
    expect(acc.totals()).toEqual({
      inputTokens: 0,
      outputTokens: 5,
      totalTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      steps: 2,
    });
  });

  it('is zero before any step', () => {
    expect(new UsageAccumulator().totals()).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      steps: 0,
    });
  });
});
