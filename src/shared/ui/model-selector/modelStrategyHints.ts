import { readMigratedStorageItem, writeMigratedStorageItem } from '../../lib/oriaStorage';
/**
 * Shared renderer-side, synchronous hints for the model-strategy picker: which model each
 * strategy routes to (within the active provider's models) and a relative token
 * weight. Mirrors the authoritative backend (`agent-bridge/model-router.ts` +
 * `cost-estimator.ts`) for instant display without an async IPC per render; the
 * backend remains the source of truth for the actual run-time routing/estimate.
 */

export type StrategyKey = 'fast' | 'balanced' | 'deep';
export type ModelTier = StrategyKey;

const FAST_PATTERN =
  /\b(haiku|mini|flash|lite|small|tiny|nano|instant|turbo)\b|(?:^|[^0-9])(0\.5|1\.5|[1-9])b\b/i;
const DEEP_PATTERN =
  /\b(opus|o1|o3|reasoner|thinking|ultra|max)\b|\b(40[0-9]|[2-9][0-9])b\b|gpt-?5/i;

export function classifyTier(modelId: string): ModelTier {
  const id = (modelId ?? '').toLowerCase();
  if (!id) return 'balanced';
  if (FAST_PATTERN.test(id)) return 'fast';
  if (DEEP_PATTERN.test(id)) return 'deep';
  return 'balanced';
}

const TIER_PREFERENCE: Record<StrategyKey, ModelTier[]> = {
  fast: ['fast', 'balanced', 'deep'],
  balanced: ['balanced', 'fast', 'deep'],
  deep: ['deep', 'balanced', 'fast'],
};

export interface RoutedModel {
  modelId: string;
  tier: ModelTier;
  /** True when the picked model differs from `currentModelId`. */
  changed: boolean;
  /** True when an ideal-tier model was unavailable (used a neighbor). */
  nearest: boolean;
}

/** Pick the best model for a strategy within `availableModels` (else keep current). */
export function routeStrategyModel(
  strategy: StrategyKey,
  availableModels: readonly string[],
  currentModelId: string,
  overrides?: Partial<Record<StrategyKey, string>>
): RoutedModel {
  const override = overrides?.[strategy];
  if (override && availableModels.includes(override)) {
    return {
      modelId: override,
      tier: classifyTier(override),
      changed: override !== currentModelId,
      nearest: false,
    };
  }
  const byTier = new Map<ModelTier, string[]>();
  for (const m of availableModels) {
    const t = classifyTier(m);
    (byTier.get(t) ?? byTier.set(t, []).get(t)!).push(m);
  }
  const preference = TIER_PREFERENCE[strategy];
  for (let i = 0; i < preference.length; i += 1) {
    const candidates = byTier.get(preference[i]);
    if (candidates && candidates.length > 0) {
      const modelId = candidates.includes(currentModelId) ? currentModelId : candidates[0];
      return {
        modelId,
        tier: preference[i],
        changed: modelId !== currentModelId,
        nearest: i !== 0,
      };
    }
  }
  return {
    modelId: currentModelId,
    tier: classifyTier(currentModelId),
    changed: false,
    nearest: false,
  };
}

// ── Per-strategy model overrides (user pins), persisted in localStorage ────────

const OVERRIDE_KEY = 'oria:strategy-model-overrides';
const LEGACY_OVERRIDE_KEY = 'newcc.strategyModelOverrides';

export type StrategyOverrides = Partial<Record<StrategyKey, string>>;

export function readStrategyOverrides(): StrategyOverrides {
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? readMigratedStorageItem(OVERRIDE_KEY, LEGACY_OVERRIDE_KEY)
        : null;
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const out: StrategyOverrides = {};
    for (const key of ['fast', 'balanced', 'deep'] as const) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value === 'string' && value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeStrategyOverrides(overrides: StrategyOverrides): void {
  try {
    if (typeof localStorage !== 'undefined') {
      writeMigratedStorageItem(OVERRIDE_KEY, JSON.stringify(overrides), LEGACY_OVERRIDE_KEY);
    }
  } catch {
    /* ignore persistence failures */
  }
}

/** Relative token weight vs "fast" (cost/effort hint; mirrors cost-estimator output model). */
export function relativeTokenWeight(strategy: StrategyKey): number {
  // fast≈1024, balanced≈2048, deep≈2048*0.5 + 2048*... → see cost-estimator; normalized to fast.
  switch (strategy) {
    case 'fast':
      return 1;
    case 'balanced':
      return 2;
    case 'deep':
      return 4.4; // higher budget + reasoning surcharge
  }
}
