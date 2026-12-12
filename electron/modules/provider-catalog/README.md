# Provider Catalog

## Responsibility

- Maintain the static catalog of known LLM providers: preset base URLs, popular models with pricing, wire format, API key requirements, and prompt-cache behavior.
- Provide lookup helpers used by other modules: `getProvider`, `modelsFor`, `findModelPrice`, `cacheInfoFor`, `listProviderSummaries`.
- Normalize cross-provider prompt-cache usage fields into a unified `NormalizedCacheUsage` shape (hit/miss tokens, hit ratio).
- Canonicalize arbitrary provider identifiers to catalog IDs via `inferProviderKind` (handles legacy aliases like "claude" -> "anthropic").
- Provide raw base URLs for provider-registry client construction via `defaultRawBaseUrl`.

## Non-Goals

- Does not manage provider instances or execute API calls; that is `provider-registry`.
- Does not store user-configured API keys or model settings; that is `model-settings`.
- Does not make network requests; the catalog is pure in-memory data.
- Does not enforce access control or rate limits.

## Public Entry

- `catalog.ts`: `PROVIDER_CATALOG` array, type definitions (`ProviderSpec`, `ModelSpec`, `ModelPrice`, `ProviderCacheInfo`, `CacheMode`, `WireFormat`).
- `index.ts`: lookup and inference functions (`getProvider`, `defaultBaseUrl`, `modelsFor`, `cacheInfoFor`, `findModelPrice`, `listProviderSummaries`, `inferProviderKind`, `defaultRawBaseUrl`, `getDefaultModel`).
- `cache-usage.ts`: `normalizeCacheUsage`, `cacheHitRatio`, `readUsagePath`, `NormalizedCacheUsage`.

## IPC / Events

None. This module is pure data consumed by other modules via direct import.

## Safety Boundary

- Catalog prices are best-effort defaults; consumers must not treat them as billing sources of truth.
- `findModelPrice` uses fuzzy substring matching across all providers; ambiguous model IDs may return a price from a different provider than expected.

## Verification

- `npm run typecheck`
- `npm run lint`
- `npm run check:boundaries`

## Known Gaps

- Provider pricing is static and may drift from actual provider pricing; no automated update mechanism exists.
- Cache usage field paths (e.g. `prompt_tokens_details.cached_tokens`) are hardcoded per provider; new providers require manual additions.
- `getDefaultModel` fallbacks for local/custom providers (e.g. `qwen2.5` for Ollama) are heuristic defaults, not derived from the running instance.
