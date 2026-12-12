import { describe, it, expect } from 'vitest';
import {
  estimateTokensFromText,
  estimateTokenCost,
  expectedOutputTokens,
  estimateStrategyCosts,
  STRATEGY_PREFERENCES,
} from '@electron/modules/agent-bridge/cost-estimator';
import type { ModelPricing } from '@electron/modules/usage-tracker';

const CLAUDE: ModelPricing = { inputPer1k: 0.003, outputPer1k: 0.015 };

describe('estimateTokensFromText', () => {
  it('approximates ~4 chars per token', () => {
    expect(estimateTokensFromText('')).toBe(0);
    expect(estimateTokensFromText('abcd')).toBe(1);
    expect(estimateTokensFromText('a'.repeat(400))).toBe(100);
  });
});

describe('estimateTokenCost', () => {
  it('computes cost from pricing', () => {
    const e = estimateTokenCost({ inputTokens: 1000, outputTokens: 1000, pricing: CLAUDE });
    // 1k input * 0.003 + 1k output * 0.015 = 0.018
    expect(e.estCostUsd).toBeCloseTo(0.018, 6);
    expect(e.totalTokens).toBe(2000);
  });

  it('returns null cost when pricing is unknown (local model)', () => {
    const e = estimateTokenCost({ inputTokens: 500, outputTokens: 500, pricing: null });
    expect(e.estCostUsd).toBeNull();
    expect(e.totalTokens).toBe(1000);
  });
});

describe('expectedOutputTokens', () => {
  it('adds a reasoning surcharge when thinking is on (deep)', () => {
    const fast = expectedOutputTokens(STRATEGY_PREFERENCES.fast, 4096);
    const deep = expectedOutputTokens(STRATEGY_PREFERENCES.deep, 4096);
    expect(deep.outputTokens).toBeGreaterThan(fast.outputTokens);
    // fast budget is capped lower than deep
    expect(fast.outputBudget).toBeLessThan(deep.outputBudget);
  });
});

describe('estimateStrategyCosts', () => {
  it('returns fast < balanced < deep by total tokens, in order', () => {
    const estimates = estimateStrategyCosts({ inputTokens: 2000, pricing: CLAUDE });
    expect(estimates.map((e) => e.strategy)).toEqual(['fast', 'balanced', 'deep']);
    const [fast, balanced, deep] = estimates;
    expect(fast.totalTokens).toBeLessThan(balanced.totalTokens);
    expect(balanced.totalTokens).toBeLessThan(deep.totalTokens);
    expect(fast.estCostUsd!).toBeLessThan(deep.estCostUsd!);
  });

  it('shares the same input tokens across strategies', () => {
    const estimates = estimateStrategyCosts({ inputTokens: 1500, pricing: CLAUDE });
    expect(new Set(estimates.map((e) => e.inputTokens))).toEqual(new Set([1500]));
  });

  it('still estimates tokens (null cost) without pricing', () => {
    const estimates = estimateStrategyCosts({ inputTokens: 1000, pricing: null });
    expect(estimates.every((e) => e.estCostUsd === null)).toBe(true);
    expect(estimates.every((e) => e.totalTokens > 0)).toBe(true);
  });
});
