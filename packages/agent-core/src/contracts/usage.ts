/**
 * Usage accounting contracts. Token totals only — monetary pricing is provider /
 * config specific (custom models, many vendors) and lives outside the core.
 */

export interface UsageDelta {
  inputTokens?: number;
  /** Inclusive prompt tokens for providers that report them separately from cache counts. */
  totalPromptTokens?: number;
  outputTokens?: number;
  /** Prompt tokens served from the provider's cache (a cache hit). */
  cacheReadTokens?: number;
  /** Prompt tokens written to the provider's cache (a cache create/write). */
  cacheWriteTokens?: number;
}

export interface UsageTotals {
  inputTokens: number;
  totalPromptTokens?: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Number of model steps that reported usage. */
  steps: number;
}
