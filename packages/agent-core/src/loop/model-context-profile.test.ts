import { describe, it, expect } from 'vitest';
import { resolveModelContextProfile } from './model-context-profile';

describe('resolveModelContextProfile', () => {
  it('maps known families to their context windows', () => {
    expect(resolveModelContextProfile('claude-opus-4-8').contextWindowTokens).toBe(200_000);
    expect(resolveModelContextProfile('deepseek-reasoner').contextWindowTokens).toBe(128_000);
    expect(resolveModelContextProfile('gemini-2.5-pro').contextWindowTokens).toBe(1_000_000);
  });

  it('falls back to a conservative default for unknown models', () => {
    expect(resolveModelContextProfile('some-local-model').contextWindowTokens).toBe(32_000);
    expect(resolveModelContextProfile(undefined).contextWindowTokens).toBe(32_000);
  });

  it('prefers a provider-resolved context window over model-name heuristics', () => {
    expect(resolveModelContextProfile('some-local-model', 262_144)).toMatchObject({
      contextWindowTokens: 262_144,
      compactAtTokens: Math.floor(262_144 * 0.9),
    });
  });

  it('derives a larger compaction threshold for larger windows', () => {
    const small = resolveModelContextProfile('some-local-model').compactAtMessages;
    const big = resolveModelContextProfile('claude-opus-4-8').compactAtMessages;
    expect(big).toBeGreaterThan(small);
    expect(small).toBeGreaterThanOrEqual(12);
  });
});
