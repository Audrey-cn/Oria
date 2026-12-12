import type {
  ChatCompletionOptions,
  ChatCompletionResult,
  ChatMessage,
  ModelInfo,
  LLMProvider,
  ProviderKind,
} from './types';
import { visibleContent } from './visible-content';

interface AnthropicContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string | AnthropicContentBlock[];
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

interface AnthropicResponse extends Record<string, unknown> {
  id: string;
  type: string;
  role: string;
  content: AnthropicContentBlock[];
  model: string;
  stop_reason?: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
  };
}

const ANTHROPIC_MODELS: ModelInfo[] = [
  {
    id: 'claude-sonnet-4-20250514',
    name: 'Claude Sonnet 4',
    capabilities: { nativeThinking: true, temperature: true, maxTokens: true },
  },
  {
    id: 'claude-3-5-sonnet-20241022',
    name: 'Claude 3.5 Sonnet',
    capabilities: { nativeThinking: true, temperature: true, maxTokens: true },
  },
  {
    id: 'claude-3-5-haiku-20241022',
    name: 'Claude 3.5 Haiku',
    capabilities: { nativeThinking: true, temperature: true, maxTokens: true },
  },
  {
    id: 'claude-3-opus-20240229',
    name: 'Claude 3 Opus',
    capabilities: { nativeThinking: true, temperature: true, maxTokens: true },
  },
];

function toAnthropicMessages(messages: ChatMessage[]): {
  system?: string;
  messages: AnthropicMessage[];
} {
  let system: string | undefined;
  const filtered: AnthropicMessage[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      system = msg.content;
      continue;
    }
    filtered.push({ role: msg.role as 'user' | 'assistant', content: msg.content });
  }

  return { system, messages: filtered };
}

export class AnthropicProvider implements LLMProvider {
  kind: ProviderKind = 'anthropic';
  private baseUrl: string;
  private apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
  }

  async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const { system, messages } = toAnthropicMessages(options.messages);

    const body: Record<string, unknown> = {
      model: options.model,
      messages,
      max_tokens: options.maxTokens ?? 4096,
    };

    if (system) {
      body.system = system;
    }

    if (options.thinking) {
      const budgetTokens =
        options.thinking.budgetTokens >= 16384 ? options.thinking.budgetTokens : 16384;
      body.thinking = {
        type: options.thinking.type,
        budget_tokens: budgetTokens,
      };
      // Anthropic API strictly requires max_tokens > thinking.budget_tokens.
      body.max_tokens = Math.max(Number(body.max_tokens), budgetTokens + 4096);
      body.temperature = 1;
    } else if (options.temperature !== undefined) {
      body.temperature = options.temperature;
    }

    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'messages-2023-12-15',
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Anthropic chat completion failed: ${response.status} ${text.slice(0, 240)}`);
    }

    const payload = (await response.json()) as AnthropicResponse;

    return {
      ...visibleContent(payload.content, {
        message: payload,
        finishReason: payload.stop_reason,
        invalidResponse: !Array.isArray(payload.content),
      }),
      inputTokens: payload.usage?.input_tokens ?? 0,
      outputTokens: payload.usage?.output_tokens ?? 0,
      model: payload.model ?? options.model,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    return ANTHROPIC_MODELS;
  }

  async validate(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      const response = await fetch(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'messages-2023-12-15',
        },
        body: JSON.stringify({
          model: 'claude-3-5-haiku-20241022',
          max_tokens: 1,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: `${response.status}: ${text.slice(0, 120)}`,
        };
      }

      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: (err as Error).message };
    }
  }
}
