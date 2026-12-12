import { describe, it, expect } from 'vitest';
import {
  defaultBaseUrl,
  defaultModelForProvider,
  providerLabel,
  providerOptions,
  compatibleProviderOptions,
  fallbackModelOptions,
  fallbackModelByProvider,
  isApiKeyOptionalProvider,
  providerRuntimeType,
  providerTemplates,
} from '../../src/features/model-management/model/providerConfig';

describe('providerOptions', () => {
  it('includes expected providers', () => {
    const values = providerOptions.map((p) => p.value);
    expect(values).toContain('anthropic');
    expect(values).toContain('openai');
    expect(values).toContain('deepseek');
    expect(values).toContain('gemini');
    expect(values).toContain('ollama');
    expect(values).toContain('lm-studio');
    expect(values).toContain('openai-compatible');
    expect(values).not.toContain('vllm');
    expect(values).not.toContain('litellm');
    expect(values).not.toContain('one-api');
    expect(values).not.toContain('ollama-openai');
  });

  it('uses Chinese labels for visible provider choices', () => {
    const custom = providerOptions.find((p) => p.value === 'openai-compatible');
    expect(custom?.labelZh).toBe('自定义模型');
  });
});

describe('compatibleProviderOptions', () => {
  it('keeps niche compatible profiles under custom models', () => {
    const values = compatibleProviderOptions.map((p) => p.value);
    expect(values).toEqual([
      'openai-compatible',
      'anthropic-compatible',
      'vllm',
      'litellm',
      'one-api',
      'ollama-openai',
    ]);
  });
});

describe('fallbackModelOptions', () => {
  it('has expected entries', () => {
    const values = fallbackModelOptions.map((m) => m.value);
    expect(values).toContain('claude-3-5-sonnet-20241022');
    expect(values).toContain('gpt-4o');
    expect(values).toContain('qwen2.5');
  });
});

describe('fallbackModelByProvider', () => {
  it('maps each provider to a fallback model', () => {
    expect(fallbackModelByProvider.anthropic).toBe('claude-sonnet-4-20250514');
    expect(fallbackModelByProvider.openai).toBe('gpt-4o');
    expect(fallbackModelByProvider.deepseek).toBe('deepseek-v4-flash');
    expect(fallbackModelByProvider.gemini).toBe('gemini-2.0-flash');
    expect(fallbackModelByProvider.openrouter).toBe('anthropic/claude-3.5-sonnet');
    expect(fallbackModelByProvider.ollama).toBe('qwen2.5');
    expect(fallbackModelByProvider['lm-studio']).toBe('local-model');
    expect(fallbackModelByProvider['openai-compatible']).toBe('custom-model');
  });
});

describe('defaultBaseUrl()', () => {
  it('returns OpenAI URL', () => {
    expect(defaultBaseUrl('openai')).toBe('https://api.openai.com/v1');
  });

  it('returns DeepSeek URL', () => {
    expect(defaultBaseUrl('deepseek')).toBe('https://api.deepseek.com');
  });

  it('returns OpenRouter URL', () => {
    expect(defaultBaseUrl('openrouter')).toBe('https://openrouter.ai/api/v1');
  });

  it('returns Gemini native API URL', () => {
    expect(defaultBaseUrl('gemini')).toBe('https://generativelanguage.googleapis.com/v1beta');
  });

  it('returns Ollama localhost URL', () => {
    expect(defaultBaseUrl('ollama')).toBe('http://localhost:11434');
  });

  it('returns LM Studio localhost URL', () => {
    expect(defaultBaseUrl('lm-studio')).toBe('http://localhost:1234/v1');
  });

  it('returns OpenAI-compatible example URL', () => {
    expect(defaultBaseUrl('openai-compatible')).toBe('https://api.example.com/v1');
  });

  it('returns Anthropic-compatible URL', () => {
    expect(defaultBaseUrl('anthropic-compatible')).toBe('https://api.anthropic.com');
  });

  it('returns profile-specific defaults for custom-compatible providers', () => {
    expect(defaultBaseUrl('vllm')).toBe('http://localhost:8000/v1');
    expect(defaultBaseUrl('litellm')).toBe('http://localhost:4000/v1');
    expect(defaultBaseUrl('one-api')).toBe('http://localhost:3000/v1');
    expect(defaultBaseUrl('ollama-openai')).toBe('http://localhost:11434/v1');
  });

  it('returns empty string for unknown provider', () => {
    expect(defaultBaseUrl('unknown-provider')).toBe('');
  });

  it('returns empty string for empty string', () => {
    expect(defaultBaseUrl('')).toBe('');
  });
});

describe('defaultModelForProvider()', () => {
  it('returns correct model for anthropic', () => {
    expect(defaultModelForProvider('anthropic')).toBe('claude-sonnet-4-20250514');
  });

  it('returns correct model for openai', () => {
    expect(defaultModelForProvider('openai')).toBe('gpt-4o');
  });

  it('returns correct model for ollama', () => {
    expect(defaultModelForProvider('ollama')).toBe('qwen2.5');
  });

  it('falls back to first option for unknown provider', () => {
    expect(defaultModelForProvider('nonexistent')).toBe(fallbackModelOptions[0].value);
  });
});

describe('providerLabel()', () => {
  it('returns label by providerId when providerType is omitted', () => {
    expect(providerLabel('openai')).toBe('OpenAI');
    expect(providerLabel('anthropic')).toBe('Anthropic');
    expect(providerLabel('deepseek')).toBe('DeepSeek');
    expect(providerLabel('ollama')).toBe('Ollama');
  });

  it('returns label by providerType when provided', () => {
    expect(providerLabel('custom-id', 'openai')).toBe('OpenAI');
    expect(providerLabel('my-ollama', 'ollama')).toBe('Ollama');
  });

  it('returns the providerId itself when not found', () => {
    expect(providerLabel('my-custom-service')).toBe('my-custom-service');
  });

  it('returns the providerId for unknown type', () => {
    expect(providerLabel('custom-id', 'unknown-type')).toBe('custom-id');
  });

  it('returns label for anthropic-compatible from compatible options', () => {
    expect(providerLabel('my-anth-proxy', 'anthropic-compatible')).toBe('Anthropic-compatible');
  });
});

describe('providerTemplates', () => {
  it('includes defaultBaseUrl for each provider', () => {
    const openai = providerTemplates.find((p) => p.value === 'openai');
    expect(openai?.defaultBaseUrl).toBe('https://api.openai.com/v1');

    const ollama = providerTemplates.find((p) => p.value === 'ollama');
    expect(ollama?.defaultBaseUrl).toBe('http://localhost:11434');

    const anthropic = providerTemplates.find((p) => p.value === 'anthropic');
    expect(anthropic?.defaultBaseUrl).toBe('https://api.anthropic.com/v1');

    const openrouter = providerTemplates.find((p) => p.value === 'openrouter');
    expect(openrouter?.defaultBaseUrl).toBe('https://openrouter.ai/api/v1');

    const custom = providerTemplates.find((p) => p.value === 'openai-compatible');
    expect(custom?.defaultBaseUrl).toBe('https://api.example.com/v1');
  });

  it('includes short setup hints for custom-compatible profiles', () => {
    const vllm = compatibleProviderOptions.find((p) => p.value === 'vllm');
    const oneApi = compatibleProviderOptions.find((p) => p.value === 'one-api');

    expect(vllm?.hint).toContain('vLLM');
    expect(oneApi?.hint).toContain('One API');
    expect(oneApi?.hintZh).toContain('One API');
  });
});

describe('providerRuntimeType()', () => {
  it('normalizes custom-compatible profiles to openai-compatible', () => {
    expect(providerRuntimeType('vllm')).toBe('openai-compatible');
    expect(providerRuntimeType('litellm')).toBe('openai-compatible');
    expect(providerRuntimeType('one-api')).toBe('openai-compatible');
    expect(providerRuntimeType('ollama-openai')).toBe('openai-compatible');
  });

  it('normalizes anthropic-compatible to its own runtime type', () => {
    expect(providerRuntimeType('anthropic-compatible')).toBe('anthropic-compatible');
  });

  it('keeps official provider types unchanged', () => {
    expect(providerRuntimeType('openai')).toBe('openai');
    expect(providerRuntimeType('anthropic')).toBe('anthropic');
    expect(providerRuntimeType('lm-studio')).toBe('lm-studio');
  });
});

describe('isApiKeyOptionalProvider()', () => {
  it('treats local and custom-compatible providers as key optional', () => {
    expect(isApiKeyOptionalProvider('ollama')).toBe(true);
    expect(isApiKeyOptionalProvider('lm-studio')).toBe(true);
    expect(isApiKeyOptionalProvider('openai-compatible')).toBe(true);
    expect(isApiKeyOptionalProvider('vllm')).toBe(true);
    expect(isApiKeyOptionalProvider('litellm')).toBe(true);
    expect(isApiKeyOptionalProvider('one-api')).toBe(true);
    expect(isApiKeyOptionalProvider('ollama-openai')).toBe(true);
  });

  it('keeps official cloud providers key required', () => {
    expect(isApiKeyOptionalProvider('openai')).toBe(false);
    expect(isApiKeyOptionalProvider('anthropic')).toBe(false);
    expect(isApiKeyOptionalProvider('openrouter')).toBe(false);
    expect(isApiKeyOptionalProvider('anthropic-compatible')).toBe(false);
  });
});
