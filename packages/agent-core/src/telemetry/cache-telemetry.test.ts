import { describe, it, expect } from 'vitest';
import { CacheTelemetry } from './cache-telemetry';

describe('CacheTelemetry', () => {
  it('is empty before any samples', () => {
    const s = new CacheTelemetry().stats();
    expect(s).toMatchObject({ requests: 0, cacheHits: 0, hitRate: 0, readRatio: 0 });
  });

  it('counts a cache hit when cacheReadTokens > 0', () => {
    const t = new CacheTelemetry();
    t.record({ inputTokens: 200, cacheReadTokens: 800, cacheWriteTokens: 50 });
    t.record({ inputTokens: 1000, cacheReadTokens: 0 }); // miss
    const s = t.stats();
    expect(s.requests).toBe(2);
    expect(s.cacheHits).toBe(1);
    expect(s.hitRate).toBe(0.5);
    expect(s.totalCacheReadTokens).toBe(800);
    expect(s.totalCacheWriteTokens).toBe(50);
    expect(s.totalInputTokens).toBe(1200);
    expect(s.readRatio).toBeCloseTo(800 / 2050, 5);
    const cost = t.estimateCost({ promptCachePerM: 1, promptPerM: 5, outputPerM: 0 });
    expect(cost.cacheCost).toBeCloseTo(0.0008, 8);
    expect(cost.freshCost).toBeCloseTo(0.00625, 8);
    expect(cost.totalCost).toBeCloseTo(0.00705, 8);
  });

  it('combines inclusive and exclusive usage without counting cache tokens twice', () => {
    const t = new CacheTelemetry();
    t.record({ inputTokens: 1000, totalPromptTokens: 1000, cacheReadTokens: 800 });
    t.record({ inputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 100 });
    expect(t.stats()).toMatchObject({
      totalInputTokens: 300,
      totalCacheReadTokens: 850,
      totalCacheWriteTokens: 100,
      readRatio: 850 / 1250,
    });
  });

  it('keeps uncached counts and cost at zero when reported cache reads exceed the total', () => {
    const t = new CacheTelemetry();
    t.record({ totalPromptTokens: 100, cacheReadTokens: 200, cacheWriteTokens: 50 });
    expect(t.stats()).toMatchObject({
      totalInputTokens: 0,
      totalCacheReadTokens: 100,
      totalCacheWriteTokens: 0,
      readRatio: 1,
    });
    expect(t.estimateCost({ promptCachePerM: 1, promptPerM: 5, outputPerM: 0 }).freshCost).toBe(0);
  });

  it('treats missing cache fields as a miss', () => {
    const t = new CacheTelemetry();
    t.record({ inputTokens: 500 });
    const s = t.stats();
    expect(s.cacheHits).toBe(0);
    expect(s.hitRate).toBe(0);
    expect(s.readRatio).toBe(0);
  });

  it('reset clears all counters', () => {
    const t = new CacheTelemetry();
    t.record({ inputTokens: 1, cacheReadTokens: 1 });
    t.reset();
    expect(t.stats().requests).toBe(0);
    expect(t.stats().totalCacheReadTokens).toBe(0);
  });
});
