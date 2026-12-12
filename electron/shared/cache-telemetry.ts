/**
 * Browser-safe shared Prompt Cache & RPE proof telemetry calculator.
 * Mirrors packages/agent-core/src/loop/cache-telemetry.ts without pulling
 * Node-only agent-core modules into the renderer bundle.
 */

export interface PromptCacheProofInput {
  inputTokens?: number;
  /** Total prompt tokens including cache reads and writes, if reported. */
  totalPromptTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  rpeSavedTokens?: number;
  rpeVerifiedArtifacts?: number;
  rpeTotalArtifacts?: number;
}

const usageAliases = {
  inputTokens: ['inputTokens', 'input_tokens', 'input'],
  totalPromptTokens: ['totalPromptTokens', 'prompt_tokens', 'prompt'],
  cacheReadInputTokens: [
    'cacheReadInputTokens',
    'cache_read_input_tokens',
    'cacheReadTokens',
    'cache_read_tokens',
    'cache_read',
  ],
  cacheCreationInputTokens: [
    'cacheCreationInputTokens',
    'cache_creation_input_tokens',
    'cacheWriteTokens',
    'cache_write_tokens',
    'cache_write',
  ],
  rpeSavedTokens: ['rpeSavedTokens', 'rpe_saved_tokens'],
  rpeVerifiedArtifacts: ['rpeVerifiedArtifacts', 'rpeVerifiedCount', 'rpe_verified_artifacts'],
  rpeTotalArtifacts: ['rpeTotalArtifacts', 'rpeTotalCount', 'rpe_total_artifacts'],
} as const;

function usageRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function readPromptCacheProofUsage(value: unknown): PromptCacheProofInput | undefined {
  const root = usageRecord(value);
  const message = usageRecord(root.message);
  const metadata = usageRecord(message.metadata ?? root.metadata ?? root.display_metadata);
  const sources = [
    usageRecord(message.usage),
    message,
    root,
    usageRecord(root.usage),
    usageRecord(metadata.usage),
    metadata,
  ];
  const usage: PromptCacheProofInput = {};
  for (const key of Object.keys(usageAliases) as Array<keyof typeof usageAliases>) {
    for (const source of sources) {
      const count = usageAliases[key]
        .map((alias) => source[alias])
        .find((value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
      if (typeof count !== 'number') continue;
      usage[key] = count;
      break;
    }
  }
  return Object.keys(usage).length ? usage : undefined;
}

export interface PromptCacheProofSnapshot {
  cacheHitRatio: number | null;
  cacheHitPercent: number | null;
  cachedTokens: number;
  totalPromptTokens: number;
  rpeSavedTokens: number | null;
  rpeVerifiedCount: number | null;
  rpeTotalCount: number | null;
  shouldDisplay: boolean;
  formatBadge(lang: 'zh' | 'en'): string | null;
}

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
