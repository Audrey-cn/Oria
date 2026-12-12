/**
 * request-history-hygiene — bound cumulative tool-result context in the request.
 *
 * Original New CC implementation. Over a long turn the history accumulates many
 * tool results; sending them all at full size is wasteful and eventually
 * overflows the window. This keeps the most recent N tool messages at (capped)
 * full fidelity and collapses older ones to a one-line digest, so the model
 * keeps recent detail and a breadcrumb of what came before.
 */

import type { CoreModelMessage, CoreToolResult } from '../ports/model-client';
import { capText, DEFAULT_MAX_TOOL_RESULT_CHARS } from './token-economy';

export interface HistoryHygieneOptions {
  /** How many of the most recent tool messages keep full (capped) output. */
  keepRecentToolMessages?: number;
  /** Max chars for a collapsed (old) tool result digest. */
  digestChars?: number;
  /** Max chars for a recent (kept) tool result. */
  maxToolResultChars?: number;
}

function toText(output: unknown): string {
  return typeof output === 'string' ? output : JSON.stringify(output ?? '');
}

function digest(output: unknown, digestChars: number): string {
  const text = toText(output).replace(/\s+/g, ' ').trim();
  if (text.length <= digestChars) return text;
  return `${text.slice(0, digestChars)}… [older tool result elided]`;
}

export function applyHistoryHygiene(
  messages: readonly CoreModelMessage[],
  options: HistoryHygieneOptions = {}
): CoreModelMessage[] {
  const keepRecent = Math.max(0, options.keepRecentToolMessages ?? 4);
  const digestChars = Math.max(0, options.digestChars ?? 200);
  const maxToolResultChars = options.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS;

  // Index tool messages so we can tell "recent" from "old".
  const toolMessageIndices: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === 'tool' && message.toolResults && message.toolResults.length > 0) {
      toolMessageIndices.push(index);
    }
  });
  const keepFromIndex = toolMessageIndices.length - keepRecent;
  const recentToolIndices = new Set(
    toolMessageIndices.filter((_, ordinal) => ordinal >= keepFromIndex)
  );

  return messages.map((message, index) => {
    if (message.role !== 'tool' || !message.toolResults || message.toolResults.length === 0) {
      return message;
    }
    const isRecent = recentToolIndices.has(index);
    const toolResults: CoreToolResult[] = message.toolResults.map((result) => ({
      ...result,
      output: isRecent
        ? capText(toText(result.output), maxToolResultChars).text
        : digest(result.output, digestChars),
    }));
    return { ...message, toolResults };
  });
}

/**
 * A provider may reject an input even after the estimated window check. Shrink
 * only the request copy. Never cut the latest observation, a user attachment,
 * an answer, or reasoning attached to a tool call (required by some protocols).
 * Returning undefined means that a second attempt would send the same input.
 */
export function reduceRejectedHistory(
  messages: CoreModelMessage[]
): CoreModelMessage[] | undefined {
  let saved = 0;
  const reduced = messages.map((message, index) => {
    if (index === messages.length - 1) return message;
    if (
      message.role === 'assistant' &&
      message.reasoning &&
      message.text?.trim() &&
      !message.toolCalls?.length
    ) {
      saved += message.reasoning.length;
      const copy = { ...message };
      delete copy.reasoning;
      return copy;
    }
    if (message.role !== 'tool' || !message.toolResults?.length) return message;
    const toolResults = message.toolResults.map((result) => {
      if (typeof result.output !== 'string' || result.output.length <= 2000) return result;
      const { text } = capText(result.output, 2000);
      if (text.length >= result.output.length) return result;
      saved += result.output.length - text.length;
      return { ...result, output: text };
    });
    return { ...message, toolResults };
  });
  return saved > 0 ? reduced : undefined;
}
