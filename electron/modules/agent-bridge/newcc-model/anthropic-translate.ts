/**
 * Anthropic-native translation for the New-CC-owned model transport (L2-a').
 *
 * Pure, dependency-free functions that translate New CC's owned model contract
 * to/from the Anthropic **Messages API** wire format
 * (`/v1/messages`, SSE). This is the "rock-solid" path: Claude's native tool use
 * (`tool_use`/`tool_result` blocks) and extended thinking, with no prompt-mode shim
 * — so when New CC owns the transport for a hosted Claude model, tool calling is
 * first-class rather than reconstructed from text.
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
import type { NewCcModelTransportConfig } from './openai-translate';
import { formatToolOutput } from '../../tool-registry/tool-ergonomics';

/** Anthropic requires `max_tokens`; used when the config doesn't set one. */
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;
export const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

type AnthropicTextBlock = { type: 'text'; text: string };
type AnthropicThinkingBlock = { type: 'thinking'; thinking: string };
type AnthropicImageBlock = {
  type: 'image';
  source: { type: 'base64'; media_type: string; data: string };
};
type AnthropicDocumentBlock = {
  type: 'document';
  source: { type: 'base64'; media_type: 'application/pdf'; data: string };
  title?: string;
};
type AnthropicContentBlock =
  | AnthropicThinkingBlock
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicDocumentBlock
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | {
      type: 'tool_result';
      tool_use_id: string;
      is_error?: boolean;
      content: string | Array<AnthropicTextBlock | AnthropicImageBlock>;
    };

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

function partsToText(message: ModelProviderMessage): string {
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

const ANTHROPIC_IMAGE_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function bytesToBase64(value: Uint8Array | ArrayBuffer): string {
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64');
  }
  return Buffer.from(value).toString('base64');
}

function parseDataUrl(value: string): { mediaType: string; data: string } | undefined {
  const match = /^data:([^;,]+);base64,(.+)$/is.exec(value.trim());
  if (!match) return undefined;
  return { mediaType: match[1].toLowerCase(), data: match[2].replace(/\s+/g, '') };
}

function imageToAnthropicBlock(part: ModelProviderImagePart): AnthropicImageBlock | undefined {
  let mediaType = (part.mediaType ?? 'image/png').toLowerCase();
  let data: string | undefined;
  if (part.image instanceof URL) return undefined;
  if (typeof part.image === 'string') {
    const image = part.image.trim();
    if (!image || /^https?:\/\//i.test(image)) return undefined;
    const dataUrl = parseDataUrl(image);
    if (dataUrl) {
      mediaType = dataUrl.mediaType;
      data = dataUrl.data;
    } else {
      data = image.replace(/\s+/g, '');
    }
  } else {
    data = bytesToBase64(part.image);
  }
  if (!ANTHROPIC_IMAGE_MEDIA_TYPES.has(mediaType) || !data) return undefined;
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: mediaType,
      data,
    },
  };
}

function safeDocumentTitle(filename: string | undefined): string | undefined {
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

function fileToAnthropicBlock(part: ModelProviderFilePart): AnthropicDocumentBlock | undefined {
  let mediaType = part.mediaType.toLowerCase();
  let data: string | undefined;
  if (part.data instanceof URL) return undefined;
  if (typeof part.data === 'string') {
    const value = part.data.trim();
    if (!value || /^(?:https?|file):\/\//i.test(value)) return undefined;
    const dataUrl = parseDataUrl(value);
    if (dataUrl) {
      mediaType = dataUrl.mediaType;
      data = dataUrl.data;
    } else {
      data = value.replace(/\s+/g, '');
    }
  } else {
    data = bytesToBase64(part.data);
  }
  if (mediaType !== 'application/pdf' || !data || !isPdfBase64(data)) return undefined;
  const title = safeDocumentTitle(part.filename);
  return {
    type: 'document',
    source: { type: 'base64', media_type: 'application/pdf', data },
    ...(title ? { title } : {}),
  };
}

function userContentBlocks(message: ModelProviderMessage): AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  const text = partsToText(message);
  if (text) blocks.push({ type: 'text', text });
  for (const part of message.content) {
    const block =
      part.type === 'image'
        ? imageToAnthropicBlock(part)
        : part.type === 'file'
          ? fileToAnthropicBlock(part)
          : undefined;
    if (block) blocks.push(block);
  }
  return blocks;
}

/** Merge consecutive same-role messages — Anthropic requires roles to alternate. */
function mergeConsecutiveRoles(messages: AnthropicMessage[]): AnthropicMessage[] {
  const merged: AnthropicMessage[] = [];
  for (const message of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === message.role) {
      last.content.push(...message.content);
    } else {
      merged.push({ role: message.role, content: [...message.content] });
    }
  }
  return merged;
}

/**
 * Translate New CC model messages into Anthropic `messages`. New CC's `tool` role (tool
 * results) maps to a **user** message of `tool_result` blocks — Anthropic carries
 * tool results on the user turn, not a dedicated role. Assistant tool calls become
 * `tool_use` blocks. Empty-content messages are dropped (Anthropic rejects them), and
 * consecutive same-role messages are merged (Anthropic requires alternating roles —
 * e.g. a real user turn followed by a tool-result turn would otherwise be two `user`
 * messages in a row).
 */
export function toAnthropicMessages(
  messages: readonly ModelProviderMessage[],
  options: { requiresThinkingForToolCalls?: boolean } = {}
): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const blocks: AnthropicContentBlock[] = [];
      for (const part of message.content) {
        if (part.type === 'tool-result') {
          const text = formatToolOutput(part.output);
          const imageBlocks = (part.images ?? [])
            .map(imageToAnthropicBlock)
            .filter((block): block is AnthropicImageBlock => Boolean(block));
          blocks.push({
            type: 'tool_result',
            tool_use_id: part.toolCallId,
            ...(part.isError ? { is_error: true } : {}),
            content: imageBlocks.length > 0 ? [{ type: 'text', text }, ...imageBlocks] : text,
          });
        }
      }
      if (blocks.length > 0) out.push({ role: 'user', content: blocks });
      continue;
    }
    if (message.role === 'assistant') {
      const blocks: AnthropicContentBlock[] = [];
      const thinking = partsToReasoning(message);
      const hasToolCalls = message.content.some((part) => part.type === 'tool-call');
      if (thinking || (hasToolCalls && options.requiresThinkingForToolCalls)) {
        blocks.push({ type: 'thinking', thinking });
      }
      const text = partsToText(message);
      if (text) blocks.push({ type: 'text', text });
      for (const part of message.content) {
        if (part.type === 'tool-call') {
          const call = part as { toolCallId: string; toolName: string; input: unknown };
          blocks.push({
            type: 'tool_use',
            id: call.toolCallId,
            name: call.toolName,
            input: call.input ?? {},
          });
        }
      }
      if (blocks.length > 0) out.push({ role: 'assistant', content: blocks });
      continue;
    }
    // user
    const blocks = userContentBlocks(message);
    if (blocks.length > 0) out.push({ role: 'user', content: blocks });
  }
  return mergeConsecutiveRoles(out);
}

/** Translate New CC tool definitions into the Anthropic `tools` array. */
export function toAnthropicTools(
  tools: readonly AgentToolDefinition[]
): Array<{ name: string; description: string; input_schema: Record<string, unknown> }> | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema ?? { type: 'object', properties: {} },
  }));
}

/** Build the Anthropic `/v1/messages` request body for a streaming run. */
export function buildAnthropicBody(
  request: ModelProviderRequest,
  config: NewCcModelTransportConfig
): Record<string, unknown> {
  const requiresThinkingForToolCalls =
    (typeof config.baseUrl === 'string' && /deepseek/i.test(config.baseUrl)) ||
    /deepseek/i.test(config.providerId);
  const body: Record<string, unknown> = {
    model: config.modelId,
    max_tokens: config.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
    messages: toAnthropicMessages(request.messages, { requiresThinkingForToolCalls }),
    stream: true,
  };
  if (request.systemPrompt && request.systemPrompt.trim()) {
    body.system = request.systemPrompt;
  }
  const tools = toAnthropicTools(request.tools);
  if (tools) {
    body.tools = tools;
    body.tool_choice = { type: 'auto' };
  }
  if (typeof config.temperature === 'number') body.temperature = config.temperature;
  return body;
}

export function mapAnthropicStopReason(
  reason: string | null | undefined
): ModelProviderFinishReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'max-tokens';
    case 'tool_use':
      return 'tool-calls';
    default:
      return reason ? 'error' : 'stop';
  }
}

interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  error?: { type?: string; message?: string };
  message?: { usage?: AnthropicUsage };
  content_block?: { type?: string; id?: string; name?: string; input?: unknown };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: AnthropicUsage;
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

function usageEvent(usage: AnthropicUsage): ModelProviderEvent {
  return {
    type: 'usage',
    usage: {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    },
  };
}

/**
 * Parse one Anthropic SSE `data:` JSON payload into owned model events. The caller
 * strips the `data: ` prefix; Anthropic's `event:` lines are ignored because each
 * data payload already carries its own `type`. Stateless: every event carries the
 * content-block `index`, so the runtime accumulates `tool_use` input deltas itself.
 */
export function parseAnthropicStreamData(jsonText: string): ModelProviderEvent[] {
  let event: AnthropicStreamEvent;
  try {
    event = JSON.parse(jsonText) as AnthropicStreamEvent;
    // Malformed SSE payload produces no provider events.
  } catch {
    return [];
  }
  const events: ModelProviderEvent[] = [];
  switch (event.type) {
    case 'message_start': {
      if (event.message?.usage) events.push(usageEvent(event.message.usage));
      break;
    }
    case 'content_block_start': {
      const block = event.content_block;
      if (block?.type === 'tool_use') {
        events.push({
          type: 'tool-call-delta',
          index: event.index,
          // Deliberately omit the block id: only content_block_start carries it,
          // while the input_json_delta chunks that follow carry just `index`. New CC
          // accumulates deltas by `toolCallId ?? tool_${index}`, so forwarding the id here
          // would key this opening delta under the id but every argument delta under
          // `tool_${index}` — splitting the JSON off the named call and leaving it
          // with empty input that zod rejects as "Invalid input". Key purely by the
          // content-block index, which Anthropic always supplies.
          toolName: block.name,
          inputText: '',
          ...(block.input !== undefined ? { input: block.input } : {}),
        });
      }
      break;
    }
    case 'content_block_delta': {
      const delta = event.delta;
      if (delta?.type === 'text_delta' && delta.text) {
        events.push({ type: 'text-delta', text: delta.text });
      } else if (delta?.type === 'thinking_delta' && delta.thinking) {
        events.push({ type: 'reasoning-delta', text: delta.thinking });
      } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        events.push({ type: 'tool-call-delta', index: event.index, inputText: delta.partial_json });
      }
      break;
    }
    case 'message_delta': {
      if (event.usage) events.push(usageEvent(event.usage));
      if (event.delta?.stop_reason) {
        events.push({ type: 'finish', reason: mapAnthropicStopReason(event.delta.stop_reason) });
      }
      break;
    }
    case 'error': {
      events.push({
        type: 'finish',
        reason: 'error',
        error: event.error?.message ?? event.error?.type ?? 'Anthropic provider error',
      });
      break;
    }
    // content_block_stop / message_stop / ping → no-op
    default:
      break;
  }
  return events;
}

/** Anthropic auth + version headers for a streaming Messages request. */
export function buildAnthropicHeaders(config: NewCcModelTransportConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'anthropic-version': config.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION,
  };
  if (config.apiKey) headers['x-api-key'] = config.apiKey;
  return headers;
}

/** Resolve the full `/v1/messages` URL from the base URL. */
export function resolveAnthropicMessagesUrl(config: NewCcModelTransportConfig): string {
  const base = (config.baseUrl?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
  return /\/v\d+$/.test(base) ? `${base}/messages` : `${base}/v1/messages`;
}
