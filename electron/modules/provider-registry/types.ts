export type ProviderKind =
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'gemini'
  | 'openrouter'
  | 'ollama'
  | 'lm-studio'
  | 'openai-compatible';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ThinkingConfig {
  type: 'enabled';
  budgetTokens: number;
}

export interface ChatCompletionOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  signal?: AbortSignal;
  thinking?: ThinkingConfig;
  /** Prefer a small reasoning budget on supported endpoints for short structured replies. */
  preferShortReasoning?: boolean;
}

export interface ChatCompletionResult {
  content: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
  finishReason?: string;
  /** Private reasoning, a tool request, and a refusal can coexist with visible text. */
  hasReasoning?: boolean;
  hasToolCall?: boolean;
  blocked?: boolean;
  /** Visible text is available for display, but the full response is ambiguous or malformed. */
  invalidResponse?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  capabilities?: {
    nativeThinking?: boolean;
    temperature?: boolean;
    maxTokens?: boolean;
    maxCompletionTokens?: boolean;
  };
}

export interface LLMProvider {
  kind: ProviderKind;
  chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult>;
  listModels(): Promise<ModelInfo[]>;
  validate(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}
