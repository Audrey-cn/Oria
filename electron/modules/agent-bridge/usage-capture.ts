/** Normalize usage attached to one completed kernel result. Keeping usage on the
 * result avoids shared mutable state when root and sub-agent runs overlap. */

export interface CapturedUsage {
  inputTokens: number;
  totalPromptTokens?: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface AssistantUsageMetadata {
  usage: CapturedUsage & {
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
  };
}

function zero(): CapturedUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function readRunUsage(metadata?: Record<string, unknown>): CapturedUsage {
  const usage = metadata?.usage;
  if (!usage || typeof usage !== 'object') return zero();
  const record = usage as Record<string, unknown>;
  const totalPromptTokens = tokenCount(record.totalPromptTokens);
  return {
    inputTokens: tokenCount(record.inputTokens),
    ...(totalPromptTokens > 0 ? { totalPromptTokens } : {}),
    outputTokens: tokenCount(record.outputTokens),
    cacheReadTokens: tokenCount(record.cacheReadTokens),
    cacheWriteTokens: tokenCount(record.cacheWriteTokens),
  };
}

export function toAssistantUsageMetadata(usage: CapturedUsage): AssistantUsageMetadata | undefined {
  if (!Object.values(usage).some((count) => count > 0)) return undefined;
  return {
    usage: {
      ...usage,
      cacheReadInputTokens: usage.cacheReadTokens,
      cacheCreationInputTokens: usage.cacheWriteTokens,
    },
  };
}
