/**
 * UsageAccumulator — sums per-step token usage across a turn.
 *
 * Original New CC implementation. The loop reports a `usage` chunk per model
 * step; this aggregates them into a turn total exposed on the TurnResult and
 * logged. Token-only by design (pricing is provider/config specific).
 */

import type { UsageDelta, UsageTotals } from '../contracts/usage';

export class UsageAccumulator {
  private inputTokens = 0;
  private totalPromptTokens = 0;
  private hasInclusivePromptTotal = false;
  private outputTokens = 0;
  private cacheReadTokens = 0;
  private cacheWriteTokens = 0;
  private steps = 0;

  add(delta: UsageDelta): void {
    this.inputTokens += delta.inputTokens ?? 0;
    this.totalPromptTokens +=
      delta.totalPromptTokens ||
      (delta.inputTokens ?? 0) + (delta.cacheReadTokens ?? 0) + (delta.cacheWriteTokens ?? 0);
    this.hasInclusivePromptTotal ||= Boolean(delta.totalPromptTokens);
    this.outputTokens += delta.outputTokens ?? 0;
    this.cacheReadTokens += delta.cacheReadTokens ?? 0;
    this.cacheWriteTokens += delta.cacheWriteTokens ?? 0;
    this.steps += 1;
  }

  totals(): UsageTotals {
    return {
      inputTokens: this.inputTokens,
      ...(this.hasInclusivePromptTotal ? { totalPromptTokens: this.totalPromptTokens } : {}),
      outputTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens,
      cacheReadTokens: this.cacheReadTokens,
      cacheWriteTokens: this.cacheWriteTokens,
      steps: this.steps,
    };
  }
}
