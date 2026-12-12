import { assertNoCompletionError } from './circuit-breaker';
import type { ChatCompletionResult } from './types';

const thoughtTags = ['think', 'thinking', 'thought'];

/** Keep quoted JSON values and Markdown examples intact, even within a thought. */
export function stripInlineThoughts(raw: string): { content: string; hasReasoning: boolean } {
  if (!raw.includes('<')) return { content: raw, hasReasoning: false };

  // Scan once. Consume escapes as tokens too, so an unterminated string cannot
  // make the matcher re-scan its tail from every escaped quote.
  // A JSON fence may wrap the entire response. Only its quoted strings
  // represent literals. Other explicitly labelled code is an example.
  const tokens =
    /\\["\\]|"(?:\\[^\r\n]|[^"\\\r\n])*"|```(?!json)[a-z][\s\S]*?```|`[^`\r\n]*`|<(\/?)(think(?:ing)?|thought)(?=[\s>]|$)(?:[^<>]*>)?|<(\/?)(th[a-z]{0,6})$/gi;
  const visible: string[] = [];
  const stack: string[] = [];
  let start = 0;
  let hasReasoning = false;
  for (const match of raw.matchAll(tokens)) {
    if (!match[0].startsWith('<')) continue;
    const name = (match[2] ?? match[4]).toLowerCase();
    if (!match[2] && !thoughtTags.some((tag) => tag.startsWith(name))) continue;
    hasReasoning = true;
    if (match[1] || match[3]) {
      // Some templates prefill the opening tag. Nothing before an orphan
      // closing tag is safe to expose as the answer.
      if (!stack.length) visible.length = 0;
      else if (stack.at(-1) === name) stack.pop();
      if (!stack.length) start = match.index + match[0].length;
    } else {
      if (!stack.length) visible.push(raw.slice(start, match.index));
      stack.push(name);
    }
  }
  if (!stack.length) visible.push(raw.slice(start));
  return { content: visible.join(''), hasReasoning };
}

type Fields = Record<string, unknown>;
type VisibleResult = Pick<
  ChatCompletionResult,
  'content' | 'hasReasoning' | 'hasToolCall' | 'blocked' | 'finishReason' | 'invalidResponse'
>;

function present(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  return Boolean(value);
}

function hasThought(part: Fields): boolean {
  return [
    part.thought,
    part.thinking,
    part.reasoning,
    part.reasoning_content,
    part.reasoning_details,
    part.thinking_content,
  ].some(present);
}

function hasTool(part: Fields): boolean {
  return [
    part.tool_calls,
    part.function_call,
    part.functionCall,
    part.tool_call,
    part.tool_use,
    part.functionResponse,
    part.tool_result,
    part.arguments,
  ].some(present);
}

const textKeys = new Set([
  'type',
  'text',
  'index',
  'id',
  'annotations',
  'logprobs',
  'citations',
  'cache_control',
  'thought',
  'thoughtSignature',
]);
const thoughtType = /^(?:reasoning(?:[._-].+)?|thinking|redacted_thinking|thought)$/i;
const toolReason =
  /^(?:tool_calls?|function_call|tool_use|server_tool_use|malformed_function_call|unexpected_tool_call)$/i;
const completed = /^(stop|stop_sequence|end_turn|eos|eos_token)$/i;
const limited = /^(length|max_tokens|max_output_tokens)$/i;
const blockedReason =
  /^(?:refusal|content_filter|safety|recitation|blocklist|prohibited_content|spii|image_safety|image_prohibited_content|image_recitation|blocked)$/i;

// Only one answer was requested. Keep the first answer for display, but never
// treat an unexpected alternative as permission to publish or request a retry.
export function singleCandidate<T extends { index?: number }>(
  candidates: T[] | undefined,
  decode: (item?: T) => VisibleResult
): VisibleResult {
  const items = Array.isArray(candidates) ? candidates : [];
  const first = decode(items[0]);
  if (
    items.length === 1 &&
    items[0] &&
    typeof items[0] === 'object' &&
    !Array.isArray(items[0]) &&
    (items[0].index === undefined || items[0].index === 0)
  )
    return first;
  for (const item of items.slice(1)) {
    const other = decode(item);
    if (other.blocked) first.blocked = true;
    if (other.hasToolCall) first.hasToolCall = true;
  }
  return { ...first, invalidResponse: true };
}

export function visibleContent(
  content: unknown,
  {
    message: source,
    envelope,
    candidate,
    invalidResponse = false,
    finishReason,
    nativeFinishReason,
    reasoningTokens,
    blocked = false,
    gemini = false,
  }: {
    message?: Fields | null;
    envelope?: Fields;
    candidate?: Fields;
    invalidResponse?: boolean;
    finishReason?: string;
    nativeFinishReason?: string;
    reasoningTokens?: number;
    blocked?: boolean;
    gemini?: boolean;
  }
): VisibleResult {
  const message = source ?? {};
  let hasToolCall = false;
  for (const level of [envelope, candidate, message]) {
    assertNoCompletionError(level);
    hasToolCall ||= !!level && hasTool(level);
    invalidResponse ||=
      level?.status === 'incomplete' ||
      level?.status === 'in_progress' ||
      level?.status === 'cancelled' ||
      level?.status === 'canceled';
    blocked ||= present(level?.refusal) || level?.blocked === true || level?.type === 'refusal';
  }
  invalidResponse ||=
    typeof message !== 'object' ||
    Array.isArray(message) ||
    (message.role !== undefined && message.role !== (gemini ? 'model' : 'assistant')) ||
    (content != null && !Array.isArray(content) && (gemini || typeof content !== 'string')) ||
    (finishReason !== undefined &&
      (typeof finishReason !== 'string' || !finishReason.trim()) &&
      !nativeFinishReason) ||
    (nativeFinishReason != null && typeof nativeFinishReason !== 'string');
  const reasons = [finishReason, nativeFinishReason]
    .filter((reason): reason is string => typeof reason === 'string' && reason.trim().length > 0)
    .map((reason) => reason.trim());
  const privateMessage =
    message.thought === true ||
    message.thinking === true ||
    (typeof message.type === 'string' && thoughtType.test(message.type));
  let hasReasoning = privateMessage || hasThought(message) || (reasoningTokens ?? 0) > 0;
  hasToolCall ||=
    (typeof message.type === 'string' && toolReason.test(message.type)) ||
    reasons.some((reason) => toolReason.test(reason));
  blocked ||= reasons.some((reason) => blockedReason.test(reason));

  const text: string[] = [];
  if (privateMessage) content = undefined;
  if (typeof content === 'string') text.push(content);
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object' || Array.isArray(part)) {
        invalidResponse = true;
        continue;
      }
      assertNoCompletionError(part);
      const type = typeof part.type === 'string' ? part.type : '';
      const thought = hasThought(part) || thoughtType.test(type);
      const tool = hasTool(part) || toolReason.test(type);
      const refusal = present(part.refusal) || blockedReason.test(type);
      hasReasoning ||= thought;
      hasToolCall ||= tool;
      blocked ||= refusal;
      if (tool || refusal) continue;
      // A dedicated thought block is expected. An answer block carrying
      // conflicting private fields cannot be silently removed from JSON.
      if (thoughtType.test(type) || part.thought === true) continue;
      if (
        thought ||
        typeof part.text !== 'string' ||
        (gemini ? 'type' in part : type !== 'text' && type !== 'output_text') ||
        Object.keys(part).some((key) => !textKeys.has(key))
      ) {
        invalidResponse = true;
        continue;
      }
      text.push(part.text);
    }
  }
  // Join first so a tag spanning two text blocks cannot expose its body.
  const visible = stripInlineThoughts(text.join(''));
  return {
    content:
      gemini && !visible.hasReasoning
        ? text
            .map((part) => part.trim())
            .filter(Boolean)
            .join('\n')
        : visible.content,
    // A normalized "stop" must not mask a native length limit or error.
    finishReason:
      reasons.find((reason) => !completed.test(reason) && !limited.test(reason)) ??
      reasons.find((reason) => limited.test(reason)) ??
      reasons[0],
    ...(invalidResponse && { invalidResponse: true }),
    ...((hasReasoning || visible.hasReasoning) && { hasReasoning: true }),
    ...(hasToolCall && { hasToolCall: true }),
    ...(blocked && { blocked: true }),
  };
}

interface OpenAIResponse extends Fields {
  choices?: Array<{
    index?: number;
    message?: Fields;
    finish_reason?: string;
    native_finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
    reasoning_tokens?: number;
  };
  model?: string;
}

export function openAIChatResult(raw: unknown, model: string): ChatCompletionResult {
  const payload = (raw ?? {}) as OpenAIResponse;
  return {
    ...singleCandidate(payload.choices, (choice) =>
      visibleContent(choice?.message?.content, {
        envelope: payload,
        candidate: choice,
        message: choice?.message,
        finishReason: choice?.finish_reason,
        nativeFinishReason: choice?.native_finish_reason,
        reasoningTokens:
          payload.usage?.completion_tokens_details?.reasoning_tokens ??
          payload.usage?.output_tokens_details?.reasoning_tokens ??
          payload.usage?.reasoning_tokens,
      })
    ),
    inputTokens: payload.usage?.prompt_tokens ?? 0,
    outputTokens: payload.usage?.completion_tokens ?? 0,
    model: payload.model ?? model,
  };
}
