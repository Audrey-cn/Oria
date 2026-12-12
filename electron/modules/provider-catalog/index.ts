/**
 * Provider catalog accessors + cross-provider prompt-cache usage normalization.
 */

import { PROVIDER_CATALOG } from './catalog';
import type { ModelPrice, ModelSpec, ProviderCacheInfo, ProviderSpec } from './catalog';

export {
  PROVIDER_CATALOG,
  type WireFormat,
  type CacheMode,
  type ModelPrice,
  type ModelSpec,
  type ProviderCacheInfo,
  type ProviderSpec,
  type ProviderAuth,
} from './catalog';

const BY_ID = new Map(PROVIDER_CATALOG.map((p) => [p.id, p]));

export function getProvider(id: string): ProviderSpec | undefined {
  return BY_ID.get(id);
}

/**
 * Resolve the auth-header scheme for a provider. Defaults to the standard
 * `Authorization: Bearer <key>`; vendors that need a custom header (e.g.
 * Xiaomi MiMo's `api-key`) declare it on their catalog entry.
 */
export function getProviderAuth(id: string): { header: string; scheme: 'bearer' | 'raw' } {
  const auth = BY_ID.get(inferProviderKind(id))?.auth;
  return auth?.scheme
    ? { header: auth.header, scheme: auth.scheme }
    : { header: 'Authorization', scheme: 'bearer' };
}

export function defaultBaseUrl(id: string): string | undefined {
  return BY_ID.get(id)?.baseUrl;
}

export function modelsFor(id: string): ModelSpec[] {
  return BY_ID.get(id)?.models ?? [];
}

export function cacheInfoFor(id: string): ProviderCacheInfo | undefined {
  return BY_ID.get(id)?.cache;
}

/** Price for a model: look up within the provider first, else fuzzy-match across the catalog. */
export function findModelPrice(
  providerId: string | undefined,
  modelId: string
): ModelPrice | undefined {
  const lower = modelId.toLowerCase();
  const provider = providerId ? BY_ID.get(providerId) : undefined;
  const inProvider = provider?.models.find(
    (m) => lower.includes(m.id.toLowerCase()) || m.id.toLowerCase() === lower
  );
  if (inProvider?.price) return inProvider.price;
  for (const p of PROVIDER_CATALOG) {
    const match = p.models.find((m) => lower.includes(m.id.toLowerCase()));
    if (match?.price) return match.price;
  }
  return undefined;
}

/** Catalog summaries for a provider picker (no heavy nested data). */
export function listProviderSummaries(): Array<{
  id: string;
  label: string;
  baseUrl: string;
  wireFormat: ProviderSpec['wireFormat'];
  local: boolean;
  apiKeyRequired: boolean;
  cacheMode: ProviderCacheInfo['mode'];
  modelCount: number;
}> {
  return PROVIDER_CATALOG.map((p) => ({
    id: p.id,
    label: p.label,
    baseUrl: p.baseUrl,
    wireFormat: p.wireFormat,
    local: Boolean(p.local),
    apiKeyRequired: p.apiKeyRequired,
    cacheMode: p.cache.mode,
    modelCount: p.models.length,
  }));
}

/**
 * Infer the canonical provider kind from an arbitrary identifier (providerId,
 * providerType, or legacy alias like "claude" / "google"). Returns the
 * canonical catalog id for known providers, or a normalised lowercase string
 * for unknown ones (openai-compatible variants fall through as-is).
 *
 * Single source of truth — replaces provider-registry.inferKind and the
 * implicit normalisation scattered across model-settings.
 */
export function inferProviderKind(id: string): string {
  const lower = id.toLowerCase();
  if (BY_ID.has(lower)) return lower;
  // Legacy / alias mappings
  if (lower === 'claude') return 'anthropic';
  if (lower === 'google') return 'gemini';
  return lower;
}

/**
 * Raw base URL for constructing API client instances (no trailing path
 * segment like "/v1"). The provider-registry uses these because its provider
 * classes append their own path (e.g. "/chat/completions", "/messages").
 *
 * For catalog entries whose baseUrl already IS the raw API root (anthropic,
 * openrouter, gemini, local providers) this returns baseUrl directly.
 * For entries whose baseUrl includes "/v1" (openai, deepseek, etc.) the path
 * is stripped. Custom / gateway providers get sensible localhost defaults.
 */
export function defaultRawBaseUrl(id: string): string | undefined {
  const kind = inferProviderKind(id);
  // Exact overrides for providers whose catalog baseUrl includes a path
  // segment that the registry's client classes would double-append.
  const overrides: Record<string, string> = {
    openai: 'https://api.openai.com/v1',
    deepseek: 'https://api.deepseek.com/v1',
    ollama: 'http://localhost:11434',
    'ollama-openai': 'http://localhost:11434/v1',
  };
  if (overrides[kind]) return overrides[kind];
  // Catalog entries whose baseUrl is already the raw API root
  const url = BY_ID.get(kind)?.baseUrl;
  if (url) return url;
  // Custom / gateway providers not in the catalog
  const fallbacks: Record<string, string> = {
    'openai-compatible': 'https://api.openai.com/v1',
    'anthropic-compatible': 'https://api.anthropic.com',
    'lm-studio': 'http://localhost:1234/v1',
    vllm: 'http://localhost:8000/v1',
    litellm: 'http://localhost:4000/v1',
    'one-api': 'http://localhost:3000/v1',
  };
  return fallbacks[kind];
}

/**
 * Default model id for a provider. Looks up the first model in the catalog,
 * falling back to common defaults for custom / gateway providers.
 */
export function getDefaultModel(providerId: string, providerType?: string): string | undefined {
  const kind = inferProviderKind(providerType || providerId);
  const catalogEntry = BY_ID.get(kind);
  if (catalogEntry?.models[0]) return catalogEntry.models[0].id;
  // Custom / gateway providers not in catalog
  const fallbacks: Record<string, string> = {
    ollama: 'qwen2.5',
    'lm-studio': 'local-model',
    'openai-compatible': 'custom-model',
    'anthropic-compatible': 'claude-sonnet-4-20250514',
    vllm: 'local-model',
    litellm: 'local-model',
    'one-api': 'local-model',
    'ollama-openai': 'qwen2.5',
  };
  return fallbacks[kind];
}

export {
  readUsagePath,
  normalizeCacheUsage,
  cacheHitRatio,
  type NormalizedCacheUsage,
} from './cache-usage';
