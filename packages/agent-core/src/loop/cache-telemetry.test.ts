import { describe, it, expect } from 'vitest';
import { buildPromptCacheProof } from './cache-telemetry';

describe('buildPromptCacheProof', () => {
  it('is null-safe on zero input', () => {
    const snap = buildPromptCacheProof({});
    expect(snap.cacheHitRatio).toBeNull();
    expect(snap.cacheHitPercent).toBeNull();
    expect(snap.cachedTokens).toBe(0);
    expect(snap.totalPromptTokens).toBe(0);
    expect(snap.rpeSavedTokens).toBeNull();
    expect(snap.rpeVerifiedCount).toBeNull();
    expect(snap.rpeTotalCount).toBeNull();
    expect(snap.shouldDisplay).toBe(false);
    expect(snap.formatBadge('zh')).toBeNull();
    expect(snap.formatBadge('en')).toBeNull();
  });

  it('distinguishes reported zero from an absent count and rejects contradictory receipts', () => {
    const zero = buildPromptCacheProof({
      rpeSavedTokens: 0,
      rpeVerifiedArtifacts: 0,
      rpeTotalArtifacts: 2,
    });
    expect(zero.rpeSavedTokens).toBe(0);
    expect(zero.rpeVerifiedCount).toBe(0);
    expect(zero.formatBadge('en')).toBe('RPE 0/2 verified');
    expect(buildPromptCacheProof({ rpeVerifiedArtifacts: 2 }).formatBadge('zh')).toBe(
      'RPE 已验真 2 项'
    );
    expect(
      buildPromptCacheProof({ rpeVerifiedArtifacts: 2, rpeTotalArtifacts: 1 }).shouldDisplay
    ).toBe(false);
  });

  it('computes a partial cache hit and formats the zh badge', () => {
    // 600 / 700 ≈ 85.7% → 86%
    const snap = buildPromptCacheProof({ inputTokens: 100, cacheReadInputTokens: 600 });
    expect(snap.cacheHitRatio).toBeCloseTo(600 / 700, 10);
    expect(snap.cacheHitPercent).toBe(86);
    expect(snap.cachedTokens).toBe(600);
    expect(snap.totalPromptTokens).toBe(700);
    expect(snap.shouldDisplay).toBe(true);
    expect(snap.formatBadge('zh')).toBe('缓存命中 86%');
    expect(snap.formatBadge('en')).toBe('Cache 86%');
  });

  it('reports a full cache hit as 100%', () => {
    const snap = buildPromptCacheProof({ cacheReadInputTokens: 500 });
    expect(snap.cacheHitRatio).toBe(1);
    expect(snap.cacheHitPercent).toBe(100);
    expect(snap.shouldDisplay).toBe(true);
    expect(snap.formatBadge('en')).toBe('Cache 100%');
  });

  it('reports 800 cached out of 1000 OpenAI-compatible prompt tokens as 80%', () => {
    const snap = buildPromptCacheProof({
      inputTokens: 1000,
      totalPromptTokens: 1000,
      cacheReadInputTokens: 800,
    });
    expect(snap.totalPromptTokens).toBe(1000);
    expect(snap.cacheHitPercent).toBe(80);
  });

  it('counts cache creation in the prompt denominator', () => {
    const snap = buildPromptCacheProof({
      cacheReadInputTokens: 50,
      cacheCreationInputTokens: 50,
    });
    expect(snap.totalPromptTokens).toBe(100);
    expect(snap.cacheHitRatio).toBe(0.5);
    expect(snap.cacheHitPercent).toBe(50);
  });

  it('hides cache-creation-only usage (no real cache read)', () => {
    const snap = buildPromptCacheProof({
      inputTokens: 100,
      cacheCreationInputTokens: 400,
    });
    expect(snap.cacheHitRatio).toBe(0);
    expect(snap.cacheHitPercent).toBe(0);
    expect(snap.shouldDisplay).toBe(false);
    expect(snap.formatBadge('zh')).toBeNull();
  });

  it('renders RPE-only receipts without a cache segment', () => {
    const snap = buildPromptCacheProof({
      rpeVerifiedArtifacts: 3,
      rpeTotalArtifacts: 3,
      rpeSavedTokens: 1200,
    });
    expect(snap.shouldDisplay).toBe(true);
    expect(snap.rpeSavedTokens).toBe(1200);
    expect(snap.formatBadge('zh')).toBe('RPE 验真 3/3');
    expect(snap.formatBadge('en')).toBe('RPE 3/3 verified');
  });

  it('hides unverified RPE artifacts', () => {
    const snap = buildPromptCacheProof({ rpeTotalArtifacts: 3 });
    expect(snap.shouldDisplay).toBe(false);
    expect(snap.formatBadge('zh')).toBeNull();
    expect(snap.formatBadge('en')).toBeNull();
  });

  it('combines cache and RPE segments in zh and en', () => {
    const snap = buildPromptCacheProof({
      inputTokens: 100,
      cacheReadInputTokens: 600,
      rpeVerifiedArtifacts: 3,
      rpeTotalArtifacts: 3,
    });
    expect(snap.formatBadge('zh')).toBe('缓存命中 86% · RPE 验真 3/3');
    expect(snap.formatBadge('en')).toBe('Cache 86% · RPE 3/3 verified');
  });

  it('clamps NaN/Infinity/negative/fractional inputs and ratios', () => {
    const snap = buildPromptCacheProof({
      inputTokens: NaN,
      cacheReadInputTokens: -50,
      cacheCreationInputTokens: Infinity,
      rpeSavedTokens: -1,
      rpeVerifiedArtifacts: NaN,
      rpeTotalArtifacts: 2.9,
    });
    expect(snap.cachedTokens).toBe(0);
    expect(snap.totalPromptTokens).toBe(0);
    expect(snap.cacheHitRatio).toBeNull();
    expect(snap.cacheHitPercent).toBeNull();
    expect(snap.rpeSavedTokens).toBeNull();
    expect(snap.rpeVerifiedCount).toBeNull();
    expect(snap.rpeTotalCount).toBeNull();
    expect(snap.shouldDisplay).toBe(false);
    expect(snap.formatBadge('en')).toBeNull();
  });

  it('keeps ratio in 0..1 and percent an integer even with oversized cache reads', () => {
    const snap = buildPromptCacheProof({
      inputTokens: 10,
      cacheReadInputTokens: 1000,
      cacheCreationInputTokens: 0,
    });
    expect(snap.cacheHitRatio).toBeLessThanOrEqual(1);
    expect(snap.cacheHitRatio as number).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(snap.cacheHitPercent)).toBe(true);
    expect(snap.cacheHitPercent).toBeLessThanOrEqual(100);
    expect(snap.cacheHitPercent as number).toBeGreaterThanOrEqual(0);
  });

  it('is deterministic', () => {
    const input = {
      inputTokens: 100,
      cacheReadInputTokens: 600,
      rpeVerifiedArtifacts: 1,
      rpeTotalArtifacts: 2,
    };
    const a = buildPromptCacheProof(input);
    const b = buildPromptCacheProof(input);
    expect({ ...a, formatBadge: undefined }).toEqual({ ...b, formatBadge: undefined });
    expect(a.formatBadge('zh')).toBe(b.formatBadge('zh'));
    expect(a.formatBadge('en')).toBe(b.formatBadge('en'));
  });
});
