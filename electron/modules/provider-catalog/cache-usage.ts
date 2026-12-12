/**
 * Cross-provider prompt-cache usage normalization (the measurement layer of the
 * generic cache-hit mechanism). Each provider reports cached tokens under a different
 * usage field — OpenAI `prompt_tokens_details.cached_tokens`, DeepSeek
 * `prompt_cache_hit_tokens`/`prompt_cache_miss_tokens`, Anthropic
 * `cache_read_input_tokens`/`cache_creation_input_tokens`. This reads the right
 * field(s) per provider and yields a normalized shape so the usage tracker / UI can
 * show one cache-hit ratio regardless of provider.
 */

import { PROVIDER_CATALOG } from './catalog';

const CACHE_INFO_BY_PROVIDER_ID = new Map(
  PROVIDER_CATALOG.map(({ id, cache }) => [id, cache] as const)
);

/** Read a (possibly dotted) path from an object, returning a number or undefined. */
export function readUsagePath(usage: unknown, path: string): number | undefined {
  if (!usage || typeof usage !== 'object' || !path) return undefined;
  let current: unknown = usage;
  for (const key of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'number' ? current : undefined;
}

export interface NormalizedCacheUsage {
  /** Tokens served from cache (billed at the discounted read rate). */
  cacheHitTokens: number;
  /** Tokens NOT in cache (full input rate); undefined when the provider doesn't report it. */
  cacheMissTokens?: number;
  /** Whether the provider reports cache usage at all. */
  supported: boolean;
}

/**
 * Normalize a model response's `usage` into cache hit/miss tokens for a provider.
 * For providers that only report hit tokens (OpenAI-style), miss is derived from
 * total prompt tokens when available.
 */
export function normalizeCacheUsage(
  providerId: string | undefined,
  usage: unknown,
  promptTokens?: number
): NormalizedCacheUsage {
  const info = providerId ? CACHE_INFO_BY_PROVIDER_ID.get(providerId) : undefined;
  if (!info || info.mode === 'none' || !info.usage) {
    return { cacheHitTokens: 0, cacheMissTokens: undefined, supported: false };
  }
  const hit = (info.usage.hit ? readUsagePath(usage, info.usage.hit) : undefined) ?? 0;
  let miss = info.usage.miss ? readUsagePath(usage, info.usage.miss) : undefined;
  if (miss === undefined && typeof promptTokens === 'number') {
    miss = Math.max(0, promptTokens - hit);
  }
  return { cacheHitTokens: hit, cacheMissTokens: miss, supported: true };
}

/** Cache hit ratio (0..1) from normalized usage; null when miss is unknown or none. */
export function cacheHitRatio(normalized: NormalizedCacheUsage): number | null {
  if (!normalized.supported || normalized.cacheMissTokens === undefined) return null;
  const total = normalized.cacheHitTokens + normalized.cacheMissTokens;
  return total === 0 ? 0 : normalized.cacheHitTokens / total;
}
