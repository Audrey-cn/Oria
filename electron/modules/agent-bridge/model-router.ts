/**
 * Cross-model routing for the fast / balanced / deep strategies (Cursor-style).
 *
 * Today a strategy only tweaks parameters on the SAME model. This maps a strategy to
 * an actual model TIER and, within the active provider's available models, picks the
 * best model for that tier — so "fast" can run a small/cheap model and "deep" a
 * frontier model. Routing stays WITHIN one provider (swap modelId only, keep
 * provider/baseUrl/apiKey); cross-provider routing is a later step. Pure + testable.
 *
 * Tier is inferred heuristically from the model name so it works with zero config; a
 * user override (pin a model per strategy) takes precedence when provided.
 */

export type ModelTier = 'fast' | 'balanced' | 'deep';
export type StrategyKey = 'fast' | 'balanced' | 'deep';

// Checked in order: a name matching `fast` wins (e.g. "gpt-4o-mini" → fast, not deep).
const FAST_PATTERN =
  /\b(haiku|mini|flash|lite|small|tiny|nano|instant|turbo)\b|(?:^|[^0-9])(0\.5|1\.5|[1-9])b\b/i;
const DEEP_PATTERN =
  /\b(opus|o1|o3|reasoner|thinking|ultra|max)\b|\b(40[0-9]|[2-9][0-9])b\b|gpt-?5/i;

/** Classify a model id/name into a capability tier (default: balanced). */
export function classifyModelTier(modelId: string): ModelTier {
  const id = (modelId ?? '').toLowerCase();
  if (!id) return 'balanced';
  if (FAST_PATTERN.test(id)) return 'fast';
  if (DEEP_PATTERN.test(id)) return 'deep';
  return 'balanced';
}

export interface ResolveStrategyModelInput {
  strategy: StrategyKey;
  /** Model ids available on the active provider. */
  availableModels: readonly string[];
  /** The model that would run without routing — the fallback. */
  currentModelId: string;
  /** Optional user pin per strategy (wins when the pinned model is available). */
  overrides?: Partial<Record<StrategyKey, string>>;
}

export interface StrategyModelResolution {
  modelId: string;
  /**
   * How the model was chosen — for transparency in the UI. `tier-match` = the
   * strategy's ideal tier; `tier-nearest` = a neighboring tier (no ideal available);
   * `override` = user pin; `fallback-current` = nothing better than the current model.
   */
  reason: 'override' | 'tier-match' | 'tier-nearest' | 'fallback-current';
  tier: ModelTier;
}

// For "balanced", balanced-tier is ideal but a fast model is a closer fallback than a
// deep one; for "deep", prefer deep then balanced; for "fast", prefer fast then balanced.
const TIER_PREFERENCE: Record<StrategyKey, ModelTier[]> = {
  fast: ['fast', 'balanced', 'deep'],
  balanced: ['balanced', 'fast', 'deep'],
  deep: ['deep', 'balanced', 'fast'],
};

/**
 * Resolve which model a strategy should run. Precedence: a valid override → the
 * best available model in the strategy's preferred tier → the current model.
 */
export function resolveStrategyModel(input: ResolveStrategyModelInput): StrategyModelResolution {
  const { strategy, availableModels, currentModelId, overrides } = input;

  const override = overrides?.[strategy];
  if (override && availableModels.includes(override)) {
    return { modelId: override, reason: 'override', tier: classifyModelTier(override) };
  }

  const byTier = new Map<ModelTier, string[]>();
  for (const model of availableModels) {
    const tier = classifyModelTier(model);
    const bucket = byTier.get(tier);
    if (bucket) bucket.push(model);
    else byTier.set(tier, [model]);
  }

  const preference = TIER_PREFERENCE[strategy];
  for (let i = 0; i < preference.length; i += 1) {
    const tier = preference[i];
    const candidates = byTier.get(tier);
    if (candidates && candidates.length > 0) {
      // Keep the current model if it already fits the preferred tier (avoid churn).
      const pick = candidates.includes(currentModelId) ? currentModelId : candidates[0];
      return { modelId: pick, reason: i === 0 ? 'tier-match' : 'tier-nearest', tier };
    }
  }

  return {
    modelId: currentModelId,
    reason: 'fallback-current',
    tier: classifyModelTier(currentModelId),
  };
}
