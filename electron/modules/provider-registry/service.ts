import { shortReasoningOptions } from '../../shared/short-reasoning';
import type {
  ProviderKind,
  ChatCompletionOptions,
  ChatCompletionResult,
  ModelInfo,
  LLMProvider,
} from './types';
import type { RuntimeModelConfig } from '../model-settings/types';
import { AnthropicProvider } from './anthropic-provider';
import { OpenRouterProvider } from './openrouter-provider';
import { openAIChatResult, singleCandidate, visibleContent } from './visible-content';
import { inferProviderKind, defaultRawBaseUrl } from '../provider-catalog';
import {
  normalizeProviderError,
  providerCircuitBreaker,
  providerCredentialScope,
  providerErrorFromResponse,
} from './circuit-breaker';

/** Keep registry-created providers and custom registrations behind the same boundary. */
class CircuitProtectedProvider implements LLMProvider {
  readonly kind: ProviderKind;
  private readonly credentialScope: string;

  constructor(
    private readonly provider: LLMProvider,
    private readonly baseUrl: string,
    apiKey?: string,
    private readonly validateViaModels = false
  ) {
    this.kind = provider.kind;
    this.credentialScope = providerCredentialScope(apiKey);
  }

  private key(model: string, operation: 'chat' | 'models' | 'validate') {
    const path =
      operation === 'chat'
        ? this.kind === 'anthropic'
          ? '/messages'
          : this.kind === 'ollama'
            ? '/api/chat'
            : this.kind === 'gemini'
              ? `/models/${encodeURIComponent(model)}:generateContent`
              : '/chat/completions'
        : operation === 'models'
          ? this.kind === 'ollama'
            ? '/api/tags'
            : '/models'
          : '/validate';
    return {
      endpoint: `${this.baseUrl.replace(/\/+$/, '')}${path}`,
      credentialScope: this.credentialScope,
      model,
    };
  }

  chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
    return providerCircuitBreaker.execute(
      this.key(options.model, 'chat'),
      () => this.provider.chatCompletion(options),
      { signal: options.signal }
    );
  }

  listModels(): Promise<ModelInfo[]> {
    return providerCircuitBreaker.execute(this.key('', 'models'), () => this.provider.listModels());
  }

  async validate(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      if (this.validateViaModels) {
        await this.listModels();
        return { ok: true, latencyMs: Date.now() - start };
      }
      return await providerCircuitBreaker.execute(this.key('', 'validate'), async () => {
        const result = await this.provider.validate();
        if (!result.ok)
          throw normalizeProviderError(new Error(result.error ?? 'Provider validation failed'));
        return result;
      });
    } catch (error) {
      return { ok: false, latencyMs: Date.now() - start, error: (error as Error).message };
    }
  }
}

function protectProvider(provider: LLMProvider, baseUrl: string, apiKey?: string): LLMProvider {
  // OpenRouter also supports direct construction, so it protects its own requests.
  if (provider instanceof CircuitProtectedProvider || provider instanceof OpenRouterProvider)
    return provider;
  return new CircuitProtectedProvider(
    provider,
    baseUrl,
    apiKey,
    provider instanceof OpenAICompatibleProvider ||
      provider instanceof OllamaProvider ||
      provider instanceof GeminiProvider
  );
}

class OpenAICompatibleProvider implements LLMProvider {
  kind: ProviderKind;
  private baseUrl: string;
  private apiKey?: string;
  private providerId: string;

  constructor(providerId: string, kind: ProviderKind, baseUrl: string, apiKey?: string) {
    this.providerId = providerId;
    this.kind = kind;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
  }

  async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const body: Record<string, unknown> = {
      model: options.model,
      messages: options.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: false,
    };
    if (options.temperature !== undefined) body.temperature = options.temperature;
    if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
    if (options.preferShortReasoning) {
      Object.assign(body, shortReasoningOptions(`${this.baseUrl}/chat/completions`, options.model));
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      throw await providerErrorFromResponse(response, 'Chat completion failed');
    }

    return openAIChatResult(await response.json(), options.model);
  }

  async listModels(): Promise<ModelInfo[]> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const response = await fetch(`${this.baseUrl}/models`, { headers });
    if (!response.ok) throw await providerErrorFromResponse(response, 'Model list failed');

    const payload = (await response.json()) as { data?: Array<{ id?: string }> };
    return (payload.data ?? []).map((m) => ({
      id: m.id ?? 'unknown',
      name: m.id ?? 'unknown',
    }));
  }

  async validate(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.listModels();
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: (err as Error).message };
    }
  }
}

class OllamaProvider implements LLMProvider {
  kind: ProviderKind = 'ollama';
  private baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: options.model,
        messages: options.messages.map((m) => ({ role: m.role, content: m.content })),
        stream: false,
        options: {
          temperature: options.temperature,
          num_predict: options.maxTokens,
        },
      }),
      signal: options.signal,
    });

    if (!response.ok) {
      throw await providerErrorFromResponse(response, 'Ollama chat failed');
    }

    const payload = (await response.json()) as {
      message?: Record<string, unknown>;
      done_reason?: string;
      done?: boolean;
      model?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };

    return {
      ...visibleContent(payload.message?.content, {
        message: payload.message,
        envelope: payload,
        invalidResponse: payload.done !== undefined && payload.done !== true,
        finishReason: payload.done_reason,
      }),
      inputTokens: payload.prompt_eval_count ?? 0,
      outputTokens: payload.eval_count ?? 0,
      model: payload.model ?? options.model,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    const response = await fetch(`${this.baseUrl}/api/tags`);
    if (!response.ok) throw await providerErrorFromResponse(response, 'Ollama model list failed');
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    return (payload.models ?? []).map((m) => ({
      id: m.name ?? 'unknown',
      name: m.name ?? 'unknown',
    }));
  }

  async validate(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.listModels();
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: (err as Error).message };
    }
  }
}

class GeminiProvider implements LLMProvider {
  kind: ProviderKind = 'gemini';
  private baseUrl: string;
  private apiKey?: string;

  constructor(baseUrl: string, apiKey?: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
  }

  async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
    const key = this.apiKey ? `?key=${encodeURIComponent(this.apiKey)}` : '';
    const response = await fetch(
      `${this.baseUrl}/models/${encodeURIComponent(options.model)}:generateContent${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: options.messages.map((message) => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: message.content }],
          })),
          generationConfig: {
            ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
            ...(options.maxTokens !== undefined ? { maxOutputTokens: options.maxTokens } : {}),
          },
        }),
        signal: options.signal,
      }
    );

    if (!response.ok) {
      throw await providerErrorFromResponse(response, 'Gemini chat failed');
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        index?: number;
        content?: { role?: string; parts?: unknown[] };
        finishReason?: string;
        safetyRatings?: Array<{ blocked?: boolean }>;
      }>;
      promptFeedback?: { blockReason?: string; safetyRatings?: Array<{ blocked?: boolean }> };
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
      modelVersion?: string;
    };
    const feedback = payload.promptFeedback;
    const blockReason =
      feedback?.blockReason === 'BLOCK_REASON_UNSPECIFIED' ? undefined : feedback?.blockReason;
    return {
      ...singleCandidate(payload.candidates, (candidate) =>
        visibleContent(candidate?.content?.parts, {
          envelope: payload,
          candidate,
          message: candidate?.content,
          gemini: true,
          finishReason: candidate ? candidate.finishReason : blockReason,
          reasoningTokens: payload.usageMetadata?.thoughtsTokenCount,
          blocked:
            Boolean(blockReason) ||
            [feedback?.safetyRatings, candidate?.safetyRatings].some(
              (ratings) =>
                Array.isArray(ratings) && ratings.some((rating) => rating?.blocked === true)
            ),
        })
      ),
      inputTokens: payload.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: payload.usageMetadata?.candidatesTokenCount ?? 0,
      model: payload.modelVersion ?? options.model,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    const key = this.apiKey ? `?key=${encodeURIComponent(this.apiKey)}` : '';
    const response = await fetch(`${this.baseUrl}/models${key}`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw await providerErrorFromResponse(response, 'Gemini model list failed');
    const payload = (await response.json()) as {
      models?: Array<{ name?: string; displayName?: string }>;
    };
    return (payload.models ?? []).map((model) => {
      const id = (model.name ?? 'unknown').replace(/^models\//, '');
      return { id, name: model.displayName ?? id };
    });
  }

  async validate(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.listModels();
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: (err as Error).message };
    }
  }
}

function resolveProviderEndpoint(
  providerType: string,
  configuredUrl?: string
): { kind: ProviderKind; baseUrl: string } {
  const kind = inferProviderKind(providerType) as ProviderKind;
  const baseUrl = configuredUrl ?? defaultRawBaseUrl(kind) ?? 'https://api.openai.com/v1';
  // Gemini exposes native and OpenAI-compatible APIs under different paths on the same host.
  if (kind === 'gemini' && /\/openai\/?$/.test(URL.parse(baseUrl)?.pathname ?? '')) {
    return { kind: 'openai-compatible', baseUrl };
  }
  return { kind, baseUrl };
}

class ProviderRegistryService {
  private providers: Map<string, LLMProvider> = new Map();

  register(providerId: string, provider: LLMProvider): void {
    this.providers.set(providerId, protectProvider(provider, `registered-provider:${providerId}`));
  }

  unregister(providerId: string): void {
    this.providers.delete(providerId);
  }

  get(providerId: string): LLMProvider | undefined {
    return this.providers.get(providerId);
  }

  list(): Array<{ providerId: string; kind: ProviderKind }> {
    return Array.from(this.providers.entries()).map(([providerId, provider]) => ({
      providerId,
      kind: provider.kind,
    }));
  }

  async createFromConfig(config: {
    providerId: string;
    providerType?: string;
    baseUrl?: string;
    apiKey?: string;
  }): Promise<LLMProvider> {
    const { kind, baseUrl } = resolveProviderEndpoint(
      config.providerType ?? config.providerId,
      config.baseUrl
    );

    if (kind === 'ollama') {
      return protectProvider(new OllamaProvider(baseUrl), baseUrl);
    }

    if (kind === 'anthropic') {
      return protectProvider(
        new AnthropicProvider(baseUrl, config.apiKey ?? ''),
        baseUrl,
        config.apiKey
      );
    }

    if (kind === 'openrouter') {
      return new OpenRouterProvider(baseUrl, config.apiKey);
    }

    if (kind === 'gemini') {
      return protectProvider(new GeminiProvider(baseUrl, config.apiKey), baseUrl, config.apiKey);
    }

    return protectProvider(
      new OpenAICompatibleProvider(config.providerId, kind, baseUrl, config.apiKey),
      baseUrl,
      config.apiKey
    );
  }

  resolveProvider(providerId: string, config: RuntimeModelConfig): LLMProvider {
    const existing = this.providers.get(providerId);
    if (existing) return existing;

    const { kind, baseUrl } = resolveProviderEndpoint(providerId, config.baseUrl);

    if (kind === 'ollama') {
      return protectProvider(new OllamaProvider(baseUrl), baseUrl);
    }

    if (kind === 'anthropic') {
      return protectProvider(
        new AnthropicProvider(baseUrl, config.apiKey ?? ''),
        baseUrl,
        config.apiKey
      );
    }

    if (kind === 'openrouter') {
      return new OpenRouterProvider(baseUrl, config.apiKey);
    }

    if (kind === 'gemini') {
      return protectProvider(new GeminiProvider(baseUrl, config.apiKey), baseUrl, config.apiKey);
    }

    return protectProvider(
      new OpenAICompatibleProvider(providerId, kind, baseUrl, config.apiKey),
      baseUrl,
      config.apiKey
    );
  }

  async chatCompletionWithProvider(
    providerId: string,
    config: RuntimeModelConfig,
    options: ChatCompletionOptions
  ): Promise<ChatCompletionResult> {
    const provider = this.resolveProvider(providerId, config);
    return provider.chatCompletion(options);
  }
}

export const providerRegistryService = new ProviderRegistryService();
