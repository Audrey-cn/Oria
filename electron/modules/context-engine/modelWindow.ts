import { DEFAULT_BUDGET_TOKENS } from './constants';

/**
 * Per-model context-window resolution and budget derivation.
 *
 * The context budget (the denominator behind the token indicator and the
 * packing limit in buildContextPack) used to be a fixed constant
 * (`DEFAULT_BUDGET_TOKENS`). That under-counted large-window models and
 * over-counted tiny ones. Here we resolve a model's real context window from a
 * small known-model table (keyed by provider kind + model-id prefix) and derive
 * a packing budget that reserves headroom for the model's output.
 *
 * When the window is unknown we fall back to the original constant, so behaviour
 * never regresses for models we don't recognise.
 */

/** Effective window after reserving a small transport/tokenizer safety margin. */
export const CONTEXT_BUDGET_WINDOW_RATIO = 0.95;
const MIN_CONTEXT_BUDGET = 8_000;

interface WindowRule {
  /** Lowercase model-id prefix to match; '' matches any model for the provider. */
  prefix: string;
  window: number;
}

/** Known context windows, checked in order (most specific prefix first). */
const MODEL_WINDOWS: Record<string, WindowRule[]> = {
  anthropic: [{ prefix: '', window: 200_000 }],
  openai: [
    { prefix: 'gpt-4o', window: 128_000 },
    { prefix: 'gpt-4.1', window: 1_047_576 },
    { prefix: 'o1', window: 200_000 },
    { prefix: 'o3', window: 200_000 },
    { prefix: 'gpt-4-turbo', window: 128_000 },
    { prefix: 'gpt-4', window: 8_192 },
    { prefix: 'gpt-3.5', window: 16_385 },
    { prefix: '', window: 128_000 },
  ],
  deepseek: [{ prefix: '', window: 1_000_000 }],
  gemini: [
    { prefix: 'gemini-1.5', window: 1_048_576 },
    { prefix: 'gemini-2', window: 1_048_576 },
    { prefix: '', window: 128_000 },
  ],
  openrouter: [{ prefix: '', window: 128_000 }],
};

function normalizeProvider(providerId: string): string {
  const id = providerId.toLowerCase();
  if (id.includes('anthropic') || id.includes('claude')) return 'anthropic';
  if (id.includes('deepseek')) return 'deepseek';
  if (id.includes('gemini') || id.includes('google')) return 'gemini';
  if (id.includes('openrouter')) return 'openrouter';
  if (id.includes('openai')) return 'openai';
  return id;
}

/** Returns the model's context window in tokens, or undefined when unknown. */
export function resolveModelContextWindow(
  providerId: string | undefined,
  modelId: string | undefined
): number | undefined {
  if (!providerId) return undefined;
  const rules = MODEL_WINDOWS[normalizeProvider(providerId)];
  if (!rules) return undefined;
  const model = (modelId ?? '').toLowerCase();
  // Most specific (longest) prefix wins; '' is the provider default.
  const sorted = [...rules].sort((a, b) => b.prefix.length - a.prefix.length);
  for (const rule of sorted) {
    if (rule.prefix === '' || model.startsWith(rule.prefix)) return rule.window;
  }
  return undefined;
}

/**
 * Derive the input packing budget from a context window, reserving output
 * headroom. Falls back to the legacy constant when the window is unknown.
 */
export function computeContextBudget(window: number | undefined): number {
  if (!window || window <= 0) return DEFAULT_BUDGET_TOKENS;
  const budget = Math.round(window * CONTEXT_BUDGET_WINDOW_RATIO);
  return Math.max(MIN_CONTEXT_BUDGET, budget);
}

/** Convenience: resolve window then budget in one call. */
export function resolveContextBudget(
  providerId: string | undefined,
  modelId: string | undefined,
  resolvedContextWindow?: number
): number {
  return computeContextBudget(
    resolvedContextWindow ?? resolveModelContextWindow(providerId, modelId)
  );
}
