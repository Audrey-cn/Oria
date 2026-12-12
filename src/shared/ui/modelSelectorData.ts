import type { ModelPreferences, ProviderModelCapabilities } from '../types/app-settings';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProviderModelItem {
  id: string;
  name: string;
  capabilities?: ProviderModelCapabilities;
}

export interface ProviderCardItem {
  providerId: string;
  providerType?: string;
  displayName?: string;
  baseUrl?: string;
  models?: ProviderModelItem[];
  apiKeyConfigured?: boolean;
  updatedAt?: string;
}

export type ModelStrategyPreset = 'balanced' | 'fast' | 'deep';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const FALLBACK_MODELS: Record<string, string[]> = {
  anthropic: [
    'claude-sonnet-4-20250514',
    'claude-3-5-sonnet-20241022',
    'claude-3-opus-20240229',
    'claude-3-haiku-20240307',
  ],
  openai: ['gpt-4o', 'gpt-4o-mini', 'o1', 'o3-mini'],
  deepseek: ['deepseek-v4-flash', 'deepseek-v4-pro'],
  gemini: ['gemini-2.0-flash', 'gemini-1.5-pro'],
  ollama: ['qwen2.5', 'llama3.2', 'deepseek-r1', 'codellama'],
  'lm-studio': ['local-model'],
  openrouter: ['auto'],
  'openai-compatible': ['gpt-4o', 'gpt-4o-mini'],
  vllm: ['local-model'],
  litellm: ['local-model'],
  'one-api': ['local-model'],
  'ollama-openai': ['qwen2.5'],
};

export const MODEL_LABELS: Record<string, string> = {
  'claude-sonnet-4-20250514': 'Claude Sonnet 4',
  'claude-3-5-sonnet-20241022': 'Claude 3.5 Sonnet',
  'claude-3-opus-20240229': 'Claude 3 Opus',
  'claude-3-haiku-20240307': 'Claude 3 Haiku',
  'gpt-4o': 'GPT-4o',
  'gpt-4o-mini': 'GPT-4o Mini',
  o1: 'o1',
  'o3-mini': 'o3-mini',
  'deepseek-v4-flash': 'DeepSeek V4 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'gemini-2.0-flash': 'Gemini 2.0 Flash',
  'gemini-1.5-pro': 'Gemini 1.5 Pro',
  'qwen2.5': 'Qwen 2.5',
  'llama3.2': 'Llama 3.2',
  'deepseek-r1': 'DeepSeek R1',
  codellama: 'Code Llama',
  'local-model': 'Local model',
  auto: 'Auto',
  'openrouter/auto': 'Auto',
};

export const PROVIDER_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  ollama: 'Ollama',
  'lm-studio': 'LM Studio',
  openrouter: 'OpenRouter',
  'openai-compatible': 'Custom',
};

export const ALL_PROVIDERS = Object.keys(FALLBACK_MODELS);

// ---------------------------------------------------------------------------
// Provider classification
// ---------------------------------------------------------------------------

const BUILT_IN_PROVIDER_CARDS = ['ollama', 'lm-studio'];
const API_KEY_OPTIONAL_PROVIDERS = [
  'ollama',
  'lm-studio',
  'openai-compatible',
  'vllm',
  'litellm',
  'one-api',
  'ollama-openai',
];

export function providerKindOf(
  card: Pick<ProviderCardItem, 'providerId' | 'providerType'>
): string {
  return card.providerType || card.providerId;
}

export function isLocalProviderCard(
  card: Pick<ProviderCardItem, 'providerId' | 'providerType'>
): boolean {
  const kind = providerKindOf(card);
  return (
    BUILT_IN_PROVIDER_CARDS.includes(kind) || BUILT_IN_PROVIDER_CARDS.includes(card.providerId)
  );
}

export function isApiKeyOptionalProviderCard(
  card: Pick<ProviderCardItem, 'providerId' | 'providerType'>
): boolean {
  const kind = providerKindOf(card);
  return (
    API_KEY_OPTIONAL_PROVIDERS.includes(kind) ||
    API_KEY_OPTIONAL_PROVIDERS.includes(card.providerId)
  );
}

function hasSavedProviderConfig(card: ProviderCardItem): boolean {
  return Boolean(card.updatedAt || card.displayName || card.baseUrl || card.models?.length);
}

export function isComposerSelectableProvider(
  card: ProviderCardItem,
  currentProvider?: string
): boolean {
  const kind = providerKindOf(card);
  if (card.providerId === currentProvider) return true;
  if (isLocalProviderCard(card)) return true;
  if (card.apiKeyConfigured) return true;
  if (hasSavedProviderConfig(card)) return true;
  return kind === 'openai-compatible' && Boolean(card.baseUrl);
}

// ---------------------------------------------------------------------------
// Model capabilities inference
// ---------------------------------------------------------------------------

export function inferFallbackCapabilities(
  providerKind: string,
  modelId: string
): ProviderModelCapabilities {
  const id = modelId.toLowerCase();
  const isOpenAiReasoning = providerKind === 'openai' && /^o[1-9](?:[-\w.]*)?$/.test(id);
  const nativeThinking =
    /\b(reasoning|reasoner|thinking|think|r1|qwq)\b/.test(id) ||
    isOpenAiReasoning ||
    (providerKind === 'deepseek' && id === 'deepseek-v4-pro');

  return {
    nativeThinking,
    nativeThinkingParameter: isOpenAiReasoning ? 'reasoning_effort' : undefined,
    temperature: isOpenAiReasoning ? false : undefined,
    maxTokens: isOpenAiReasoning ? false : undefined,
    maxCompletionTokens: isOpenAiReasoning ? true : undefined,
    source: nativeThinking ? 'heuristic' : 'unknown',
    notes: [
      nativeThinking
        ? 'Detected from provider/model naming heuristic.'
        : 'No native thinking signal detected; prompt enhancement remains available.',
    ],
  };
}

// ---------------------------------------------------------------------------
// Model resolution
// ---------------------------------------------------------------------------

export function getProviderModelItems(card: ProviderCardItem): ProviderModelItem[] {
  if (card.models?.length) return card.models;
  const kind = providerKindOf(card);
  const fallback = FALLBACK_MODELS[kind] ?? FALLBACK_MODELS[card.providerId] ?? [];
  return fallback.map((id) => ({
    id,
    name: MODEL_LABELS[id] || id,
    capabilities: inferFallbackCapabilities(kind, id),
  }));
}

export function defaultModelForProvider(providerId: string, providerType?: string): string {
  return (
    FALLBACK_MODELS[providerId]?.[0] ??
    (providerType ? FALLBACK_MODELS[providerType]?.[0] : undefined) ??
    providerId
  );
}

export function resolveProviderSelection({
  card,
  currentProvider,
  currentModel,
  activeModelId,
  providerModels,
}: {
  card: ProviderCardItem;
  currentProvider: string;
  currentModel: string;
  activeModelId?: string;
  providerModels: ProviderModelItem[];
}): { providerId: string; modelId: string } {
  const selectedModel =
    card.providerId === currentProvider
      ? (providerModels.find((item) => item.id === currentModel)?.id ?? activeModelId)
      : providerModels[0]?.id;

  return {
    providerId: card.providerId,
    modelId: selectedModel || currentModel,
  };
}

// ---------------------------------------------------------------------------
// Provider card loading
// ---------------------------------------------------------------------------

function loadFetchedModels(providerId: string): ProviderModelItem[] {
  if (typeof window === 'undefined') return [];

  try {
    const stored = localStorage.getItem(`new-cc-provider-${providerId}`);
    if (!stored) return [];
    const parsed = JSON.parse(stored) as { models?: ProviderModelItem[] };
    return parsed.models ?? [];
  } catch {
    return [];
  }
}

export async function loadProviderModels(providerId: string): Promise<ProviderModelItem[]> {
  const desktopConfig = await window.electronAPI?.modelSettings?.getProviderConfig(providerId);
  if (desktopConfig?.models?.length) {
    return desktopConfig.models;
  }

  return loadFetchedModels(providerId);
}

export async function loadProviderCards(currentProvider: string): Promise<ProviderCardItem[]> {
  const desktopSettings = await window.electronAPI?.modelSettings?.get?.();
  const providers = (
    desktopSettings as { providers?: Record<string, ProviderCardItem> } | undefined
  )?.providers;
  if (providers && Object.keys(providers).length > 0) {
    const cards = Object.entries(providers).map(([providerId, provider]) => ({
      ...provider,
      providerId,
      apiKeyConfigured: provider.apiKeyConfigured,
    }));
    return cards.some((card) => card.providerId === currentProvider)
      ? cards
      : [{ providerId: currentProvider }, ...cards];
  }

  try {
    const storedIds = JSON.parse(localStorage.getItem('new-cc-provider-ids') || '[]') as string[];
    const cards = storedIds
      .map((providerId) => {
        const stored = localStorage.getItem(`new-cc-provider-${providerId}`);
        return stored ? ({ ...JSON.parse(stored), providerId } as ProviderCardItem) : null;
      })
      .filter((card): card is ProviderCardItem => Boolean(card));
    if (cards.length > 0) {
      return cards.some((card) => card.providerId === currentProvider)
        ? cards
        : [{ providerId: currentProvider }, ...cards];
    }
  } catch {
    // Browser preview fallback only.
  }

  const fallbackCards = ALL_PROVIDERS.filter(
    (providerId) => providerId === currentProvider || !BUILT_IN_PROVIDER_CARDS.includes(providerId)
  ).map((providerId) => ({ providerId }));
  return fallbackCards.some((card) => card.providerId === currentProvider)
    ? fallbackCards
    : [{ providerId: currentProvider }, ...fallbackCards];
}

// ---------------------------------------------------------------------------
// Model strategy presets
// ---------------------------------------------------------------------------

export function getModelStrategyPreset(preferences: ModelPreferences): ModelStrategyPreset {
  if (
    preferences.intelligence === 'standard' &&
    preferences.speed === 'standard' &&
    preferences.thinking === 'auto'
  ) {
    return 'balanced';
  }
  if (
    preferences.intelligence === 'standard' &&
    preferences.speed === 'fast' &&
    preferences.thinking === 'auto'
  ) {
    return 'fast';
  }
  if (
    preferences.intelligence === 'high' &&
    preferences.speed === 'standard' &&
    preferences.thinking === 'on'
  ) {
    return 'deep';
  }
  return 'balanced';
}

export function getModelStrategyLabel(
  labels: {
    balancedStrategy: string;
    fastStrategy: string;
    deepStrategy: string;
  },
  preset: ModelStrategyPreset
) {
  switch (preset) {
    case 'fast':
      return labels.fastStrategy;
    case 'deep':
      return labels.deepStrategy;
    default:
      return labels.balancedStrategy;
  }
}
