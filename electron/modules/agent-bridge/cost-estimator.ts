/**
 * Pre-run token + cost estimation for the model strategies (fast / balanced / deep).
 *
 * The strategies differ in output budget (resolveMaxTokens) and reasoning (thinking
 * 'on' bills extra reasoning tokens as output), so they cost meaningfully different
 * amounts on the SAME prompt. This gives the UI a "≈ N tokens / ≈ $X" preview per
 * strategy before the user commits. Pure — pricing is passed in (from usage-tracker's
 * table); input tokens come from the context pack (or the text heuristic here).
 *
 * Estimates are deliberately rough (token counts vary run-to-run): output is modeled
 * as a fraction of the budget plus a reasoning surcharge, following the common
 * "naive estimate × 1.5–2" budgeting guidance.
 */

import type { ModelPreferences } from '../model-settings';
import type { ModelPricing } from '../usage-tracker';
import { resolveMaxTokens } from './model-preferences';

export type StrategyKey = 'fast' | 'balanced' | 'deep';

/** Mirrors the UI's STRATEGY_PREFERENCES (kept here so the backend is self-contained). */
export const STRATEGY_PREFERENCES: Record<StrategyKey, ModelPreferences> = {
  fast: { intelligence: 'standard', speed: 'fast', thinking: 'auto' },
  balanced: { intelligence: 'standard', speed: 'standard', thinking: 'auto' },
  deep: { intelligence: 'high', speed: 'standard', thinking: 'on' },
};

/** Typical fraction of the output budget a real response uses. */
export const DEFAULT_OUTPUT_RATIO = 0.5;
/** Extra output (as a fraction of the budget) when extended thinking is on. */
const REASONING_SURCHARGE_RATIO = 0.6;

export interface TokenCostEstimate {
  inputTokens: number;
  /** Expected output tokens (typical, incl. reasoning surcharge). */
  outputTokens: number;
  totalTokens: number;
  /** Estimated USD, or null when pricing for the model is unknown (e.g. local). */
  estCostUsd: number | null;
}

export interface StrategyCostEstimate extends TokenCostEstimate {
  strategy: StrategyKey;
  /** The hard output budget (max_tokens) for this strategy. */
  outputBudget: number;
}

/** Rough token count from text (~4 chars/token; good enough for a preview). */
export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function roundCost(value: number): number {
  // Keep small costs legible (sub-cent precision).
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function estimateTokenCost(params: {
  inputTokens: number;
  outputTokens: number;
  pricing?: ModelPricing | null;
}): TokenCostEstimate {
  const inputTokens = Math.max(0, Math.round(params.inputTokens));
  const outputTokens = Math.max(0, Math.round(params.outputTokens));
  const totalTokens = inputTokens + outputTokens;
  const pricing = params.pricing;
  const estCostUsd = pricing
    ? roundCost(
        (inputTokens / 1000) * pricing.inputPer1k + (outputTokens / 1000) * pricing.outputPer1k
      )
    : null;
  return { inputTokens, outputTokens, totalTokens, estCostUsd };
}

/** Expected output tokens for a strategy: budget fraction + reasoning surcharge. */
export function expectedOutputTokens(
  preferences: ModelPreferences,
  baseMaxTokens: number,
  outputRatio = DEFAULT_OUTPUT_RATIO
): { outputTokens: number; outputBudget: number } {
  const outputBudget = resolveMaxTokens(baseMaxTokens, preferences);
  let outputTokens = outputBudget * outputRatio;
  if (preferences.thinking === 'on') outputTokens += outputBudget * REASONING_SURCHARGE_RATIO;
  return { outputTokens: Math.round(outputTokens), outputBudget };
}

/**
 * Estimate token + cost for all three strategies on the same prompt. `inputTokens`
 * (same across strategies) typically comes from the ContextPack's estimatedTokens.
 */
export function estimateStrategyCosts(params: {
  inputTokens: number;
  baseMaxTokens?: number;
  outputRatio?: number;
  pricing?: ModelPricing | null;
}): StrategyCostEstimate[] {
  const baseMaxTokens = params.baseMaxTokens ?? 4096;
  const order: StrategyKey[] = ['fast', 'balanced', 'deep'];
  return order.map((strategy) => {
    const prefs = STRATEGY_PREFERENCES[strategy];
    const { outputTokens, outputBudget } = expectedOutputTokens(
      prefs,
      baseMaxTokens,
      params.outputRatio
    );
    const cost = estimateTokenCost({
      inputTokens: params.inputTokens,
      outputTokens,
      pricing: params.pricing,
    });
    return { strategy, outputBudget, ...cost };
  });
}
