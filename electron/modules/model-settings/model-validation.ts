import type {
  ModelContextSource,
  ModelIntelligence,
  ModelSpeed,
  ModelThinkingMode,
  ProviderModel,
  ProviderModelCapabilities,
} from './types';
import type { StoredModelSettings, StoredProviderConfig } from './provider-logic';
import { getProvider, inferProviderKind, PROVIDER_CATALOG } from '../provider-catalog';

const FALLBACK_CONTEXT_WINDOW_TOKENS = 32_000;

function positiveTokenLimit(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isFinite(parsed) || parsed < 1_024) return undefined;
  return Math.floor(parsed);
}

function catalogContextWindow(providerId: string, modelId: string): number | undefined {
  const normalizedId = modelId.toLowerCase();
  const direct = getProvider(inferProviderKind(providerId))
    ?.models.filter((model) => {
      const catalogId = model.id.toLowerCase();
      return normalizedId === catalogId || normalizedId.startsWith(`${catalogId}-`);
    })
    .sort((left, right) => right.id.length - left.id.length)[0]?.contextWindow;
  if (direct) return direct;

  const matches = PROVIDER_CATALOG.flatMap((provider) =>
    provider.models
      .filter((model) => model.id.toLowerCase() === normalizedId && model.contextWindow)
      .map((model) => model.contextWindow as number)
  );
  const unique = Array.from(new Set(matches));
  return unique.length === 1 ? unique[0] : undefined;
}

export function annotateModelContext(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  model: ProviderModel,
  rawRecord?: Record<string, unknown>
): ProviderModel {
  const metadataContext = positiveTokenLimit(
    rawRecord?.context_window ??
      rawRecord?.contextWindow ??
      rawRecord?.context_length ??
      rawRecord?.contextLength ??
      rawRecord?.max_input_tokens ??
      rawRecord?.maxInputTokens ??
      rawRecord?.inputTokenLimit ??
      rawRecord?.max_model_len
  );
  const metadataOutput = positiveTokenLimit(
    rawRecord?.outputTokenLimit ??
      rawRecord?.max_output_tokens ??
      rawRecord?.maxOutputTokens ??
      (rawRecord?.max_input_tokens !== undefined ? rawRecord.max_tokens : undefined)
  );
  if (metadataContext) {
    return {
      ...model,
      contextWindowTokens: metadataContext,
      maxOutputTokens: metadataOutput ?? model.maxOutputTokens,
      contextWindowSource: 'provider-metadata',
    };
  }

  const catalogContext = catalogContextWindow(providerKind(provider), model.id);
  if (
    model.contextWindowSource === 'built-in-catalog' &&
    catalogContext &&
    model.contextWindowTokens !== catalogContext
  ) {
    return {
      ...model,
      contextWindowTokens: catalogContext,
      contextWindowSource: 'built-in-catalog',
    };
  }

  if (model.contextWindowTokens) return model;
  return catalogContext
    ? {
        ...model,
        contextWindowTokens: catalogContext,
        contextWindowSource: 'built-in-catalog',
      }
    : model;
}

export function resolveModelContextWindow(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType' | 'contextWindowOverride'>,
  model?: ProviderModel
): { contextWindowTokens: number; contextWindowSource: ModelContextSource } {
  const manualOverride = positiveTokenLimit(provider.contextWindowOverride);
  if (manualOverride) {
    return { contextWindowTokens: manualOverride, contextWindowSource: 'manual-override' };
  }

  const annotated = model ? annotateModelContext(provider, model) : undefined;
  if (annotated?.contextWindowTokens) {
    return {
      contextWindowTokens: annotated.contextWindowTokens,
      contextWindowSource: annotated.contextWindowSource ?? 'built-in-catalog',
    };
  }

  return {
    contextWindowTokens: FALLBACK_CONTEXT_WINDOW_TOKENS,
    contextWindowSource: 'fallback',
  };
}

export function normalizeModelIntelligence(value: unknown): ModelIntelligence {
  return value === 'high' ? 'high' : 'standard';
}

export function normalizeModelSpeed(value: unknown): ModelSpeed {
  return value === 'fast' ? 'fast' : 'standard';
}

export function normalizeModelThinkingMode(value: unknown): ModelThinkingMode {
  return value === 'on' ? 'on' : 'auto';
}

export function normalizeSettings(settings: StoredModelSettings): StoredModelSettings {
  return {
    ...settings,
    modelIntelligence: normalizeModelIntelligence(settings.modelIntelligence),
    modelSpeed: normalizeModelSpeed(settings.modelSpeed),
    modelThinkingMode: normalizeModelThinkingMode(settings.modelThinkingMode),
    providers: Object.fromEntries(
      Object.entries(settings.providers).map(([providerId, provider]) => [
        providerId,
        {
          ...provider,
          contextWindowOverride: positiveTokenLimit(provider.contextWindowOverride),
          models: provider.models?.map((model) =>
            annotateModelContext(
              provider,
              model.capabilities ? model : annotateModelCapabilities(provider, model)
            )
          ),
        },
      ])
    ),
  };
}

export function dedupeModels(models: ProviderModel[]): ProviderModel[] {
  const seen = new Set<string>();
  const next: ProviderModel[] = [];
  for (const model of models) {
    const id = model.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    next.push({
      ...model,
      id,
      name: model.name.trim() || id,
    });
  }
  return next;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.toLowerCase());
}

function collectMetadataTokens(record: Record<string, unknown>): string[] {
  const fields = [
    record.capabilities,
    record.supported_parameters,
    record.supportedParameters,
    record.features,
    record.tags,
    record.architecture,
  ];
  const tokens = new Set<string>();

  for (const field of fields) {
    if (typeof field === 'string') {
      tokens.add(field.toLowerCase());
      continue;
    }

    if (Array.isArray(field)) {
      for (const item of field) {
        if (typeof item === 'string') tokens.add(item.toLowerCase());
      }
      continue;
    }

    if (field && typeof field === 'object') {
      for (const [key, value] of Object.entries(field as Record<string, unknown>)) {
        if (value === true) tokens.add(key.toLowerCase());
        if (typeof value === 'string') tokens.add(value.toLowerCase());
      }
    }
  }

  return Array.from(tokens);
}

function hasAnyToken(tokens: string[], patterns: RegExp[]): boolean {
  return tokens.some((token) => patterns.some((pattern) => pattern.test(token)));
}

export function providerKind(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string
): string {
  if (typeof provider === 'string') return provider;
  return provider.providerType || provider.providerId;
}

export function annotateModelCapabilities(
  provider: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string,
  model: ProviderModel,
  rawRecord?: Record<string, unknown>
): ProviderModel {
  const kind = providerKind(provider);
  const normalizedModel = {
    ...model,
    id: String(model.id ?? '').trim(),
    name: String(model.name ?? model.id ?? '').trim(),
  };
  const id = normalizedModel.id.toLowerCase();
  const name = normalizedModel.name.toLowerCase();
  const supportedParameters = stringArray(
    rawRecord?.supported_parameters ?? rawRecord?.supportedParameters
  );
  const metadataTokens = rawRecord ? collectMetadataTokens(rawRecord) : [];
  const metadataNativeThinking = hasAnyToken(metadataTokens, [
    /reasoning/,
    /reasoner/,
    /thinking/,
    /chain[_\s-]?of[_\s-]?thought/,
  ]);
  const idNativeThinking =
    /\b(reasoning|reasoner|thinking|think|r1|qwq)\b/.test(`${id} ${name}`) ||
    /^o[1-9](?:[-\w.]*)?$/.test(id) ||
    (kind === 'deepseek' && id === 'deepseek-v4-pro');
  const supportsReasoningEffort =
    supportedParameters.includes('reasoning_effort') ||
    (kind === 'openai' && /^o[1-9](?:[-\w.]*)?$/.test(id));
  const supportsReasoningObject = supportedParameters.includes('reasoning');
  const hasParameterMetadata = supportedParameters.length > 0;
  const capabilities: ProviderModelCapabilities = {
    nativeThinking:
      metadataNativeThinking ||
      idNativeThinking ||
      supportsReasoningEffort ||
      supportsReasoningObject,
    source:
      metadataNativeThinking || supportedParameters.length > 0
        ? 'provider-metadata'
        : idNativeThinking
          ? 'heuristic'
          : 'unknown',
  };

  if (supportsReasoningEffort) {
    capabilities.nativeThinkingParameter = 'reasoning_effort';
  } else if (supportsReasoningObject) {
    capabilities.nativeThinkingParameter = 'reasoning';
  }

  if (hasParameterMetadata) {
    capabilities.temperature = supportedParameters.includes('temperature');
    capabilities.maxTokens = supportedParameters.includes('max_tokens');
    capabilities.maxCompletionTokens = supportedParameters.includes('max_completion_tokens');
  }

  if (supportsReasoningEffort) {
    capabilities.temperature = false;
    capabilities.maxTokens = false;
    capabilities.maxCompletionTokens = true;
  } else if (kind === 'openai' && !hasParameterMetadata) {
    // Modern OpenAI chat models accept `max_completion_tokens`; `max_tokens` is
    // deprecated. Prefer the current parameter for native OpenAI profiles.
    capabilities.temperature = true;
    capabilities.maxCompletionTokens = true;
  }

  capabilities.notes = [
    capabilities.source === 'provider-metadata'
      ? 'Detected from provider model metadata.'
      : capabilities.source === 'heuristic'
        ? 'Detected from provider/model naming heuristic.'
        : 'No native thinking signal detected; prompt enhancement remains available.',
  ];

  return {
    ...normalizedModel,
    capabilities,
  };
}

export function normalizeModelId(
  value: unknown,
  provider?: Pick<StoredProviderConfig, 'providerId' | 'providerType'> | string
): ProviderModel | null {
  if (typeof value === 'string' && value.trim()) {
    const model = { id: value.trim(), name: value.trim() };
    return provider
      ? annotateModelContext(provider, annotateModelCapabilities(provider, model))
      : model;
  }

  if (!value || typeof value !== 'object') return null;

  const record = value as Record<string, unknown>;
  const id =
    typeof record.id === 'string'
      ? record.id
      : typeof record.name === 'string'
        ? record.name
        : typeof record.model === 'string'
          ? record.model
          : '';

  if (!id.trim()) return null;
  const model = {
    id: id.trim(),
    name:
      typeof record.display_name === 'string' && record.display_name.trim()
        ? record.display_name.trim()
        : typeof record.name === 'string' && record.name.trim()
          ? record.name.trim()
          : id.trim(),
  };
  if (!provider) return model;
  return annotateModelContext(provider, annotateModelCapabilities(provider, model, record), record);
}
