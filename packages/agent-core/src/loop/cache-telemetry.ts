/**
 * cache-telemetry — pure Prompt Cache & RPE proof telemetry calculator.
 *
 * Turns raw provider usage + RPE (Receipt/Proof/Evidence) artifact counts into a
 * display-ready snapshot for session/turn badges. Pure and deterministic: same
 * input, same output. Providers can supply an inclusive prompt total. When
 * absent, the input, cache read, and cache creation buckets are added.
 */

export interface PromptCacheProofInput {
  /** Uncached prompt tokens when no inclusive total is supplied. */
  inputTokens?: number;
  /** Total prompt tokens including cache reads and writes, if reported. */
  totalPromptTokens?: number;
  /** Prompt tokens served from cache (a hit). */
  cacheReadInputTokens?: number;
  /** Prompt tokens written into cache this turn. */
  cacheCreationInputTokens?: number;
  /** Tokens saved by RPE artifact reuse. */
  rpeSavedTokens?: number;
  /** RPE artifacts verified this turn. */
  rpeVerifiedArtifacts?: number;
  /** RPE artifacts total this turn. */
  rpeTotalArtifacts?: number;
}

export interface PromptCacheProofSnapshot {
  /** cachedTokens / totalPromptTokens in 0..1; null when totalPromptTokens is 0. */
  cacheHitRatio: number | null;
  /** Rounded 0..100 integer; null when totalPromptTokens is 0. */
  cacheHitPercent: number | null;
  /** Prompt tokens served from cache. */
  cachedTokens: number;
  /** Inclusive prompt token count. */
  totalPromptTokens: number;
  rpeSavedTokens: number | null;
  rpeVerifiedCount: number | null;
  rpeTotalCount: number | null;
  /** True only with a cache hit or a reported verification count for a nonempty set. */
  shouldDisplay: boolean;
  /** Badge like '缓存命中 86% · RPE 验真 3/3'; null when !shouldDisplay. */
  formatBadge(lang: 'zh' | 'en'): string | null;
}

/** NaN/Infinity/negative/fractional counts collapse to a non-negative integer. */
function safeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Missing or malformed RPE evidence is distinct from an explicitly measured zero. */
function reportedCount(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function buildPromptCacheProof(input: PromptCacheProofInput): PromptCacheProofSnapshot {
  const cachedTokens = safeCount(input.cacheReadInputTokens);
  const totalPromptTokens =
    safeCount(input.totalPromptTokens) ||
    safeCount(input.inputTokens) + cachedTokens + safeCount(input.cacheCreationInputTokens);
  const rpeSavedTokens = reportedCount(input.rpeSavedTokens);
  const rpeVerifiedCount = reportedCount(input.rpeVerifiedArtifacts);
  const rpeTotalCount = reportedCount(input.rpeTotalArtifacts);

  const rawRatio = totalPromptTokens > 0 ? cachedTokens / totalPromptTokens : 0;
  const cacheHitRatio = totalPromptTokens > 0 ? Math.min(1, Math.max(0, rawRatio)) : null;
  const cacheHitPercent =
    cacheHitRatio === null ? null : Math.min(100, Math.max(0, Math.round(cacheHitRatio * 100)));

  const hasCache = cachedTokens > 0;
  const hasRpe =
    rpeVerifiedCount !== null &&
    (rpeTotalCount === null
      ? rpeVerifiedCount > 0
      : rpeTotalCount > 0 && rpeVerifiedCount <= rpeTotalCount);

  return {
    cacheHitRatio,
    cacheHitPercent,
    cachedTokens,
    totalPromptTokens,
    rpeSavedTokens,
    rpeVerifiedCount,
    rpeTotalCount,
    shouldDisplay: hasCache || hasRpe,
    formatBadge(lang) {
      if (!hasCache && !hasRpe) return null;
      const parts: string[] = [];
      if (hasCache && cacheHitPercent !== null) {
        parts.push(lang === 'zh' ? `缓存命中 ${cacheHitPercent}%` : `Cache ${cacheHitPercent}%`);
      }
      if (hasRpe && rpeTotalCount === null) {
        parts.push(
          lang === 'zh' ? `RPE 已验真 ${rpeVerifiedCount} 项` : `RPE ${rpeVerifiedCount} verified`
        );
      } else if (hasRpe) {
        parts.push(
          lang === 'zh'
            ? `RPE 验真 ${rpeVerifiedCount}/${rpeTotalCount}`
            : `RPE ${rpeVerifiedCount}/${rpeTotalCount} verified`
        );
      }
      return parts.join(' · ');
    },
  };
}
