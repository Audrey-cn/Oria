/**
 * OpenAI-compatible translation for the New-CC-owned model transport (L2 / B plan).
 *
 * Pure, dependency-free functions that translate New CC's owned model contract
 * to/from an OpenAI-compatible `/chat/completions` wire format.
 * This is the family that covers OpenAI, OpenRouter, DeepSeek, and — crucially —
 * local servers (Ollama's OpenAI endpoint, LM Studio, vLLM, LiteLLM). Streaming
 * and tool-calling both live here so New CC owns capability handling in one place.
 */

import type {
  AgentToolDefinition,
  ModelProviderEvent,
  ModelProviderFilePart,
  ModelProviderFinishReason,
  ModelProviderImagePart,
  ModelProviderMessage,
  ModelProviderRequest,
} from '@oria/agent-core';
import { shortReasoningOptions } from '../../../shared/short-reasoning';
import { formatToolOutput } from '../../tool-registry/tool-ergonomics';

export interface NewCcModelTransportConfig {
  providerId: string;
  modelId: string;
  apiKey?: string;
  baseUrl?: string;
  chatCompletionPath?: string;
  temperature?: number;
  maxTokens?: number;
  /** Native-OpenAI chat models reject `max_tokens`; they want `max_completion_tokens`. */
  preferMaxCompletionTokens?: boolean;
  /**
   * 'native' (default): send `tools` and parse native `tool_calls`.
   * 'prompt': for local models without native function-calling — inject a text
   * tool protocol and parse the model's text back into tool calls (L2-d shim).
   */
  toolMode?: 'native' | 'prompt';
  /**
   * Wire format. 'openai' (default) covers OpenAI/OpenRouter/DeepSeek/local;
   * 'anthropic' uses the native Messages API (L2-a', native tool_use/thinking).
   */
  wireFormat?: 'openai' | 'anthropic';
  /** Anthropic `anthropic-version` header (default '2023-06-01'). */
  anthropicVersion?: string;
  /**
   * Extra headers merged into the request (e.g. a custom auth header for vendors
   * that don't use `Authorization: Bearer`). Merged after the standard headers.
   */
  headers?: Record<string, string>;
}

interface OpenAiToolCall {
  id?: string;
  type?: 'function';
  function?: { name?: string; arguments?: string };
}

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null | OpenAiContentPart[];
  /**
   * DeepSeek (and other thinking-mode reasoning models) REQUIRE the prior turn's
   * reasoning to be replayed in this separate field — sending it back inside
   * `content`, or omitting it, returns HTTP 400 "The `reasoning_content` in the
   * thinking mode must be passed back to the API," which aborts the agent's second
   * hop (after its first tool call) and forces a degraded fallback completion.
   */
  reasoning_content?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { file_data: string; filename?: string } };

function bytesToBase64(value: Uint8Array | ArrayBuffer): string {
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64');
  }
  return Buffer.from(value).toString('base64');
}

function imageToOpenAiUrl(part: ModelProviderImagePart): string | undefined {
  if (part.image instanceof URL) return part.image.toString();
  if (typeof part.image === 'string') {
    const image = part.image.trim();
    if (!image) return undefined;
    if (/^(?:data:|https?:\/\/)/i.test(image)) return image;
    return `data:${part.mediaType ?? 'image/png'};base64,${image}`;
  }
  return `data:${part.mediaType ?? 'image/png'};base64,${bytesToBase64(part.image)}`;
}

function nativeDataToBase64(
  value: string | Uint8Array | ArrayBuffer | URL
): { data: string; mediaType?: string } | undefined {
  if (value instanceof URL) return undefined;
  if (typeof value !== 'string') return { data: bytesToBase64(value) };
  const trimmed = value.trim();
  if (!trimmed || /^(?:https?|file):\/\//i.test(trimmed)) return undefined;
  const dataUrl = /^data:([^;,]+);base64,(.+)$/is.exec(trimmed);
  if (dataUrl) {
    return {
      mediaType: dataUrl[1].toLowerCase(),
      data: dataUrl[2].replace(/\s+/g, ''),
    };
  }
  return { data: trimmed.replace(/\s+/g, '') };
}

function safeFileName(filename: string | undefined): string | undefined {
  const basename = filename
    ?.trim()
    .split(/[\\/]+/)
    .pop()
    ?.trim();
  if (!basename) return undefined;
  let safe = '';
  for (const char of basename) {
    const codePoint = char.codePointAt(0);
    if (codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f) safe += char;
  }
  return safe.replace(/\s+/g, ' ').slice(0, 255).trim() || undefined;
}

function isPdfBase64(data: string): boolean {
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return false;
  const bytes = Buffer.from(data, 'base64');
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  );
}

function fileToOpenAiPart(part: ModelProviderFilePart): OpenAiContentPart | undefined {
  const native = nativeDataToBase64(part.data);
  const mediaType = (native?.mediaType ?? part.mediaType).toLowerCase();
  if (!native?.data || mediaType !== 'application/pdf' || !isPdfBase64(native.data)) {
    return undefined;
  }
  const filename = safeFileName(part.filename) ?? 'attachment.pdf';
  return {
    type: 'file',
    file: { file_data: native.data, filename },
  };
}

function partsToText(message: ModelProviderMessage): string {
  return message.content
    .filter((part) => part.type === 'text' || part.type === 'reasoning')
    .map((part) => (part as { text?: string }).text ?? '')
    .join('')
    .trim();
}

/** Visible answer text only — excludes reasoning, which rides in `reasoning_content`. */
function partsToAnswerText(message: ModelProviderMessage): string {
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => (part as { text?: string }).text ?? '')
    .join('')
    .trim();
}

function partsToReasoning(message: ModelProviderMessage): string {
  return message.content
    .filter((part) => part.type === 'reasoning')
    .map((part) => (part as { text?: string }).text ?? '')
    .join('')
    .trim();
}

function stringifyToolArguments(output: unknown): string {
  if (typeof output === 'string') return output;
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(output, (_key, nested) => {
      if (typeof nested !== 'object' || nested === null) return nested;
      if (seen.has(nested)) return '[Circular]';
      seen.add(nested);
      return nested;
    });
  } catch {
    if (output && typeof output === 'object') {
      return JSON.stringify({ unserializableObjectKeys: Object.keys(output) });
    }
    return String(output ?? '');
  }
}

/**
 * Strip UI-only model variant suffixes (e.g. `claude-opus-4-8[1M]`,
 * `gemini-2.5-pro[200k]`) that must never reach the provider wire.
 */
export function normalizeWireModelId(modelId: string): string {
  const trimmed = modelId.trim();
  const stripped = trimmed.replace(/\[[0-9]+[kKmM]\]$/, '').trim();
  return stripped || modelId;
}

export interface ThinkTextSplit {
  text: string;
  reasoning: string;
}

const thoughtMarkers = ['think', 'thinking', 'thought'].flatMap((name) => [
  '<' + name + '>',
  '</' + name + '>',
]);

/** Bound look-behind to the length of an unfinished marker, never the reply. */
function partialTagSuffix(text: string): string {
  const at = text.lastIndexOf('<');
  if (at < 0 || text.length - at > 10) return '';
  const suffix = text.slice(at);
  const lower = suffix.toLowerCase();
  return thoughtMarkers.some((marker) => marker.length > suffix.length && marker.startsWith(lower))
    ? suffix
    : '';
}

export interface ThinkTagStream {
  /** Split one content chunk, buffering a possible split tag for the next chunk. */
  push(chunk: string): ThinkTextSplit;
  /** Emit any buffered tag tail (an unclosed `<think>` becomes reasoning). */
  flush(): ThinkTextSplit;
}

/**
 * Stateful `<think>...</think>` extractor for local OpenAI-compatible models
 * (Ollama / llama.cpp / vLLM) that inline reasoning in `content`. Handles
 * multiple blocks, unclosed blocks, and tags split across stream deltas.
 */
export function createThinkTagStream(): ThinkTagStream {
  const open: string[] = [];
  let carry = '';
  return {
    push(chunk) {
      const source = carry + chunk;
      carry = partialTagSuffix(source);
      const body = source.slice(0, source.length - carry.length);
      let text = '';
      let reasoning = '';
      let offset = 0;
      for (const tag of body.matchAll(/<(\/?)(think(?:ing)?|thought)>/gi)) {
        const part = body.slice(offset, tag.index);
        const name = tag[2].toLowerCase();
        if (open.length || tag[1]) reasoning += part;
        else text += part;
        if (!tag[1]) open.push(name);
        else if (open.at(-1) === name) open.pop();
        offset = tag.index + tag[0].length;
      }
      if (open.length) reasoning += body.slice(offset);
      else text += body.slice(offset);
      return { text, reasoning };
    },
    flush() {
      const tail = carry;
      carry = '';
      return open.length || /^<\/?th/i.test(tail)
        ? { text: '', reasoning: tail }
        : { text: tail, reasoning: '' };
    },
  };
}

/** One-shot `<think>` extraction (complete and unclosed blocks within `content`). */
export function extractThinkTags(content: string): ThinkTextSplit {
  const stream = createThinkTagStream();
  const pushed = stream.push(content);
  const flushed = stream.flush();
  return {
    text: pushed.text + flushed.text,
    reasoning: pushed.reasoning + flushed.reasoning,
  };
}

/** Translate New CC messages (+ system prompt) into OpenAI chat messages. */
export function toOpenAiMessages(
  systemPrompt: string | undefined,
  messages: readonly ModelProviderMessage[],
  options: {
    includeFileParts?: boolean;
    requiresReasoningContentForToolCalls?: boolean;
    requiresAssistantContentForToolCalls?: boolean;
  } = {}
): OpenAiMessage[] {
  const out: OpenAiMessage[] = [];
  if (systemPrompt && systemPrompt.trim()) {
    out.push({ role: 'system', content: systemPrompt });
  }
  for (const message of messages) {
    if (message.role === 'tool') {
      const imageTurns: OpenAiMessage[] = [];
      for (const part of message.content) {
        if (part.type === 'tool-result') {
          out.push({
            role: 'tool',
            tool_call_id: part.toolCallId,
            content: formatToolOutput(part.output),
          });
          const content: OpenAiContentPart[] = [];
          for (const image of part.images ?? []) {
            const url = imageToOpenAiUrl(image);
            if (url) content.push({ type: 'image_url', image_url: { url } });
          }
          if (content.length > 0) {
            content.unshift({ type: 'text', text: `Visual result from ${part.toolName}:` });
            imageTurns.push({ role: 'user', content });
          }
        }
      }
      out.push(...imageTurns);
      continue;
    }
    if (message.role === 'assistant') {
      const toolCalls = message.content
        .filter((part) => part.type === 'tool-call')
        .map((part) => {
          const call = part as { toolCallId: string; toolName: string; input: unknown };
          return {
            id: call.toolCallId,
            type: 'function' as const,
            function: { name: call.toolName, arguments: stringifyToolArguments(call.input) },
          };
        });
      const text = partsToAnswerText(message);
      const reasoning = partsToReasoning(message);
      const hasToolCalls = toolCalls.length > 0;
      const entry: OpenAiMessage = {
        role: 'assistant',
        content: text || (hasToolCalls && options.requiresAssistantContentForToolCalls ? '' : null),
      };
      // Replay reasoning in its own field (required by DeepSeek thinking models;
      // DeepSeek also requires the field to remain present on a tool-call sub-turn
      // where the streaming response emitted no reasoning delta at all).
      if (reasoning || (hasToolCalls && options.requiresReasoningContentForToolCalls)) {
        entry.reasoning_content = reasoning;
      }
      if (hasToolCalls) entry.tool_calls = toolCalls;
      out.push(entry);
      continue;
    }
    // user
    const text = partsToText(message);
    const images = message.content.filter(
      (part): part is ModelProviderImagePart => part.type === 'image'
    );
    const files =
      options.includeFileParts === false
        ? []
        : message.content
            .filter((part): part is ModelProviderFilePart => part.type === 'file')
            .map(fileToOpenAiPart)
            .filter((part): part is OpenAiContentPart => Boolean(part));
    if (images.length === 0 && files.length === 0) {
      out.push({ role: 'user', content: text });
      continue;
    }
    const content: OpenAiContentPart[] = [];
    if (text) content.push({ type: 'text', text });
    for (const image of images) {
      const url = imageToOpenAiUrl(image);
      if (url) content.push({ type: 'image_url', image_url: { url } });
    }
    content.push(...files);
    if (content.length > 0) out.push({ role: 'user', content });
  }
  return out;
}

/** Translate New CC tool definitions into the OpenAI `tools` array. */
export function toOpenAiTools(tools: readonly AgentToolDefinition[]):
  | Array<{
      type: 'function';
      function: { name: string; description: string; parameters: Record<string, unknown> };
    }>
  | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema ?? { type: 'object', properties: {} },
    },
  }));
}

/** Build the OpenAI-compatible `/chat/completions` request body for a streaming run. */
export function buildOpenAiChatBody(
  request: ModelProviderRequest,
  config: NewCcModelTransportConfig
): Record<string, unknown> {
  const isDeepSeek = config.providerId.toLowerCase() === 'deepseek';
  const body: Record<string, unknown> = {
    model: normalizeWireModelId(config.modelId),
    messages: toOpenAiMessages(request.systemPrompt, request.messages, {
      includeFileParts: config.providerId.toLowerCase() === 'openai',
      requiresReasoningContentForToolCalls: isDeepSeek,
      requiresAssistantContentForToolCalls: isDeepSeek,
    }),
    stream: true,
    // Required for the provider to return token usage (incl. prompt-cache hit tokens)
    // on a STREAMING response — without it usage/cache tracking stays at zero.
    stream_options: { include_usage: true },
  };
  const tools = toOpenAiTools(request.tools);
  if (!tools && request.options?.preferShortReasoning === true) {
    Object.assign(
      body,
      shortReasoningOptions(resolveChatCompletionsUrl(config), normalizeWireModelId(config.modelId))
    );
  }
  if (tools) {
    body.tools = tools;
    if (!isDeepSeek) body.tool_choice = 'auto';
  }
  if (typeof config.temperature === 'number') body.temperature = config.temperature;
  if (typeof config.maxTokens === 'number') {
    if (config.preferMaxCompletionTokens) body.max_completion_tokens = config.maxTokens;
    else body.max_tokens = config.maxTokens;
  }
  return body;
}

export function mapOpenAiFinishReason(
  reason: string | null | undefined
): ModelProviderFinishReason {
  switch (reason?.toLowerCase()) {
    case 'stop':
    case 'end_turn':
    case 'stop_sequence':
    case 'eos':
    case 'eos_token':
      return 'stop';
    case 'length':
    case 'max_tokens':
    case 'max_output_tokens':
      return 'max-tokens';
    case 'tool_calls':
    case 'tool_use':
    case 'function_call':
      return 'tool-calls';
    default:
      // Filtered/unknown endings cannot authorize the prompt tool protocol.
      return reason ? 'error' : 'stop';
  }
}

interface OpenAiStreamChunk {
  choices?: Array<{
    index?: number;
    error?: unknown;
    delta?: {
      error?: unknown;
      content?: string | null;
      refusal?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      thinking?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
    finish_reason?: string | null;
    native_finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
    reasoning_tokens?: number;
    // OpenAI/Gemini report cache hits here; DeepSeek uses prompt_cache_hit/miss_tokens.
    prompt_tokens_details?: { cached_tokens?: number };
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  };
}

/**
 * Parse one OpenAI SSE `data:` JSON payload into owned model events.
 * The caller strips the `data: ` prefix and handles the `[DONE]` sentinel.
 *
 * Pass a stateful `thinkStream` when parsing a live stream so `<think>` tags
 * split across deltas are buffered instead of leaking; without it, extraction
 * is per-chunk (complete/unclosed blocks still work).
 */
export function parseOpenAiStreamData(
  jsonText: string,
  thinkStream?: ThinkTagStream
): ModelProviderEvent[] {
  let chunk: OpenAiStreamChunk;
  try {
    chunk = JSON.parse(jsonText) as OpenAiStreamChunk;
    // Malformed OpenAI SSE payload produces no provider events.
  } catch {
    return [];
  }
  const events: ModelProviderEvent[] = [];
  const choice = chunk.choices?.[0];
  const delta = choice?.delta;
  // We request one candidate. Never join the name from one candidate to
  // arguments, a stop signal, or a refusal from a different one.
  if (
    (chunk.choices !== undefined && (!Array.isArray(chunk.choices) || chunk.choices.length > 1)) ||
    (choice?.index !== undefined && choice.index !== 0) ||
    choice?.error ||
    delta?.error
  ) {
    return [{ type: 'finish', reason: 'error', error: 'Invalid or ambiguous model response.' }];
  }
  const reasoning = delta?.reasoning_content || delta?.reasoning || delta?.thinking;
  if (typeof reasoning === 'string' && reasoning) {
    events.push({ type: 'reasoning-delta', text: reasoning });
  }
  if (delta?.content && typeof delta.content !== 'string') {
    return [{ type: 'finish', reason: 'error', error: 'Unsupported streaming content block.' }];
  }
  if (delta?.content) {
    const split = thinkStream ? thinkStream.push(delta.content) : extractThinkTags(delta.content);
    if (split.reasoning) events.push({ type: 'reasoning-delta', text: split.reasoning });
    if (split.text) events.push({ type: 'text-delta', text: split.text });
  }
  for (const call of delta?.tool_calls ?? []) {
    const rawIndex = (call as { index?: number }).index;
    const index = typeof rawIndex === 'number' ? rawIndex : undefined;
    // A delta carrying neither a name nor argument text is not a usable
    // tool-call fragment (e.g. `tool_calls: [{}]` from a local server) — never
    // let it materialize as a phantom call.
    if (!call.function?.name && !call.function?.arguments) continue;
    events.push({
      type: 'tool-call-delta',
      index,
      // OpenAI/DeepSeek streaming put the tool-call `id` on the FIRST chunk only;
      // continuation chunks carry just `index` + a slice of `arguments`. New CC's
      // accumulator keys each delta by `toolCallId ?? tool_${index}`, so forwarding
      // the id would key chunk 1 under the id but later chunks under `tool_${index}`
      // — splitting the argument deltas off the named call, leaving it with empty
      // arguments that zod then rejects as "Invalid input". Key purely by index when
      // the provider supplies one (it always does for streaming tool calls); only
      // fall back to the id when there is no index. New CC synthesizes a stable
      // internal id and uses it consistently for the round-trip, so dropping the
      // provider id here is safe.
      toolCallId: index == null ? call.id : undefined,
      toolName: call.function?.name,
      inputText: call.function?.arguments,
    });
  }
  if (chunk.usage) {
    const reasoningTokens =
      chunk.usage.completion_tokens_details?.reasoning_tokens ??
      chunk.usage.output_tokens_details?.reasoning_tokens ??
      chunk.usage.reasoning_tokens;
    // Prompt-cache hit tokens: DeepSeek reports them directly; OpenAI/Gemini nest
    // them under prompt_tokens_details. Surfaced as cacheReadTokens for cost/ratio.
    const cacheRead =
      chunk.usage.prompt_cache_hit_tokens ?? chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
    events.push({
      type: 'usage',
      usage: {
        inputTokens: chunk.usage.prompt_tokens ?? 0,
        totalPromptTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens ?? 0,
        ...(typeof reasoningTokens === 'number' &&
          Number.isSafeInteger(reasoningTokens) &&
          reasoningTokens > 0 && {
            reasoningTokenCount: reasoningTokens,
          }),
        cacheReadTokens: cacheRead,
      },
    });
  }
  if (delta?.refusal) {
    events.push({ type: 'finish', reason: 'error', error: 'Model refused the request.' });
  } else if (choice?.finish_reason || choice?.native_finish_reason) {
    // A normalized stop must not hide a native truncation or rejection.
    const reason = mapOpenAiFinishReason(choice.finish_reason || choice.native_finish_reason);
    const native = mapOpenAiFinishReason(choice.native_finish_reason);
    const resolved =
      reason === 'error' || native === 'error'
        ? 'error'
        : native === 'max-tokens'
          ? 'max-tokens'
          : native === 'tool-calls' && reason === 'stop'
            ? 'error'
            : reason;
    events.push({ type: 'finish', reason: resolved });
  }
  return events;
}

/**
 * Normalize a provider base URL to its OpenAI-compatible endpoint. Ollama serves
 * its native API at the host root but its OpenAI-compatible API under `/v1`; New CC
 * defaults Ollama to the native host, so point the OpenAI transport at `/v1`.
 */
export function normalizeOpenAiCompatibleBaseUrl(
  providerId: string,
  baseUrl?: string
): string | undefined {
  if (providerId === 'ollama' || providerId === 'ollama-openai') {
    const base = (baseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, '');
    return /\/v\d+$/.test(base) ? base : `${base}/v1`;
  }
  return baseUrl;
}

/** Resolve the full chat-completions URL from a base URL + optional path. */
export function resolveChatCompletionsUrl(config: NewCcModelTransportConfig): string {
  const base = (config.baseUrl ?? '').replace(/\/+$/, '');
  const path = (config.chatCompletionPath ?? 'chat/completions').replace(/^\/+/, '');
  return base ? `${base}/${path}` : `/${path}`;
}
