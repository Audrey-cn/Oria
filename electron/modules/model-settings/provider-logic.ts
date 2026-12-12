import { app, safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type {
  ModelProviderConfig,
  ModelSettings,
  ModelIntelligence,
  ModelSpeed,
  ModelThinkingMode,
  ProviderModel,
  ProviderModelCapabilities,
  ProviderDiagnosticResult,
} from './types';
import { ensureParentDir } from '../../shared/fs-utils';
import { defaultBaseUrl as catalogBaseUrl, getProviderAuth } from '../provider-catalog';
import {
  dedupeModels,
  normalizeModelId,
  normalizeSettings,
  providerKind,
} from './model-validation';

export interface StoredProviderConfig {
  providerId: string;
  providerType?: string;
  displayName?: string;
  baseUrl?: string;
  modelListPath?: string;
  chatCompletionPath?: string;
  openRouterReferer?: string;
  openRouterTitle?: string;
  contextWindowOverride?: number;
  temperature?: number;
  maxTokens?: number;
  encryptedApiKey?: string;
  updatedAt?: string;
  models?: ProviderModel[];
}

export interface StoredModelSettings {
  theme: 'light' | 'dark' | 'auto';
  modelProvider: string;
  modelName: string;
  temperature: number;
  maxTokens: number;
  modelIntelligence: ModelIntelligence;
  modelSpeed: ModelSpeed;
  modelThinkingMode: ModelThinkingMode;
  providers: Record<string, StoredProviderConfig>;
}

export function defaultSettings(): StoredModelSettings {
  return {
    theme: 'auto',
    modelProvider: 'anthropic',
    modelName: 'claude-sonnet-4-20250514',
    temperature: 0.7,
    maxTokens: 4096,
    modelIntelligence: 'standard',
    modelSpeed: 'standard',
    modelThinkingMode: 'auto',
    providers: {},
  };
}

export function getSettingsPath(): string {
  return join(app.getPath('userData'), 'model-settings.json');
}

export function readSettings(): StoredModelSettings {
  const filePath = getSettingsPath();
  if (!existsSync(filePath)) {
    return defaultSettings();
  }

  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<StoredModelSettings>;
    return normalizeSettings({ ...defaultSettings(), ...parsed });
  } catch (error) {
    console.warn('[model-settings] Failed to read settings:', error);
    return defaultSettings();
  }
}

export function writeSettings(settings: StoredModelSettings): void {
  const filePath = getSettingsPath();
  ensureParentDir(filePath);
  writeFileSync(filePath, JSON.stringify(settings, null, 2), 'utf-8');
}

export function encryptSecret(secret: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is not available on this device. API keys were not saved.');
  }

  return safeStorage.encryptString(secret).toString('base64');
}

export function decryptStoredSecret(value?: string): string | undefined {
  if (!value) return undefined;

  const buffer = Buffer.from(value, 'base64');
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure storage is not available on this device. API keys cannot be read.');
  }

  try {
    return safeStorage.decryptString(buffer);
  } catch (error) {
    console.warn('[model-settings] Decryption failed:', error);
    return undefined;
  }
}

export function hasReadableStoredSecret(value?: string): boolean {
  if (!value || !safeStorage.isEncryptionAvailable()) return false;
  return decryptStoredSecret(value) !== undefined;
}

export function providerEnvApiKey(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string
): string | undefined {
  const kind = providerKind(provider);
  const providerId = typeof provider === 'string' ? provider : provider.providerId;
  const names = [
    `${providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`,
    `${kind.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`,
  ];

  switch (kind) {
    case 'anthropic':
      names.push('ANTHROPIC_API_KEY');
      break;
    case 'openai':
    case 'openai-compatible':
      names.push('OPENAI_API_KEY');
      break;
    case 'deepseek':
      names.push('DEEPSEEK_API_KEY');
      break;
    case 'gemini':
      names.push('GEMINI_API_KEY', 'GOOGLE_API_KEY');
      break;
    case 'openrouter':
      names.push('OPENROUTER_API_KEY');
      break;
  }

  for (const name of Array.from(new Set(names))) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

export function providerApiKey(provider: StoredProviderConfig): string | undefined {
  return providerEnvApiKey(provider) ?? decryptStoredSecret(provider.encryptedApiKey);
}

export function providerApiKeyCandidates(provider: StoredProviderConfig): string[] {
  return Array.from(
    new Set(
      [providerEnvApiKey(provider), decryptStoredSecret(provider.encryptedApiKey)].filter(Boolean)
    )
  ) as string[];
}

export function toPublicProviderConfig(provider: StoredProviderConfig): ModelProviderConfig {
  return {
    providerId: provider.providerId,
    providerType: provider.providerType,
    displayName: provider.displayName,
    baseUrl: provider.baseUrl,
    modelListPath: provider.modelListPath,
    chatCompletionPath: provider.chatCompletionPath,
    openRouterReferer: provider.openRouterReferer,
    openRouterTitle: provider.openRouterTitle,
    contextWindowOverride: provider.contextWindowOverride,
    temperature: provider.temperature,
    maxTokens: provider.maxTokens,
    apiKeyConfigured:
      hasReadableStoredSecret(provider.encryptedApiKey) || Boolean(providerEnvApiKey(provider)),
    updatedAt: provider.updatedAt,
    models: provider.models ?? [],
  };
}

export function toPublicSettings(settings: StoredModelSettings): ModelSettings {
  return {
    theme: settings.theme,
    modelProvider: settings.modelProvider,
    modelName: settings.modelName,
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    modelIntelligence: settings.modelIntelligence,
    modelSpeed: settings.modelSpeed,
    modelThinkingMode: settings.modelThinkingMode,
    providers: Object.fromEntries(
      Object.entries(settings.providers).map(([providerId, provider]) => [
        providerId,
        toPublicProviderConfig(provider),
      ])
    ),
  };
}

export function defaultBaseUrl(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string
): string | undefined {
  const id = typeof provider === 'string' ? provider : provider.providerType || provider.providerId;
  return catalogBaseUrl(id);
}

export function modelListBaseUrl(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  baseUrl: string
): string {
  if (
    providerKind(provider) === 'deepseek' &&
    /^https:\/\/api\.deepseek\.com(?:[/?#]|$)/iu.test(baseUrl)
  ) {
    return 'https://api.deepseek.com';
  }

  return baseUrl;
}

export function modelListPath(
  provider: Pick<StoredProviderConfig, 'modelListPath'> | string
): string {
  if (typeof provider === 'string') return 'models';
  return provider.modelListPath?.trim() || 'models';
}

export function chatCompletionPath(
  provider: Pick<StoredProviderConfig, 'chatCompletionPath'> | string
): string {
  if (typeof provider === 'string') return 'chat/completions';
  return provider.chatCompletionPath?.trim() || 'chat/completions';
}

export function runtimeProviderId(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string
): string {
  const kind = providerKind(provider);
  if (
    ['lm-studio', 'openai-compatible', 'vllm', 'litellm', 'one-api', 'ollama-openai'].includes(kind)
  ) {
    return 'openai-compatible';
  }
  if (kind === 'anthropic-compatible') {
    return 'anthropic-compatible';
  }
  return kind;
}

export function isCustomCompatibleProvider(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string
): boolean {
  const kind = providerKind(provider);
  return [
    'openai-compatible',
    'anthropic-compatible',
    'lm-studio',
    'vllm',
    'litellm',
    'one-api',
    'ollama-openai',
  ].includes(kind);
}

export function joinEndpoint(baseUrl: string, endpoint: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${endpoint.replace(/^\/+/, '')}`;
}

export function modelListEndpointCandidates(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  baseUrl: string,
  endpoint = 'models'
): string[] {
  const endpoints = [endpoint.trim() || 'models'];
  if (
    (isCustomCompatibleProvider(provider) || providerKind(provider) === 'deepseek') &&
    endpoints[0] === 'models'
  ) {
    try {
      const url = new URL(baseUrl);
      if (!url.pathname.replace(/\/+$/, '').endsWith('/v1')) {
        endpoints.push('v1/models');
      }
    } catch (error) {
      console.warn('[model-settings] URL parse failed:', error);
      endpoints.push('v1/models');
    }
  }

  return Array.from(new Set(endpoints));
}

export async function fetchOpenAiCompatibleModels(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  baseUrl: string,
  apiKey?: string,
  endpoint = 'models'
): Promise<ProviderModel[]> {
  const auth = getProviderAuth(providerKind(provider));
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) {
    headers[auth.header] = auth.scheme === 'raw' ? apiKey : `Bearer ${apiKey}`;
  }

  const endpoints = [endpoint.trim() || 'models'];
  const endpointCandidates = modelListEndpointCandidates(provider, baseUrl, endpoints[0]);

  let lastError: Error | null = null;
  const attempted: string[] = [];
  const discovered: ProviderModel[] = [];
  for (const candidate of endpointCandidates) {
    attempted.push(candidate);
    const response = await fetch(joinEndpoint(baseUrl, candidate), {
      headers,
      ...(apiKey ? { redirect: 'error' as const } : {}),
    });
    if (!response.ok) {
      const bodyText =
        typeof response.text === 'function' ? await response.text().catch(() => '') : '';
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `Authentication failed: provider rejected the API key (${response.status} ${response.statusText}). ${bodyText.slice(0, 160)}`.trim()
        );
      }

      if (response.status === 404) {
        lastError = new Error(`Model list endpoint not found: tried ${attempted.join(', ')}`);
      } else {
        lastError = new Error(
          `Model list request failed: ${response.status} ${response.statusText} ${bodyText.slice(0, 160)}`.trim()
        );
      }
      continue;
    }

    let payload: { data?: unknown[]; models?: unknown[] };
    try {
      payload = (await response.json()) as { data?: unknown[]; models?: unknown[] };
    } catch (error) {
      throw new Error(
        `Model list response is not valid JSON: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    const rawModels = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];
    const models = rawModels
      .map((item) => normalizeModelId(item, provider))
      .filter((model): model is ProviderModel => Boolean(model));
    if (models.length > 0) discovered.push(...models);
  }

  // Union every endpoint's models instead of stopping at the first non-empty
  // one — some vendors split their catalog across `/models` and `/v1/models`.
  if (discovered.length === 0) {
    if (lastError) throw lastError;
    throw new Error('Model list is empty: service responded but returned no models.');
  }
  return dedupeModels(discovered);
}

export function chatProbeModelId(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType' | 'models'>,
  settings: Pick<StoredModelSettings, 'modelProvider' | 'modelName'>
): string {
  const configuredModel =
    settings.modelProvider === provider.providerId ? settings.modelName : provider.models?.[0]?.id;
  return configuredModel || provider.models?.[0]?.id || 'gpt-4o-mini';
}

export async function fetchOpenAiCompatibleChatProbe(
  provider: StoredProviderConfig,
  settings: Pick<StoredModelSettings, 'modelProvider' | 'modelName'>,
  baseUrl: string,
  apiKey?: string
): Promise<void> {
  const auth = getProviderAuth(providerKind(provider));
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers[auth.header] = auth.scheme === 'raw' ? apiKey : `Bearer ${apiKey}`;
  }
  if (providerKind(provider) === 'openrouter') {
    headers['HTTP-Referer'] = provider.openRouterReferer || 'https://github.com/Audrey-cn/Oria';
    headers['X-Title'] = provider.openRouterTitle || 'Oria';
  }

  const body = {
    model: chatProbeModelId(provider, settings),
    messages: [{ role: 'user', content: 'Reply with OK.' }],
    max_tokens: 4,
    temperature: 0,
  };

  const response = await fetch(joinEndpoint(baseUrl, chatCompletionPath(provider)), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const bodyText =
      typeof response.text === 'function' ? await response.text().catch(() => '') : '';
    throw new Error(
      `Chat completion probe failed: ${response.status} ${response.statusText} ${bodyText.slice(0, 160)}`.trim()
    );
  }
}

export async function fetchAnthropicChatProbe(
  provider: StoredProviderConfig,
  settings: Pick<StoredModelSettings, 'modelProvider' | 'modelName'>,
  baseUrl: string,
  apiKey?: string
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }

  const modelId = chatProbeModelId(provider, settings);
  const body = {
    model: modelId,
    max_tokens: 4,
    messages: [{ role: 'user', content: 'Reply with OK.' }],
  };

  // Anthropic Messages endpoint: /v1/messages
  let messagesPath = 'v1/messages';
  try {
    const url = new URL(baseUrl);
    if (url.pathname.replace(/\/+$/, '').endsWith('/v1')) {
      messagesPath = 'messages';
    }
  } catch {
    /* ignore */
  }

  const response = await fetch(joinEndpoint(baseUrl, messagesPath), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const bodyText =
      typeof response.text === 'function' ? await response.text().catch(() => '') : '';
    throw new Error(
      `Anthropic messages probe failed: ${response.status} ${response.statusText} ${bodyText.slice(0, 160)}`.trim()
    );
  }
}

export async function fetchOllamaModels(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  baseUrl: string
): Promise<ProviderModel[]> {
  const response = await fetch(joinEndpoint(baseUrl, 'api/tags'), {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Ollama model list request failed: ${response.status} ${response.statusText}`);
  }

  const payload = (await response.json()) as { models?: unknown[] };
  return (payload.models ?? [])
    .map((item) => normalizeModelId(item, provider))
    .filter((model): model is ProviderModel => Boolean(model));
}

export async function fetchGeminiModels(
  baseUrl: string,
  apiKey?: string
): Promise<ProviderModel[]> {
  const key = apiKey ? `?key=${encodeURIComponent(apiKey)}` : '';
  const response = await fetch(joinEndpoint(baseUrl, `models${key}`), {
    headers: { Accept: 'application/json' },
    ...(apiKey ? { redirect: 'error' as const } : {}),
  });
  if (!response.ok) {
    throw new Error(`Gemini model list request failed: ${response.status} ${response.statusText}`);
  }

  const payload = (await response.json()) as { models?: Array<Record<string, unknown>> };
  return (payload.models ?? [])
    .map((model) => {
      const id = typeof model.name === 'string' ? model.name.replace(/^models\//, '').trim() : '';
      if (!id) return undefined;
      return normalizeModelId(
        {
          ...model,
          id,
          name:
            typeof model.displayName === 'string' && model.displayName.trim()
              ? model.displayName.trim()
              : id,
        },
        'gemini'
      );
    })
    .filter((model): model is ProviderModel => Boolean(model));
}

export async function fetchAnthropicModels(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  baseUrl: string,
  apiKey?: string
): Promise<ProviderModel[]> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }

  // Try /v1/models first, fall back to /models if the base already includes /v1
  const endpointCandidates = (() => {
    try {
      const url = new URL(baseUrl);
      const trimmed = url.pathname.replace(/\/+$/, '');
      if (trimmed.endsWith('/v1')) {
        return ['models'];
      }
    } catch {
      /* ignore */
    }
    return ['v1/models', 'models'];
  })();

  let lastError: Error | null = null;
  const discovered: ProviderModel[] = [];
  for (const endpoint of endpointCandidates) {
    const response = await fetch(joinEndpoint(baseUrl, endpoint), {
      headers,
      ...(apiKey ? { redirect: 'error' as const } : {}),
    });
    if (!response.ok) {
      const bodyText =
        typeof response.text === 'function' ? await response.text().catch(() => '') : '';
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `Authentication failed: Anthropic rejected the API key (${response.status}). ${bodyText.slice(0, 160)}`.trim()
        );
      }
      lastError = new Error(
        `Anthropic model list request failed: ${response.status} ${response.statusText} ${bodyText.slice(0, 160)}`.trim()
      );
      continue;
    }

    // Anthropic /v1/models returns { data: [{ id, display_name, ... }] }
    // (same envelope shape as OpenAI)
    let payload: { data?: unknown[]; models?: unknown[] };
    try {
      payload = (await response.json()) as { data?: unknown[]; models?: unknown[] };
    } catch (error) {
      throw new Error(
        `Anthropic model list response is not valid JSON: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    const rawModels = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload.models)
        ? payload.models
        : [];
    const models = rawModels
      .map((item) => normalizeModelId(item, provider))
      .filter((model): model is ProviderModel => Boolean(model));
    if (models.length > 0) discovered.push(...models);
  }

  if (discovered.length === 0) {
    if (lastError) throw lastError;
    throw new Error('Anthropic model list is empty: service responded but returned no models.');
  }
  return dedupeModels(discovered);
}

export async function discoverOllamaModels(
  baseUrl: string = 'http://localhost:11434'
): Promise<ProviderModel[] | null> {
  try {
    const response = await fetch(joinEndpoint(baseUrl, 'api/tags'), {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string; id?: string }> };
    const results: ProviderModel[] = [];
    for (const item of payload.models ?? []) {
      const id = (item.name ?? item.id ?? '').trim();
      if (!id) continue;
      const name = id;
      const lower = id.toLowerCase();
      const capabilities: ProviderModelCapabilities = {};
      if (
        /\b(codellama|deepseek-coder|codestral|qwen2\.5-coder|starcoder|wizardcoder|magicoder|phind-codellama)\b/.test(
          lower
        )
      ) {
        capabilities.nativeThinking = false;
        capabilities.temperature = true;
        capabilities.maxTokens = true;
        capabilities.source = 'heuristic';
        capabilities.notes = ['Coding model detected by name pattern.'];
      } else if (
        /\b(vision|llava|bakllava|moondream|llava-llama3|minicpm-v|qwen.*vl|internvl|cogvlm|idefics)\b/.test(
          lower
        )
      ) {
        capabilities.nativeThinking = false;
        capabilities.temperature = true;
        capabilities.maxTokens = true;
        capabilities.source = 'heuristic';
        capabilities.notes = ['Vision model detected by name pattern.'];
      } else if (/\b(reasoning|reasoner|thinking|think|r1|qwq)\b/.test(lower)) {
        capabilities.nativeThinking = true;
        capabilities.temperature = false;
        capabilities.maxTokens = false;
        capabilities.maxCompletionTokens = true;
        capabilities.source = 'heuristic';
        capabilities.notes = ['Reasoning model detected by name pattern.'];
      } else {
        capabilities.temperature = true;
        capabilities.maxTokens = true;
        capabilities.source = 'unknown';
        capabilities.notes = ['No specific capability signals detected.'];
      }
      results.push({ id, name, capabilities });
    }
    return results;
  } catch (error) {
    console.warn('[model-settings] Ollama discovery failed:', error);
    return null;
  }
}

export async function diagnoseProviderConfig(
  providerId: string,
  current: Pick<
    StoredProviderConfig,
    'providerId' | 'providerType' | 'baseUrl' | 'modelListPath' | 'encryptedApiKey'
  >,
  draft?: { apiKey?: string }
): Promise<ProviderDiagnosticResult> {
  const checkedAt = new Date().toISOString();
  const start = Date.now();
  const baseUrl = current.baseUrl || defaultBaseUrl(current);

  if (!baseUrl) {
    return {
      ok: false,
      providerId,
      providerType: current.providerType,
      attemptedEndpoints: [],
      modelCount: 0,
      latencyMs: Date.now() - start,
      checkedAt,
      error: 'No base URL available.',
    };
  }

  const attemptedEndpoints =
    providerKind(current) === 'ollama'
      ? ['api/tags']
      : providerKind(current) === 'gemini'
        ? ['models']
        : modelListEndpointCandidates(
            current,
            modelListBaseUrl(current, baseUrl),
            modelListPath(current)
          );

  try {
    // A draft URL may point anywhere. Only configured-provider checks may
    // resolve saved or environment credentials.
    const apiKey = draft ? draft.apiKey?.trim() : providerApiKey(current);
    const models =
      providerKind(current) === 'ollama'
        ? await fetchOllamaModels(current, baseUrl)
        : providerKind(current) === 'gemini'
          ? await fetchGeminiModels(baseUrl, apiKey)
          : providerKind(current) === 'anthropic' ||
              providerKind(current) === 'anthropic-compatible'
            ? await fetchAnthropicModels(current, modelListBaseUrl(current, baseUrl), apiKey)
            : await fetchOpenAiCompatibleModels(
                current,
                modelListBaseUrl(current, baseUrl),
                apiKey,
                modelListPath(current)
              );

    return {
      ok: true,
      providerId,
      providerType: current.providerType,
      baseUrl,
      attemptedEndpoints,
      modelCount: models.length,
      models,
      latencyMs: Date.now() - start,
      checkedAt,
    };
  } catch (error) {
    return {
      ok: false,
      providerId,
      providerType: current.providerType,
      baseUrl,
      attemptedEndpoints,
      modelCount: 0,
      latencyMs: Date.now() - start,
      checkedAt,
      error: error instanceof Error ? error.message : 'Provider diagnostic failed.',
    };
  }
}
