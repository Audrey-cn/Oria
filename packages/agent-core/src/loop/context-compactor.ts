/**
 * context-compactor — summarize older history when it grows large.
 *
 * Original New CC implementation. When the message history exceeds a threshold,
 * the oldest slice is replaced by a single summary message (produced by an
 * injected Summarizer), while the most recent messages are kept verbatim. This
 * keeps long sessions inside the context window without losing recent detail.
 *
 * The trigger is now script-aware: a flat message count is a poor proxy for how
 * full the context window is (a handful of long CJK turns can be heavier than
 * dozens of short English ones), so the caller may pass a token budget and the
 * estimator decides. The message-count threshold remains as a fallback.
 *
 * Pure decision (`shouldCompact`) + an async transform (`compactMessages`) that
 * delegates summarization to the port and returns a marker recording what was
 * compacted (counts, estimated tokens, savings, and a digest of the summary for
 * verification). When no summarizer is available the caller simply skips
 * compaction (no behavior change).
 */

import type { CoreModelMessage } from '../ports/model-client';
import type { Summarizer } from '../ports/summarizer';
import { estimateMessagesTokens } from './context-estimator';
import { fnv1a } from './hash';

export interface CompactionOptions {
  /** Compact once the message count exceeds this. */
  maxMessagesBeforeCompact?: number;
  /**
   * Compact once the estimated token total exceeds this. Takes precedence over
   * the message-count trigger when set (script-aware budgeting).
   */
  maxTokensBeforeCompact?: number;
  /**
   * Fixed per-request overhead (system prompt + tool schemas) added to the
   * estimated message tokens before the token trigger is evaluated. The messages
   * alone undercount how full the window really is.
   */
  fixedOverheadTokens?: number;
  /** How many of the most recent messages to keep verbatim. */
  keepRecentMessages?: number;
}

/** What triggered a compaction. */
export type CompactionTrigger = 'messages' | 'tokens';

/** A record of one compaction event, for telemetry and digest verification. */
export interface CompactionMarker {
  trigger: CompactionTrigger;
  messagesBefore: number;
  messagesAfter: number;
  tokensBefore: number;
  tokensAfter: number;
  tokensSaved: number;
  /** Number of older messages folded into the summary. */
  compressedMessages: number;
  /** Deterministic digest of the summary text (for replay/verification). */
  summaryDigest: string;
}

export interface CompactionResult {
  messages: CoreModelMessage[];
  /** Present only when compaction actually occurred. */
  marker?: CompactionMarker;
}

export const DEFAULT_MAX_MESSAGES_BEFORE_COMPACT = 40;
export const DEFAULT_KEEP_RECENT_MESSAGES = 12;

/** Returns the trigger that fires, or `null` if compaction is not needed. */
export function compactionTrigger(
  messages: readonly CoreModelMessage[],
  options: CompactionOptions = {}
): CompactionTrigger | null {
  if (
    options.maxTokensBeforeCompact !== undefined &&
    estimateMessagesTokens(messages) + (options.fixedOverheadTokens ?? 0) >
      options.maxTokensBeforeCompact
  ) {
    return 'tokens';
  }
  const threshold = options.maxMessagesBeforeCompact ?? DEFAULT_MAX_MESSAGES_BEFORE_COMPACT;
  if (messages.length > threshold) return 'messages';
  return null;
}

export function shouldCompact(
  messages: readonly CoreModelMessage[],
  options: CompactionOptions = {}
): boolean {
  return compactionTrigger(messages, options) !== null;
}

function atomicCompactionSplit(messages: readonly CoreModelMessage[], requested: number): number {
  let splitAt = requested;
  for (;;) {
    const recentResultIds = new Set(
      messages
        .slice(splitAt)
        .flatMap((message) => message.toolResults ?? [])
        .map((result) => result.toolCallId)
    );
    let earlierCallIndex = splitAt;
    for (let index = 0; index < splitAt; index += 1) {
      if ((messages[index].toolCalls ?? []).some((call) => recentResultIds.has(call.toolCallId))) {
        earlierCallIndex = Math.min(earlierCallIndex, index);
      }
    }
    if (earlierCallIndex === splitAt) return splitAt;
    splitAt = earlierCallIndex;
  }
}

export async function compactMessages(
  messages: readonly CoreModelMessage[],
  summarizer: Summarizer,
  options: CompactionOptions = {}
): Promise<CompactionResult> {
  const keepRecent = Math.max(0, options.keepRecentMessages ?? DEFAULT_KEEP_RECENT_MESSAGES);
  const trigger = compactionTrigger(messages, options);
  if (trigger === null || keepRecent >= messages.length) {
    return { messages: [...messages] };
  }
  const splitAt = atomicCompactionSplit(messages, messages.length - keepRecent);
  if (splitAt === 0) return { messages: [...messages] };
  const older = messages.slice(0, splitAt);
  const recent = messages.slice(splitAt);
  const summary = await summarizer.summarize(older);
  const summaryMessage: CoreModelMessage = {
    role: 'user',
    text: `[Earlier conversation summary]\n${summary}`,
  };
  const out = [summaryMessage, ...recent];
  const tokensBefore = estimateMessagesTokens(messages);
  const tokensAfter = estimateMessagesTokens(out);
  const marker: CompactionMarker = {
    trigger,
    messagesBefore: messages.length,
    messagesAfter: out.length,
    tokensBefore,
    tokensAfter,
    tokensSaved: Math.max(0, tokensBefore - tokensAfter),
    compressedMessages: older.length,
    summaryDigest: fnv1a(summary),
  };
  return { messages: out, marker };
}

/**
 * CompactionHistory — accumulates markers across a run so the loop can report
 * how often it compacted and how many tokens it reclaimed.
 */
export class CompactionHistory {
  private readonly markers: CompactionMarker[] = [];

  record(marker: CompactionMarker): void {
    this.markers.push(marker);
  }

  list(): readonly CompactionMarker[] {
    return this.markers;
  }

  count(): number {
    return this.markers.length;
  }

  totalTokensSaved(): number {
    return this.markers.reduce((sum, m) => sum + m.tokensSaved, 0);
  }
}
