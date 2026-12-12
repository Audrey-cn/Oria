import { describe, it, expect } from 'vitest';
import {
  classifyModelTier,
  resolveStrategyModel,
} from '@electron/modules/agent-bridge/model-router';

describe('classifyModelTier', () => {
  it('classifies small/cheap models as fast', () => {
    for (const m of [
      'claude-3-haiku',
      'gpt-4o-mini',
      'gemini-flash',
      'qwen2.5:7b',
      'gemma3:4b',
      'llama3.2:1b',
    ]) {
      expect(classifyModelTier(m)).toBe('fast');
    }
  });

  it('classifies frontier/reasoning models as deep', () => {
    for (const m of ['claude-opus-4', 'o1-preview', 'deepseek-reasoner', 'llama3.1:70b', 'gpt-5']) {
      expect(classifyModelTier(m)).toBe('deep');
    }
  });

  it('classifies mid models as balanced (default)', () => {
    for (const m of ['claude-sonnet-4', 'gpt-4o', 'deepseek-chat', 'mystery-model']) {
      expect(classifyModelTier(m)).toBe('balanced');
    }
  });

  it('prefers the fast signal when a name carries both (gpt-4o-mini)', () => {
    expect(classifyModelTier('gpt-4o-mini')).toBe('fast');
  });

  it('defaults empty input to balanced', () => {
    expect(classifyModelTier('')).toBe('balanced');
  });
});

describe('resolveStrategyModel', () => {
  const models = ['claude-3-haiku', 'claude-sonnet-4', 'claude-opus-4'];

  it('routes each strategy to its ideal tier', () => {
    const fast = resolveStrategyModel({
      strategy: 'fast',
      availableModels: models,
      currentModelId: 'claude-sonnet-4',
    });
    expect(fast.modelId).toBe('claude-3-haiku');
    expect(fast.reason).toBe('tier-match');

    const deep = resolveStrategyModel({
      strategy: 'deep',
      availableModels: models,
      currentModelId: 'claude-sonnet-4',
    });
    expect(deep.modelId).toBe('claude-opus-4');

    const balanced = resolveStrategyModel({
      strategy: 'balanced',
      availableModels: models,
      currentModelId: 'claude-opus-4',
    });
    expect(balanced.modelId).toBe('claude-sonnet-4');
  });

  it('honors a valid override above the heuristic', () => {
    const r = resolveStrategyModel({
      strategy: 'fast',
      availableModels: models,
      currentModelId: 'claude-sonnet-4',
      overrides: { fast: 'claude-opus-4' },
    });
    expect(r.modelId).toBe('claude-opus-4');
    expect(r.reason).toBe('override');
  });

  it('ignores an override that is not available', () => {
    const r = resolveStrategyModel({
      strategy: 'fast',
      availableModels: models,
      currentModelId: 'claude-sonnet-4',
      overrides: { fast: 'not-installed' },
    });
    expect(r.modelId).toBe('claude-3-haiku'); // falls back to tier match
  });

  it('uses a neighboring tier when the ideal is absent', () => {
    const r = resolveStrategyModel({
      strategy: 'deep',
      availableModels: ['claude-3-haiku', 'claude-sonnet-4'], // no deep model
      currentModelId: 'claude-3-haiku',
    });
    expect(r.modelId).toBe('claude-sonnet-4'); // balanced is the nearest to deep
    expect(r.reason).toBe('tier-nearest');
  });

  it('keeps the current model when it already fits the tier (no churn)', () => {
    const r = resolveStrategyModel({
      strategy: 'fast',
      availableModels: ['gemma3:4b', 'qwen2.5:1.5b'], // both fast tier
      currentModelId: 'qwen2.5:1.5b',
    });
    expect(r.modelId).toBe('qwen2.5:1.5b'); // current fits → unchanged
  });

  it('falls back to the current model when nothing is available', () => {
    const r = resolveStrategyModel({
      strategy: 'deep',
      availableModels: [],
      currentModelId: 'only-model',
    });
    expect(r.modelId).toBe('only-model');
    expect(r.reason).toBe('fallback-current');
  });
});
