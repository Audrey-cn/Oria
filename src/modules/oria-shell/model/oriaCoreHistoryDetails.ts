import type { OriaCoreHistoryMessageView, OriaCoreMessageThinking } from './types';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Read only textual reasoning; opaque signatures/encrypted provider state are never displayed. */
function reasoningText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(reasoningText).filter(Boolean).join('\n\n');
  const part = record(value);
  if (typeof part.text === 'string') return part.text;
  if (typeof part.thinking === 'string') return part.thinking;
  if (part.summary) return reasoningText(part.summary);
  return '';
}

export function historyThinking(
  message: OriaCoreHistoryMessageView
): OriaCoreMessageThinking | undefined {
  // Providers frequently repeat the same reasoning under multiple aliases.
  const texts = [
    message.thinking,
    message.reasoning,
    message.reasoning_content,
    message.reasoning_details,
  ]
    .map(reasoningText)
    .filter((text) => text.trim());
  const unique = texts.filter(
    (text, index) =>
      !texts.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.includes(text) &&
          (other.length > text.length || otherIndex < index)
      )
  );
  if (!unique.length) return;
  const elapsed = record(message.thinking).elapsedMs;
  return {
    text: unique.join('\n\n'),
    ...(typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0
      ? { elapsedMs: elapsed }
      : {}),
  };
}

export interface HistoryToolCall {
  id: string;
  name: string;
  args?: Record<string, unknown>;
}

export function historyToolCalls(message: OriaCoreHistoryMessageView): HistoryToolCall[] {
  const calls = [...(message.tool_calls ?? []), ...(message.toolCalls ?? [])];
  const seen = new Set<string>();
  return calls.flatMap((value): HistoryToolCall[] => {
    const call = record(value);
    const fn = record(call.function);
    const id = call.id ?? call.toolCallId ?? call.tool_call_id;
    const name = fn.name ?? call.name ?? call.toolName;
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      typeof name !== 'string' ||
      !name.trim() ||
      seen.has(id)
    )
      return [];
    seen.add(id);
    let args = fn.arguments ?? call.arguments ?? call.args ?? call.input;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        args = undefined;
      }
    }
    return [
      {
        id,
        name,
        ...(args && typeof args === 'object' && !Array.isArray(args)
          ? { args: args as Record<string, unknown> }
          : {}),
      },
    ];
  });
}

export function historyToolId(message: OriaCoreHistoryMessageView): string | undefined {
  return message.toolId?.trim() || message.tool_call_id?.trim() || undefined;
}
