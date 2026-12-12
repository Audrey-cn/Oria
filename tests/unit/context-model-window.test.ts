import { describe, it, expect } from 'vitest';
import {
  resolveModelContextWindow,
  computeContextBudget,
  resolveContextBudget,
} from '@electron/modules/context-engine/modelWindow';
import { DEFAULT_BUDGET_TOKENS } from '@electron/modules/context-engine/constants';

const K = 1024;

describe('resolveModelContextWindow', () => {
  it('resolves Anthropic to a 200K window for any model', () => {
    expect(resolveModelContextWindow('anthropic', 'claude-3-5-sonnet')).toBe(200_000);
  });

  it('picks the longest matching prefix for OpenAI', () => {
    expect(resolveModelContextWindow('openai', 'gpt-4o-mini')).toBe(128_000);
    expect(resolveModelContextWindow('openai', 'gpt-4')).toBe(8 * K);
    expect(resolveModelContextWindow('openai', 'gpt-3.5-turbo')).toBe(16_385);
  });

  it('normalizes provider aliases (claude/google)', () => {
    expect(resolveModelContextWindow('claude', 'whatever')).toBe(200_000);
    expect(resolveModelContextWindow('google', 'gemini-1.5-pro')).toBe(1_048_576);
  });

  it('returns undefined for unknown providers (e.g. local Ollama)', () => {
    expect(resolveModelContextWindow('ollama', 'llama3')).toBeUndefined();
    expect(resolveModelContextWindow(undefined, 'x')).toBeUndefined();
  });
});

describe('computeContextBudget', () => {
  it('keeps a 5% safety reserve from the effective context window', () => {
    expect(computeContextBudget(200 * K)).toBe(Math.round(200 * K * 0.95));
  });

  it('clamps tiny windows up to the floor', () => {
    expect(computeContextBudget(8 * K)).toBe(8000);
  });

  it('keeps large-window model capacity instead of applying a fixed ceiling', () => {
    expect(computeContextBudget(1000 * K)).toBe(Math.round(1000 * K * 0.95));
  });

  it('falls back to the legacy constant when the window is unknown', () => {
    expect(computeContextBudget(undefined)).toBe(DEFAULT_BUDGET_TOKENS);
    expect(computeContextBudget(0)).toBe(DEFAULT_BUDGET_TOKENS);
  });
});

describe('resolveContextBudget', () => {
  it('combines resolution + budget for a known model', () => {
    expect(resolveContextBudget('anthropic', 'claude-3-5-sonnet')).toBe(190_000);
  });

  it('falls back for unknown models', () => {
    expect(resolveContextBudget('ollama', 'llama3')).toBe(DEFAULT_BUDGET_TOKENS);
  });

  it('prefers a runtime-discovered window over the legacy lookup table', () => {
    expect(resolveContextBudget('ollama', 'local-model', 262_144)).toBe(Math.round(262_144 * 0.95));
  });
});
