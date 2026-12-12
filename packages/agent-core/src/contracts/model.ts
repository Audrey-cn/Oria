import type { AgentToolDefinition, AgentToolImagePart, JsonSchema } from './tools';

/** A provider-independent tool declaration used by the core loop. */
export interface CoreToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface CoreToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export interface CoreToolResult {
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError?: boolean;
  images?: CoreModelImagePart[];
}

export type CoreModelImagePart = AgentToolImagePart;

/** Provider-independent native file input. File data is never represented as a local path. */
export interface CoreModelFilePart {
  data: string | Uint8Array | ArrayBuffer | URL;
  mediaType: string;
  filename?: string;
}

/** Compact conversation shape owned by the pure agent loop. */
export interface CoreModelMessage {
  role: 'user' | 'assistant' | 'tool';
  text?: string;
  reasoning?: string;
  images?: CoreModelImagePart[];
  files?: CoreModelFilePart[];
  toolCalls?: CoreToolCall[];
  toolResults?: CoreToolResult[];
}

export interface CoreModelRequest {
  systemPrompt?: string;
  messages: CoreModelMessage[];
  tools: CoreToolSpec[];
  /** Request a short final answer only on a bounded, tool-free recovery step. */
  preferShortReasoning?: true;
  /** In-process routing hint from a failed attempt, used for its immediate retry only. */
  retryRoute?: number;
  signal?: AbortSignal;
}

export type ModelStopReason = 'stop' | 'tool_calls' | 'max_tokens' | 'aborted' | 'error';

/** Fully-normalized chunks consumed by the core loop. */
export type ModelStreamChunk =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_call'; toolCallId: string; toolName: string; input: Record<string, unknown> }
  | {
      type: 'usage';
      inputTokens?: number;
      totalPromptTokens?: number;
      outputTokens?: number;
      /** Included in outputTokens. Only a signal, never charged twice. */
      reasoningTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    }
  | {
      type: 'completed';
      stopReason: ModelStopReason;
      error?: string;
      /** An inferred EOF or discarded tool fragments cannot certify structured output. */
      incomplete?: true;
      /** Locally detected repeated reasoning, with no visible answer or tool. */
      reasoningLoop?: true;
      /** The provider rejected the input before producing any model output. */
      contextOverflow?: true;
      /** Position of the responding route when multiple providers are configured. */
      retryRoute?: number;
    };

export interface ModelProviderTextPart {
  type: 'text';
  text: string;
}

export interface ModelProviderReasoningPart {
  type: 'reasoning';
  text: string;
  redacted?: boolean;
  metadata?: unknown;
}

export interface ModelProviderImagePart {
  type: 'image';
  image: string | Uint8Array | ArrayBuffer | URL;
  mediaType?: string;
}

export interface ModelProviderFilePart {
  type: 'file';
  data: string | Uint8Array | ArrayBuffer | URL;
  mediaType: string;
  filename?: string;
}

export interface ModelProviderToolCallPart {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
  metadata?: unknown;
}

export interface ModelProviderToolResultPart {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError?: boolean;
  images?: ModelProviderImagePart[];
}

/** Rich replay shape at the New CC transport boundary. */
export type ModelProviderMessagePart =
  | ModelProviderTextPart
  | ModelProviderReasoningPart
  | ModelProviderImagePart
  | ModelProviderFilePart
  | ModelProviderToolCallPart
  | ModelProviderToolResultPart;

export interface ModelProviderMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: ModelProviderMessagePart[];
  createdAt: number;
  metadata?: Record<string, unknown>;
  modelInfo?: { id: string; provider: string; family?: string };
  metrics?: ModelProviderUsage & { cost?: number };
}

export interface ModelProviderUsage {
  inputTokens?: number;
  totalPromptTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokenCount?: number;
  totalCost?: number;
}

export interface ModelProviderRequest {
  systemPrompt?: string;
  messages: readonly ModelProviderMessage[];
  tools: readonly AgentToolDefinition[];
  signal?: AbortSignal;
  options?: Record<string, unknown>;
}

export type ModelProviderFinishReason = 'stop' | 'tool-calls' | 'max-tokens' | 'aborted' | 'error';

/** Raw normalized provider events; tool calls may span multiple delta events. */
export type ModelProviderEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'reasoning-delta'; text: string; redacted?: boolean; metadata?: unknown }
  | {
      type: 'tool-call-delta';
      index?: number;
      toolCallId?: string;
      toolName?: string;
      inputText?: string;
      input?: unknown;
      metadata?: unknown;
    }
  | { type: 'usage'; usage: ModelProviderUsage }
  | { type: 'finish'; reason: ModelProviderFinishReason; error?: string };

export interface ModelProvider {
  stream(
    request: ModelProviderRequest
  ): AsyncIterable<ModelProviderEvent> | Promise<AsyncIterable<ModelProviderEvent>>;
}

export function isTerminalModelProviderEvent(
  event: ModelProviderEvent
): event is Extract<ModelProviderEvent, { type: 'finish' }> {
  return event.type === 'finish';
}
