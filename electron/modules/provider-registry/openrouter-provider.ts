import type {
  ChatCompletionOptions,
  ChatCompletionResult,
  ModelInfo,
  LLMProvider,
  ProviderKind,
} from './types';
import {
  providerCircuitBreaker,
  providerCredentialScope,
  providerErrorFromResponse,
} from './circuit-breaker';
import { openAIChatResult } from './visible-content';

interface OpenRouterModel {
  id: string;
  name?: string;
}

interface OpenRouterModelsResponse {
  data?: OpenRouterModel[];
}

export class OpenRouterProvider implements LLMProvider {
  kind: ProviderKind = 'openrouter';
  private baseUrl: string;
  private apiKey?: string;
  private siteUrl: string;
  private appName: string;
  private credentialScope: string;

  constructor(baseUrl: string, apiKey?: string, siteUrl?: string, appName?: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.siteUrl = siteUrl ?? 'https://github.com/Audrey-cn/Oria';
    this.appName = appName ?? 'Oria';
    this.credentialScope = providerCredentialScope(apiKey);
  }

  async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
    return providerCircuitBreaker.execute(
      {
        endpoint: `${this.baseUrl}/chat/completions`,
        credentialScope: this.credentialScope,
        model: options.model,
      },
      () => this.requestChatCompletion(options),
      { signal: options.signal }
    );
  }

  private async requestChatCompletion(
    options: ChatCompletionOptions
  ): Promise<ChatCompletionResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'HTTP-Referer': this.siteUrl,
      'X-Title': this.appName,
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

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      throw await providerErrorFromResponse(response, 'OpenRouter chat completion failed');
    }

    return openAIChatResult(await response.json(), options.model);
  }

  async listModels(): Promise<ModelInfo[]> {
    return providerCircuitBreaker.execute(
      { endpoint: `${this.baseUrl}/models`, credentialScope: this.credentialScope, model: '' },
      () => this.requestModels()
    );
  }

  private async requestModels(): Promise<ModelInfo[]> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'HTTP-Referer': this.siteUrl,
      'X-Title': this.appName,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const response = await fetch(`${this.baseUrl}/models`, { headers });
    if (!response.ok) {
      throw await providerErrorFromResponse(response, 'OpenRouter model list failed');
    }

    const payload = (await response.json()) as OpenRouterModelsResponse;
    return (payload.data ?? []).map((m) => ({
      id: m.id ?? 'unknown',
      name: m.name ?? m.id ?? 'unknown',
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
