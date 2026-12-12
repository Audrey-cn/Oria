/**
 * cache-telemetry — track prompt-cache effectiveness from provider usage.
 *
 * Prompt caching is the biggest cost lever for a
 * multi-provider coding agent, but it is invisible unless measured. Each model
 * response reports how many prompt tokens were served from cache (a hit) vs read
 * fresh; this accumulates those into a hit rate and a read ratio so a settings
 * view (or a log) can show whether caching is actually working. Pure and
 * dependency-free; fed one sample per model request.
 */

import type { UsageDelta } from '../contracts/usage';

export type CacheSample = Pick<
  UsageDelta,
  'inputTokens' | 'totalPromptTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
>;

export interface CacheStats {
  /** Requests that reported any usage. */
  requests: number;
  /** Requests where cacheReadTokens > 0. */
  cacheHits: number;
  /** cacheHits / requests (0 when no requests). */
  hitRate: number;
  /** Fresh input tokens, excluding cache reads and writes. */
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  /**
   * Fraction of prompt tokens served from cache:
   * cacheRead / (cacheRead + cacheWrite + freshInput). 0 when no prompt tokens seen.
   */
  readRatio: number;
}

export interface CachePricing {
  /** USD per 1M prompt tokens (cached). */
  promptCachePerM: number;
  /** USD per 1M prompt tokens (uncached). */
  promptPerM: number;
  /** USD per 1M output tokens. */
  outputPerM: number;
}

export interface CacheCost {
  /** Total estimated USD cost. */
  totalCost: number;
  /** Cost from cached prompt tokens. */
  cacheCost: number;
  /** Cost from uncached prompt tokens. */
  freshCost: number;
}

function safeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export class CacheTelemetry {
  private requests = 0;
  private cacheHits = 0;
  private totalInputTokens = 0;
  private totalCacheReadTokens = 0;
  private totalCacheWriteTokens = 0;

  record(sample: CacheSample): void {
    this.requests += 1;
    const reportedRead = safeCount(sample.cacheReadTokens);
    const reportedWrite = safeCount(sample.cacheWriteTokens);
    // OpenAI-style usage supplies an inclusive total. Anthropic-style usage supplies
    // fresh, read and write counts separately, matching the prompt cache proof.
    const promptTokens =
      safeCount(sample.totalPromptTokens) ||
      safeCount(sample.inputTokens) + reportedRead + reportedWrite;
    const read = Math.min(reportedRead, promptTokens);
    const write = Math.min(reportedWrite, promptTokens - read);
    if (read > 0) this.cacheHits += 1;
    this.totalInputTokens += promptTokens - read - write;
    this.totalCacheReadTokens += read;
    this.totalCacheWriteTokens += write;
  }

  stats(): CacheStats {
    const promptTokens =
      this.totalCacheReadTokens + this.totalCacheWriteTokens + this.totalInputTokens;
    return {
      requests: this.requests,
      cacheHits: this.cacheHits,
      hitRate: this.requests === 0 ? 0 : this.cacheHits / this.requests,
      totalInputTokens: this.totalInputTokens,
      totalCacheReadTokens: this.totalCacheReadTokens,
      totalCacheWriteTokens: this.totalCacheWriteTokens,
      readRatio: promptTokens === 0 ? 0 : this.totalCacheReadTokens / promptTokens,
    };
  }

  /**
   * Estimate cost from accumulated token usage using provider pricing.
   * Returns zero for all fields when no samples have been recorded.
   */
  estimateCost(pricing: CachePricing): CacheCost {
    const freshInputTokens = this.totalInputTokens + this.totalCacheWriteTokens;
    const cacheCost = (this.totalCacheReadTokens / 1_000_000) * pricing.promptCachePerM;
    const freshCost = (freshInputTokens / 1_000_000) * pricing.promptPerM;
    return {
      totalCost: cacheCost + freshCost,
      cacheCost,
      freshCost,
    };
  }

  reset(): void {
    this.requests = 0;
    this.cacheHits = 0;
    this.totalInputTokens = 0;
    this.totalCacheReadTokens = 0;
    this.totalCacheWriteTokens = 0;
  }
}
