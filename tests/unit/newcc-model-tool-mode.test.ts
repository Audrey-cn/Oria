import { describe, expect, it } from 'vitest';
import {
  resolveToolMode,
  toolModeOverrideFromEnv,
  parseModelParamsB,
} from '@electron/modules/agent-bridge/newcc-model/tool-mode';

describe('parseModelParamsB', () => {
  it('parses common param-size suffixes', () => {
    expect(parseModelParamsB('qwen2.5-coder:1.5b')).toBe(1.5);
    expect(parseModelParamsB('llama3.1:8b')).toBe(8);
    expect(parseModelParamsB('qwen2.5:72B')).toBe(72);
    expect(parseModelParamsB('mixtral-8x7b')).toBe(7); // first size token
  });

  it('returns null when no size is present', () => {
    expect(parseModelParamsB('claude-sonnet-4-6')).toBeNull();
    expect(parseModelParamsB('gpt-4o')).toBeNull();
  });
});

describe('toolModeOverrideFromEnv', () => {
  it('accepts only valid modes', () => {
    expect(toolModeOverrideFromEnv('native')).toBe('native');
    expect(toolModeOverrideFromEnv('prompt')).toBe('prompt');
    expect(toolModeOverrideFromEnv('')).toBeUndefined();
    expect(toolModeOverrideFromEnv(undefined)).toBeUndefined();
    expect(toolModeOverrideFromEnv('yes')).toBeUndefined();
  });
});

describe('resolveToolMode precedence', () => {
  it('honors an explicit override above everything', () => {
    expect(
      resolveToolMode({ providerId: 'ollama', modelId: 'qwen2.5-coder:1.5b', override: 'native' })
    ).toBe('native');
    expect(
      resolveToolMode({ providerId: 'anthropic', modelId: 'claude-sonnet-4-6', override: 'prompt' })
    ).toBe('prompt');
  });

  it('honors a declared capability above the heuristic', () => {
    expect(
      resolveToolMode({ providerId: 'ollama', modelId: 'tiny:1b', capabilityNativeTools: true })
    ).toBe('native');
    expect(
      resolveToolMode({ providerId: 'openai', modelId: 'gpt-4o', capabilityNativeTools: false })
    ).toBe('prompt');
  });
});

describe('resolveToolMode heuristic', () => {
  it('uses native for hosted providers', () => {
    for (const providerId of ['openai', 'anthropic', 'openrouter', 'deepseek', 'groq']) {
      expect(resolveToolMode({ providerId, modelId: 'whatever' })).toBe('native');
    }
  });

  it('falls back to prompt for small local models', () => {
    expect(resolveToolMode({ providerId: 'ollama', modelId: 'qwen2.5-coder:1.5b' })).toBe('prompt');
    expect(resolveToolMode({ providerId: 'lm-studio', modelId: 'gemma3:4b' })).toBe('prompt');
  });

  it('uses native for large known local families', () => {
    expect(resolveToolMode({ providerId: 'ollama', modelId: 'qwen2.5:7b' })).toBe('native');
    expect(resolveToolMode({ providerId: 'ollama', modelId: 'llama3.1:8b' })).toBe('native');
    expect(resolveToolMode({ providerId: 'vllm', modelId: 'mixtral-8x7b' })).toBe('native');
  });

  it('falls back to prompt for unknown local families even at large sizes', () => {
    expect(resolveToolMode({ providerId: 'ollama', modelId: 'some-obscure-model:13b' })).toBe(
      'prompt'
    );
  });

  it('treats unknown providers as hosted/native', () => {
    expect(resolveToolMode({ providerId: 'my-custom-endpoint', modelId: 'x' })).toBe('native');
  });
});
