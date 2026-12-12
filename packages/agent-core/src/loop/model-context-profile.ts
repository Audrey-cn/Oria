/**
 * model-context-profile — per-model context limits that drive compaction.
 *
 * Original New CC implementation. Different providers/models have very different
 * context windows; a fixed "compact after N messages" heuristic is wrong across
 * a multi-provider lineup. This resolves a model id (by family substring) to a
 * context window + a derived message threshold the compactor can use.
 */

export interface ModelContextProfile {
  /** Approximate context window in tokens. */
  contextWindowTokens: number;
  /** Compact once the visible history exceeds this many messages. */
  compactAtMessages: number;
  /**
   * Compact once the (script-aware) estimated token total exceeds this. Derived
   * from the context window with headroom; preferred over the message count when
   * the estimator is available, since it holds across languages/payload sizes.
   */
  compactAtTokens: number;
}

interface FamilyRule {
  match: RegExp;
  contextWindowTokens: number;
}

// Ordered: first match wins. Conservative, family-level (not exhaustive).
const FAMILY_RULES: FamilyRule[] = [
  { match: /gemini/i, contextWindowTokens: 1_000_000 },
  { match: /claude/i, contextWindowTokens: 200_000 },
  { match: /gpt-4o|gpt-4\.1|o[134]/i, contextWindowTokens: 128_000 },
  { match: /deepseek/i, contextWindowTokens: 128_000 },
  { match: /qwen|glm|minimax|moonshot|kimi/i, contextWindowTokens: 128_000 },
  { match: /gpt-3\.5/i, contextWindowTokens: 16_000 },
];

const DEFAULT_WINDOW_TOKENS = 32_000;
/** Rough average tokens per stored message; only used to size the threshold. */
const APPROX_TOKENS_PER_MESSAGE = 1_500;
/** Start compaction before the effective 95% request ceiling is reached. */
const WINDOW_FILL_FRACTION = 0.9;
const MIN_COMPACT_AT_MESSAGES = 12;

export function resolveModelContextProfile(
  modelId?: string,
  resolvedContextWindowTokens?: number
): ModelContextProfile {
  const id = modelId ?? '';
  const rule = FAMILY_RULES.find((r) => r.match.test(id));
  const contextWindowTokens =
    resolvedContextWindowTokens && resolvedContextWindowTokens >= 1_024
      ? Math.floor(resolvedContextWindowTokens)
      : (rule?.contextWindowTokens ?? DEFAULT_WINDOW_TOKENS);
  const budgetTokens = contextWindowTokens * WINDOW_FILL_FRACTION;
  const compactAtMessages = Math.max(
    MIN_COMPACT_AT_MESSAGES,
    Math.floor(budgetTokens / APPROX_TOKENS_PER_MESSAGE)
  );
  return {
    contextWindowTokens,
    compactAtMessages,
    compactAtTokens: Math.floor(budgetTokens),
  };
}
