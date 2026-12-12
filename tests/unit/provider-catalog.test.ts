import { describe, it, expect } from 'vitest';
import {
  PROVIDER_CATALOG,
  getProvider,
  defaultBaseUrl,
  findModelPrice,
  cacheInfoFor,
  listProviderSummaries,
} from '@electron/modules/provider-catalog';
import {
  readUsagePath,
  normalizeCacheUsage,
  cacheHitRatio,
} from '@electron/modules/provider-catalog/cache-usage';

describe('catalog integrity', () => {
  it('has unique ids and valid base URLs / wire formats', () => {
    const ids = PROVIDER_CATALOG.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PROVIDER_CATALOG) {
      expect(p.baseUrl).toMatch(/^https?:\/\//);
      expect(['openai', 'anthropic']).toContain(p.wireFormat);
      expect(['auto', 'explicit', 'none']).toContain(p.cache.mode);
      if (p.local) expect(p.cache.mode).toBe('none');
    }
  });

  it('includes the common providers', () => {
    const ids = PROVIDER_CATALOG.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'openai',
        'anthropic',
        'deepseek',
        'gemini',
        'openrouter',
        'xai',
        'moonshot',
        'zhipu',
        'dashscope',
        'groq',
        'ollama',
      ])
    );
  });

  it('marks Anthropic explicit-cache and DeepSeek/OpenAI auto-cache', () => {
    expect(cacheInfoFor('anthropic')?.mode).toBe('explicit');
    expect(cacheInfoFor('deepseek')?.mode).toBe('auto');
    expect(cacheInfoFor('openai')?.mode).toBe('auto');
    expect(cacheInfoFor('ollama')?.mode).toBe('none');
  });

  it('keeps verified built-in context windows aligned with provider specifications', () => {
    const contextWindow = (providerId: string, modelId: string) =>
      getProvider(providerId)?.models.find((model) => model.id === modelId)?.contextWindow;

    expect(contextWindow('openai', 'gpt-4.1')).toBe(1_047_576);
    expect(contextWindow('deepseek', 'deepseek-v4-flash')).toBe(1_000_000);
    expect(contextWindow('deepseek', 'deepseek-v4-pro')).toBe(1_000_000);
    expect(contextWindow('gemini', 'gemini-2.5-pro')).toBe(1_048_576);
    expect(contextWindow('gemini', 'gemini-2.5-flash')).toBe(1_048_576);
    expect(contextWindow('moonshot', 'kimi-k2-0905-preview')).toBe(262_144);
    expect(contextWindow('moonshot', 'moonshot-v1-128k')).toBe(131_072);
    expect(contextWindow('zhipu', 'glm-4.6')).toBe(200_000);
    expect(contextWindow('zhipu', 'glm-4.5-air')).toBe(131_072);
    expect(contextWindow('dashscope', 'qwen-plus')).toBe(1_000_000);
    expect(contextWindow('dashscope', 'qwen3-coder-plus')).toBe(1_000_000);
    expect(contextWindow('minimax', 'MiniMax-M2')).toBe(204_800);
    expect(contextWindow('groq', 'llama-3.3-70b-versatile')).toBe(131_072);
    expect(contextWindow('groq', 'moonshotai/kimi-k2-instruct')).toBe(262_144);
    expect(contextWindow('mistral', 'mistral-large-latest')).toBe(131_072);
    expect(contextWindow('mistral', 'codestral-latest')).toBe(131_072);
    expect(contextWindow('fireworks', 'accounts/fireworks/models/deepseek-v3')).toBe(131_072);
    expect(contextWindow('perplexity', 'sonar-pro')).toBe(200_000);
    expect(contextWindow('mimo', 'mimo-v2.5-pro')).toBe(1_000_000);
    expect(contextWindow('mimo', 'mimo-v2.5')).toBe(1_000_000);
  });
});

describe('accessors', () => {
  it('returns preset base URLs', () => {
    expect(defaultBaseUrl('deepseek')).toBe('https://api.deepseek.com/v1');
    expect(defaultBaseUrl('anthropic')).toBe('https://api.anthropic.com');
    expect(defaultBaseUrl('ollama')).toBe('http://localhost:11434/v1');
    expect(defaultBaseUrl('nope')).toBeUndefined();
  });

  it('finds model pricing within and across providers', () => {
    expect(findModelPrice('deepseek', 'deepseek-v4-flash')?.inputPer1k).toBe(0.00027);
    // fuzzy: full id with suffix
    expect(findModelPrice('openai', 'gpt-4o-2024-08-06')?.outputPer1k).toBe(0.01);
    expect(getProvider('anthropic')?.models[0].price?.cacheReadPer1k).toBeGreaterThan(0);
  });

  it('summaries expose cache mode for a picker', () => {
    const ds = listProviderSummaries().find((s) => s.id === 'deepseek')!;
    expect(ds.cacheMode).toBe('auto');
    expect(ds.baseUrl).toContain('deepseek.com');
  });
});

describe('cache-usage normalization', () => {
  it('reads a dotted usage path', () => {
    expect(
      readUsagePath(
        { prompt_tokens_details: { cached_tokens: 900 } },
        'prompt_tokens_details.cached_tokens'
      )
    ).toBe(900);
    expect(readUsagePath({ a: 1 }, 'a.b')).toBeUndefined();
  });

  it('normalizes DeepSeek hit/miss fields', () => {
    const n = normalizeCacheUsage('deepseek', {
      prompt_cache_hit_tokens: 950,
      prompt_cache_miss_tokens: 50,
    });
    expect(n).toEqual({ cacheHitTokens: 950, cacheMissTokens: 50, supported: true });
    expect(cacheHitRatio(n)).toBeCloseTo(0.95, 5);
  });

  it('normalizes OpenAI hit-only, deriving miss from prompt tokens', () => {
    const n = normalizeCacheUsage(
      'openai',
      { prompt_tokens_details: { cached_tokens: 800 } },
      1000
    );
    expect(n.cacheHitTokens).toBe(800);
    expect(n.cacheMissTokens).toBe(200);
    expect(cacheHitRatio(n)).toBeCloseTo(0.8, 5);
  });

  it('normalizes Anthropic cache_read/creation fields', () => {
    const n = normalizeCacheUsage('anthropic', {
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 100,
    });
    expect(n.cacheHitTokens).toBe(1000);
    expect(n.cacheMissTokens).toBe(100);
  });

  it('reports unsupported for local / unknown providers', () => {
    expect(normalizeCacheUsage('ollama', {}).supported).toBe(false);
    expect(normalizeCacheUsage('mystery', {}).supported).toBe(false);
    expect(cacheHitRatio({ cacheHitTokens: 0, supported: false })).toBeNull();
  });
});
