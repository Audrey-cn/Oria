/**
 * Chat completion fallback for providers that support a direct /chat/completions endpoint.
 * Used when the native agent run fails to produce assistant text.
 */

import type { ModelPreferences } from '../model-settings';
import { usageTrackerService } from '../usage-tracker';
import { resolveMaxTokens, resolveTemperature, resolveReasoningEffort } from './model-preferences';
import type { AgentBridgeConfig, ChatCompletionResponseLike } from './types-internal';

interface AnthropicContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

interface AnthropicResponse {
  content: AnthropicContentBlock[];
  stop_reason?: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use';
  usage?: { input_tokens?: number; output_tokens?: number };
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

export class ChatCompletionFallback {
  constructor(private config: () => AgentBridgeConfig | null) {}

  canUse(): boolean {
    const cfg = this.config();
    if (!cfg?.baseUrl) return false;
    return [
      'deepseek',
      'openai',
      'openai-compatible',
      'openrouter',
      'lm-studio',
      'anthropic',
      'gemini',
    ].includes(cfg.providerId);
  }

  modelId(): string {
    const cfg = this.config();
    if (!cfg) return '';

    return cfg.modelId;
  }

  baseUrl(): string {
    const base = this.config()?.baseUrl || '';
    if (this.config()?.providerId === 'deepseek') {
      return base.replace(/\/anthropic\/?$/, '');
    }
    return base;
  }

  endpoint(): string {
    if (this.config()?.providerId === 'gemini') {
      const key = this.config()?.apiKey ? `?key=${encodeURIComponent(this.config()!.apiKey!)}` : '';
      return `${this.baseUrl().replace(/\/+$/, '')}/models/${encodeURIComponent(
        this.modelId()
      )}:generateContent${key}`;
    }

    const path = this.config()?.chatCompletionPath?.trim() || 'chat/completions';
    return `${this.baseUrl().replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  }

  extractText(payload: ChatCompletionResponseLike): string {
    const firstChoice = payload.choices?.[0];
    const content = firstChoice?.message?.content;
    if (typeof content === 'string' && content.trim()) return content.trim();

    if (Array.isArray(content)) {
      const text = content
        .filter((part) => part.type === 'text' && part.text?.trim())
        .map((part) => part.text)
        .join('\n')
        .trim();
      if (text) return text;
    }

    return firstChoice?.text?.trim() || '';
  }

  buildAnthropicRequest(
    message: string,
    preferences?: ModelPreferences
  ): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
    const cfg = this.config()!;
    const capabilities = cfg.modelCapabilities;
    const maxTokens = resolveMaxTokens(cfg.maxTokens, preferences);
    const temperature = resolveTemperature(cfg.temperature, preferences);
    const reasoningEffort = resolveReasoningEffort(preferences);

    const thinkingEnabled =
      capabilities?.nativeThinking &&
      (preferences?.thinking === 'on' || preferences?.intelligence === 'high');

    const url = `${this.baseUrl().replace(/\/+$/, '')}/v1/messages`;
    const headers: Record<string, string> = {
      'x-api-key': cfg.apiKey || '',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'messages-2023-12-15',
      'Content-Type': 'application/json',
      ...(cfg.headers ?? {}),
    };

    const body: Record<string, unknown> = {
      model: this.modelId(),
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: message }],
    };

    if (thinkingEnabled) {
      const budgetTokens = maxTokens >= 16384 ? maxTokens : 16384;
      body.thinking = { type: 'enabled', budget_tokens: budgetTokens };
      body.max_tokens = Math.max(maxTokens, budgetTokens + 4096);
      body.temperature = 1;
    } else if (capabilities?.temperature !== false) {
      body.temperature = temperature;
    }

    if (!thinkingEnabled && reasoningEffort && capabilities?.nativeThinking) {
      const budgetTokens = maxTokens >= 16384 ? maxTokens : 16384;
      body.thinking = { type: 'enabled', budget_tokens: budgetTokens };
      body.max_tokens = Math.max(maxTokens, budgetTokens + 4096);
      body.temperature = 1;
    }

    return { url, headers, body };
  }

  buildOpenRouterHeaders(): Record<string, string> {
    return {
      'HTTP-Referer': 'https://github.com/Audrey-cn/Oria',
      'X-Title': 'Oria',
    };
  }

  extractAnthropicText(payload: AnthropicResponse, includeThinking = false): string {
    const parts: string[] = [];
    for (const block of payload.content) {
      if (block.type === 'text' && block.text?.trim()) {
        parts.push(block.text.trim());
      } else if (block.type === 'thinking' && includeThinking && block.thinking?.trim()) {
        parts.push(block.thinking.trim());
      }
    }
    return parts.join('\n').trim();
  }

  extractGeminiText(payload: GeminiResponse): string {
    return (
      payload.candidates?.[0]?.content?.parts
        ?.map((part) => part.text?.trim() ?? '')
        .filter(Boolean)
        .join('\n')
        .trim() ?? ''
    );
  }

  async runAnthropic(
    message: string,
    activeSessionId: string | null,
    preferences?: ModelPreferences
  ): Promise<string> {
    const cfg = this.config();
    if (!cfg || !this.canUse()) return '';

    const { url, headers, body } = this.buildAnthropicRequest(message, preferences);

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(
        `Anthropic fallback failed: ${response.status} ${response.statusText} ${responseBody.slice(0, 240)}`
      );
    }

    const payload = (await response.json()) as AnthropicResponse;
    const text = this.extractAnthropicText(payload);

    try {
      const usage = payload.usage;
      usageTrackerService.record({
        sessionId: activeSessionId ?? 'unknown',
        runId: `fallback-${Date.now()}`,
        providerId: cfg.providerId,
        modelId: this.modelId(),
        inputTokens: usage?.input_tokens ?? 0,
        outputTokens: usage?.output_tokens ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        latencyMs: 0,
        status: 'success',
        error: null,
      });
    } catch {
      /* non-blocking */
    }

    return text;
  }

  async run(
    message: string,
    activeSessionId: string | null,
    preferences?: ModelPreferences
  ): Promise<string> {
    const cfg = this.config();
    if (!cfg || !this.canUse()) return '';

    if (cfg.providerId === 'anthropic') {
      return this.runAnthropic(message, activeSessionId, preferences);
    }

    if (cfg.providerId === 'gemini') {
      return this.runGemini(message, activeSessionId, preferences);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (cfg.providerId === 'openrouter') {
      Object.assign(headers, this.buildOpenRouterHeaders());
    }
    Object.assign(headers, cfg.headers ?? {});
    if (cfg.apiKey) {
      headers.Authorization = `Bearer ${cfg.apiKey}`;
    }

    const capabilities = cfg.modelCapabilities;
    const maxTokens = resolveMaxTokens(cfg.maxTokens, preferences);
    const reasoningEffort = resolveReasoningEffort(preferences);
    const useConservativeOptions =
      cfg.providerId === 'openai-compatible' && capabilities?.source === 'unknown';
    const body: Record<string, unknown> = {
      model: this.modelId(),
      messages: [{ role: 'user', content: message }],
      stream: false,
    };

    if (
      capabilities?.temperature === true ||
      (!useConservativeOptions && capabilities?.temperature !== false)
    ) {
      body.temperature = resolveTemperature(cfg.temperature, preferences);
    }

    if (capabilities?.maxCompletionTokens) {
      body.max_completion_tokens = maxTokens;
    } else if (
      capabilities?.maxTokens === true ||
      (!useConservativeOptions && capabilities?.maxTokens !== false)
    ) {
      body.max_tokens = maxTokens;
    }

    if (reasoningEffort && capabilities?.nativeThinkingParameter === 'reasoning_effort') {
      body.reasoning_effort = reasoningEffort;
    } else if (reasoningEffort && capabilities?.nativeThinkingParameter === 'reasoning') {
      body.reasoning = { effort: reasoningEffort };
    }

    const response = await fetch(this.endpoint(), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(
        `Chat completion fallback failed: ${response.status} ${response.statusText} ${responseBody.slice(0, 240)}`
      );
    }

    const payload = (await response.json()) as ChatCompletionResponseLike;
    try {
      const usage = payload.usage;
      usageTrackerService.record({
        sessionId: activeSessionId ?? 'unknown',
        runId: `fallback-${Date.now()}`,
        providerId: cfg?.providerId ?? 'unknown',
        modelId: this.modelId(),
        inputTokens: usage?.prompt_tokens ?? 0,
        outputTokens: usage?.completion_tokens ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        latencyMs: 0,
        status: 'success',
        error: null,
      });
    } catch {
      /* non-blocking */
    }
    return this.extractText(payload);
  }

  async runGemini(
    message: string,
    activeSessionId: string | null,
    preferences?: ModelPreferences
  ): Promise<string> {
    const cfg = this.config();
    if (!cfg || !this.canUse()) return '';

    const generationConfig: Record<string, unknown> = {};
    const maxTokens = resolveMaxTokens(cfg.maxTokens, preferences);
    const temperature = resolveTemperature(cfg.temperature, preferences);
    if (temperature !== undefined) generationConfig.temperature = temperature;
    if (maxTokens !== undefined) generationConfig.maxOutputTokens = maxTokens;

    const response = await fetch(this.endpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.headers ?? {}),
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: message }] }],
        ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
      }),
    });

    if (!response.ok) {
      const responseBody = await response.text();
      throw new Error(
        `Gemini fallback failed: ${response.status} ${response.statusText} ${responseBody.slice(0, 240)}`
      );
    }

    const payload = (await response.json()) as GeminiResponse;
    try {
      usageTrackerService.record({
        sessionId: activeSessionId ?? 'unknown',
        runId: `fallback-${Date.now()}`,
        providerId: cfg.providerId,
        modelId: this.modelId(),
        inputTokens: payload.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: payload.usageMetadata?.candidatesTokenCount ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        latencyMs: 0,
        status: 'success',
        error: null,
      });
    } catch {
      /* non-blocking */
    }

    return this.extractGeminiText(payload);
  }
}
