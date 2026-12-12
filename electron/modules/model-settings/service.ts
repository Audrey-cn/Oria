import { sessionStore } from '../session-store/service';
import type {
  ModelProviderConfig,
  ModelContextProfile,
  ModelSettings,
  ProviderConfigUpdate,
  ProviderDiagnosticResult,
  ProviderModel,
  RuntimeModelConfig,
} from './types';
import { resolveReasoningEffort } from '../agent-bridge/model-preferences';
import { computeContextBudget } from '../context-engine/modelWindow';
import { getProviderAuth } from '../provider-catalog';
import {
  annotateModelCapabilities,
  annotateModelContext,
  dedupeModels,
  normalizeModelIntelligence,
  normalizeModelSpeed,
  normalizeModelThinkingMode,
  providerKind,
  resolveModelContextWindow,
} from './model-validation';
import {
  decryptStoredSecret,
  defaultBaseUrl,
  diagnoseProviderConfig,
  discoverOllamaModels,
  encryptSecret,
  fetchAnthropicChatProbe,
  fetchAnthropicModels,
  fetchGeminiModels,
  fetchOllamaModels,
  fetchOpenAiCompatibleChatProbe,
  fetchOpenAiCompatibleModels,
  isCustomCompatibleProvider,
  modelListBaseUrl,
  modelListPath,
  providerApiKey,
  providerApiKeyCandidates,
  providerEnvApiKey,
  readSettings,
  runtimeProviderId,
  toPublicProviderConfig,
  toPublicSettings,
  writeSettings,
} from './provider-logic';
import type { StoredModelSettings, StoredProviderConfig } from './provider-logic';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';

export { decryptStoredSecret, hasReadableStoredSecret } from './provider-logic';

export const modelSettingsService = {
  get: async (): Promise<ModelSettings> => {
    const settings = toPublicSettings(readSettings());
    return { ...settings, theme: sessionStore.getDesktopTheme() ?? settings.theme };
  },

  set: async (updates: Partial<ModelSettings>): Promise<ModelSettings> => {
    const current = readSettings();
    const desktopTheme = sessionStore.getDesktopTheme();
    const next: StoredModelSettings = {
      ...current,
      theme: updates.theme ?? desktopTheme ?? current.theme,
      modelProvider: updates.modelProvider ?? current.modelProvider,
      modelName: updates.modelName ?? current.modelName,
      temperature: updates.temperature ?? current.temperature,
      maxTokens: updates.maxTokens ?? current.maxTokens,
      modelIntelligence: normalizeModelIntelligence(
        updates.modelIntelligence ?? current.modelIntelligence
      ),
      modelSpeed: normalizeModelSpeed(updates.modelSpeed ?? current.modelSpeed),
      modelThinkingMode: normalizeModelThinkingMode(
        updates.modelThinkingMode ?? current.modelThinkingMode
      ),
      providers: current.providers,
    };
    writeSettings(next);
    if (desktopTheme && updates.theme && updates.theme !== desktopTheme) {
      const { setDesktopPreferences } = await import('../session-store/desktop-preferences');
      setDesktopPreferences({ theme: updates.theme });
    }
    emitCapabilityStateInvalidation('model-settings');
    return toPublicSettings(next);
  },

  getProviderConfig: async (providerId: string): Promise<ModelProviderConfig> => {
    const settings = readSettings();
    const provider = settings.providers[providerId] ?? { providerId };
    return toPublicProviderConfig(provider);
  },

  getModelContext: async (providerId: string, modelId: string): Promise<ModelContextProfile> => {
    const settings = readSettings();
    const provider = settings.providers[providerId];
    const providerRef = provider ?? providerId;
    const storedModel = provider?.models?.find((model) => model.id === modelId);
    const annotatedModel = annotateModelContext(
      providerRef,
      storedModel ?? { id: modelId, name: modelId }
    );
    const context = resolveModelContextWindow(provider ?? { providerId }, annotatedModel);

    return {
      providerId,
      modelId,
      contextWindowTokens: context.contextWindowTokens,
      budgetTokens: computeContextBudget(context.contextWindowTokens),
      contextWindowSource: context.contextWindowSource,
      ...(annotatedModel.maxOutputTokens
        ? { maxOutputTokens: annotatedModel.maxOutputTokens }
        : {}),
    };
  },

  setProviderConfig: async (update: ProviderConfigUpdate): Promise<ModelProviderConfig> => {
    const settings = readSettings();
    const current = settings.providers[update.providerId] ?? { providerId: update.providerId };
    const next: StoredProviderConfig = {
      ...current,
      providerType: update.providerType ?? current.providerType,
      displayName: update.displayName ?? current.displayName,
      baseUrl: update.baseUrl,
      updatedAt: new Date().toISOString(),
    };
    if (typeof update.modelListPath === 'string') {
      const nextModelListPath = update.modelListPath.trim();
      if (nextModelListPath) {
        next.modelListPath = nextModelListPath;
      } else {
        delete next.modelListPath;
      }
    }
    if (typeof update.chatCompletionPath === 'string') {
      const nextChatCompletionPath = update.chatCompletionPath.trim();
      if (nextChatCompletionPath) {
        next.chatCompletionPath = nextChatCompletionPath;
      } else {
        delete next.chatCompletionPath;
      }
    }
    if (typeof update.openRouterReferer === 'string') {
      const nextReferer = update.openRouterReferer.trim();
      if (nextReferer) {
        next.openRouterReferer = nextReferer;
      } else {
        delete next.openRouterReferer;
      }
    }
    if (typeof update.openRouterTitle === 'string') {
      const nextTitle = update.openRouterTitle.trim();
      if (nextTitle) {
        next.openRouterTitle = nextTitle;
      } else {
        delete next.openRouterTitle;
      }
    }
    if (update.contextWindowOverride === null) {
      delete next.contextWindowOverride;
    } else if (typeof update.contextWindowOverride === 'number') {
      if (Number.isFinite(update.contextWindowOverride) && update.contextWindowOverride >= 1_024) {
        next.contextWindowOverride = Math.floor(update.contextWindowOverride);
      } else {
        delete next.contextWindowOverride;
      }
    }
    if (update.temperature === null) {
      delete next.temperature;
    } else if (typeof update.temperature === 'number') {
      if (
        Number.isFinite(update.temperature) &&
        update.temperature >= 0 &&
        update.temperature <= 2
      ) {
        next.temperature = update.temperature;
      }
    }
    if (update.maxTokens === null) {
      delete next.maxTokens;
    } else if (typeof update.maxTokens === 'number') {
      if (Number.isFinite(update.maxTokens) && update.maxTokens >= 1) {
        next.maxTokens = Math.floor(update.maxTokens);
      }
    }

    if (update.clearApiKey) {
      delete next.encryptedApiKey;
    } else if (typeof update.apiKey === 'string' && update.apiKey.trim()) {
      next.encryptedApiKey = encryptSecret(update.apiKey.trim());
    }

    if (Array.isArray(update.models)) {
      next.models = dedupeModels(
        update.models.map((model) =>
          annotateModelContext(next, annotateModelCapabilities(next, model))
        )
      );
    }

    settings.providers[update.providerId] = next;
    settings.modelProvider = update.providerId;
    if (next.models?.[0]) {
      settings.modelName = next.models[0].id;
    }
    writeSettings(settings);
    emitCapabilityStateInvalidation('model-settings');
    return toPublicProviderConfig(next);
  },

  deleteProviderConfig: async (providerId: string): Promise<ModelSettings> => {
    const settings = readSettings();
    delete settings.providers[providerId];
    if (settings.modelProvider === providerId) {
      const nextProviderId = Object.keys(settings.providers)[0] || 'anthropic';
      settings.modelProvider = nextProviderId;
      settings.modelName =
        settings.providers[nextProviderId]?.models?.[0]?.id || 'claude-sonnet-4-20250514';
    }
    writeSettings(settings);
    emitCapabilityStateInvalidation('model-settings');
    return toPublicSettings(settings);
  },

  listProviderModels: async (providerId: string): Promise<ModelProviderConfig> => {
    const settings = readSettings();
    const current = settings.providers[providerId] ?? { providerId };
    const baseUrl = current.baseUrl || defaultBaseUrl(current);

    if (!baseUrl) {
      throw new Error(
        `No default Base URL is available for provider "${providerId}". Please configure the base URL in provider settings.`
      );
    }

    const apiKey = providerApiKey(current);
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

    const next: StoredProviderConfig = {
      ...current,
      providerId,
      baseUrl,
      models,
      updatedAt: new Date().toISOString(),
    };

    settings.providers[providerId] = next;
    settings.modelProvider = providerId;
    if (models.length > 0 && (!settings.modelName || settings.modelProvider === providerId)) {
      settings.modelName = models[0].id;
    }
    writeSettings(settings);
    emitCapabilityStateInvalidation('model-settings');
    return toPublicProviderConfig(next);
  },

  getRuntimeConfig: async (providerId: string, modelId: string): Promise<RuntimeModelConfig> => {
    const settings = readSettings();
    const provider = settings.providers[providerId];
    const providerRef = provider ?? providerId;
    const storedModel = provider?.models?.find((model) => model.id === modelId);
    const fallbackModel = annotateModelCapabilities(providerRef, { id: modelId, name: modelId });
    const capabilities = storedModel?.capabilities ?? fallbackModel.capabilities ?? {};
    const context = resolveModelContextWindow(
      provider ?? { providerId },
      storedModel ?? fallbackModel
    );
    const kind = providerKind(providerRef);
    const configuredTemperature = provider?.temperature ?? settings.temperature;
    const configuredMaxTokens = provider?.maxTokens ?? settings.maxTokens;
    const shouldUseCustomCompatibleOptions = isCustomCompatibleProvider(providerRef);
    const runtimeTemperature =
      shouldUseCustomCompatibleOptions && capabilities.temperature !== true
        ? undefined
        : configuredTemperature;
    const runtimeMaxTokens =
      shouldUseCustomCompatibleOptions &&
      capabilities.maxTokens !== true &&
      capabilities.maxCompletionTokens !== true
        ? undefined
        : configuredMaxTokens;

    const auth = getProviderAuth(kind);
    let resolvedApiKey: string | undefined = provider
      ? providerApiKey(provider)
      : providerEnvApiKey(providerRef);

    let headers: Record<string, string> | undefined;
    if (kind === 'openrouter') {
      headers = {
        'HTTP-Referer': provider?.openRouterReferer || 'https://github.com/Audrey-cn/Oria',
        'X-Title': provider?.openRouterTitle || 'Oria',
      };
    } else if (kind === 'anthropic' || kind === 'anthropic-compatible') {
      headers = { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'messages-2023-12-15' };
    }

    // Vendors with a custom auth header (e.g. Xiaomi MiMo's `api-key`) must not
    // also receive a `Bearer` token, so strip the apiKey once it's in the header.
    if (resolvedApiKey && auth.scheme === 'raw') {
      headers = { ...(headers ?? {}), [auth.header]: resolvedApiKey };
      resolvedApiKey = undefined;
    }

    const modelOptions: Record<string, unknown> = {};
    if (capabilities.maxCompletionTokens) {
      modelOptions.max_completion_tokens = configuredMaxTokens;
    }
    if (capabilities.nativeThinkingParameter === 'reasoning_effort') {
      modelOptions.reasoning_effort = resolveReasoningEffort({
        intelligence: settings.modelIntelligence,
        speed: settings.modelSpeed,
        thinking: settings.modelThinkingMode,
      });
    } else if (capabilities.nativeThinkingParameter === 'reasoning') {
      modelOptions.reasoning = {
        effort: resolveReasoningEffort({
          intelligence: settings.modelIntelligence,
          speed: settings.modelSpeed,
          thinking: settings.modelThinkingMode,
        }),
      };
    }

    let effectiveMaxTokens = runtimeMaxTokens;
    if (
      (kind === 'anthropic' || kind === 'anthropic-compatible') &&
      capabilities.nativeThinking &&
      (settings.modelThinkingMode === 'on' || settings.modelIntelligence === 'high')
    ) {
      const budgetTokens = configuredMaxTokens >= 16384 ? configuredMaxTokens : 16384;
      modelOptions.thinking = { type: 'enabled', budget_tokens: budgetTokens };
      // Anthropic API strictly requires max_tokens > thinking.budget_tokens.
      effectiveMaxTokens = Math.max(runtimeMaxTokens ?? 0, budgetTokens + 4096);
    }

    return {
      providerId: runtimeProviderId(providerRef),
      modelId,
      apiKey: resolvedApiKey,
      baseUrl: provider?.baseUrl || defaultBaseUrl(providerRef),
      chatCompletionPath: provider?.chatCompletionPath,
      temperature: runtimeTemperature,
      maxTokens: effectiveMaxTokens,
      contextWindowTokens: context.contextWindowTokens,
      contextWindowSource: context.contextWindowSource,
      modelCapabilities: capabilities,
      headers,
      modelOptions: Object.keys(modelOptions).length > 0 ? modelOptions : undefined,
    };
  },

  pingProvider: async (
    providerId: string
  ): Promise<{ ok: boolean; error?: string; latencyMs?: number }> => {
    const settings = readSettings();
    const current = settings.providers[providerId];
    if (!current) {
      return { ok: false, error: 'Provider not configured.' };
    }

    const baseUrl = current.baseUrl || defaultBaseUrl(current);
    if (!baseUrl) {
      return { ok: false, error: 'No base URL available.' };
    }

    const apiKey = decryptStoredSecret(current.encryptedApiKey);
    const start = Date.now();

    try {
      let discoveredModels: ProviderModel[] = [];
      if (providerKind(current) === 'ollama') {
        discoveredModels = await fetchOllamaModels(current, baseUrl);
      } else if (providerKind(current) === 'gemini') {
        discoveredModels = await fetchGeminiModels(baseUrl, apiKey);
      } else if (
        providerKind(current) === 'anthropic' ||
        providerKind(current) === 'anthropic-compatible'
      ) {
        discoveredModels = await fetchAnthropicModels(
          current,
          modelListBaseUrl(current, baseUrl),
          apiKey
        );
      } else {
        discoveredModels = await fetchOpenAiCompatibleModels(
          current,
          modelListBaseUrl(current, baseUrl),
          apiKey,
          modelListPath(current)
        );
      }
      // 空模型列表不算“已连接”：本地服务未就绪或地址不正确时也会回 200。
      if (discoveredModels.length === 0) {
        throw new Error('Service returned an empty model list — it may not be ready yet.');
      }
      return { ok: true, latencyMs: Date.now() - start };
    } catch (error) {
      if (providerKind(current) !== 'ollama' && providerKind(current) !== 'gemini') {
        try {
          const isAnthropic =
            providerKind(current) === 'anthropic' ||
            providerKind(current) === 'anthropic-compatible';
          const chatBaseUrl = isAnthropic
            ? baseUrl
            : providerKind(current) === 'deepseek'
              ? modelListBaseUrl(current, baseUrl)
              : baseUrl;
          const apiKeyCandidates = providerApiKeyCandidates(current);
          const probeFn = isAnthropic ? fetchAnthropicChatProbe : fetchOpenAiCompatibleChatProbe;
          if (apiKeyCandidates.length === 0) {
            await probeFn(current, settings, chatBaseUrl, undefined);
          } else {
            let lastProbeError: unknown;
            for (const candidate of apiKeyCandidates) {
              try {
                await probeFn(current, settings, chatBaseUrl, candidate);
                return { ok: true, latencyMs: Date.now() - start };
              } catch (probeError) {
                lastProbeError = probeError;
              }
            }
            throw lastProbeError instanceof Error
              ? lastProbeError
              : new Error('Chat completion probe failed.');
          }
          return { ok: true, latencyMs: Date.now() - start };
        } catch (error) {
          console.warn('[model-settings] Provider ping failed:', error);
          // Keep the model-list error because it usually contains the setup hint
          // users need, while chat-probe failures may be provider-specific noise.
        }
      }
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Connection failed.',
        latencyMs: Date.now() - start,
      };
    }
  },

  diagnoseProvider: async (providerId: string): Promise<ProviderDiagnosticResult> => {
    const settings = readSettings();
    const current = settings.providers[providerId];

    if (!current) {
      return {
        ok: false,
        providerId,
        attemptedEndpoints: [],
        modelCount: 0,
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        error: 'Provider not configured.',
      };
    }

    return diagnoseProviderConfig(providerId, current);
  },

  diagnoseProviderDraft: async (
    update: ProviderConfigUpdate
  ): Promise<ProviderDiagnosticResult> => {
    const providerId = update.providerId.trim();
    const providerType = update.providerType || providerId;
    const draft: StoredProviderConfig = {
      providerId,
      providerType,
      baseUrl: update.baseUrl?.trim() || defaultBaseUrl(providerType),
      modelListPath: update.modelListPath?.trim() || undefined,
      contextWindowOverride:
        typeof update.contextWindowOverride === 'number' ? update.contextWindowOverride : undefined,
      temperature: typeof update.temperature === 'number' ? update.temperature : undefined,
      maxTokens: typeof update.maxTokens === 'number' ? update.maxTokens : undefined,
    };
    return diagnoseProviderConfig(providerId, draft, { apiKey: update.apiKey });
  },

  refreshProviderModels: async (providerId: string): Promise<ProviderModel[]> => {
    const settings = readSettings();
    const current = settings.providers[providerId] ?? { providerId };

    let models: ProviderModel[];
    if (providerKind(current) === 'ollama') {
      const baseUrl = current.baseUrl || defaultBaseUrl(current) || 'http://localhost:11434';
      const discovered = await discoverOllamaModels(baseUrl);
      if ((!discovered || discovered.length === 0) && current.models?.length) {
        return current.models;
      }
      models = discovered ?? [];
    } else if (providerKind(current) === 'gemini') {
      const baseUrl = current.baseUrl || defaultBaseUrl(current);
      if (!baseUrl) {
        throw new Error(
          `No default Base URL is available for provider "${providerId}". Please configure the base URL in provider settings.`
        );
      }
      models = await fetchGeminiModels(baseUrl, decryptStoredSecret(current.encryptedApiKey));
    } else if (
      providerKind(current) === 'anthropic' ||
      providerKind(current) === 'anthropic-compatible'
    ) {
      const baseUrl = current.baseUrl || defaultBaseUrl(current);
      if (!baseUrl) {
        throw new Error(
          `No default Base URL is available for provider "${providerId}". Please configure the base URL in provider settings.`
        );
      }
      models = await fetchAnthropicModels(
        current,
        modelListBaseUrl(current, baseUrl),
        decryptStoredSecret(current.encryptedApiKey)
      );
    } else {
      const baseUrl = current.baseUrl || defaultBaseUrl(current);
      if (!baseUrl) {
        throw new Error(
          `No default Base URL is available for provider "${providerId}". Please configure the base URL in provider settings.`
        );
      }
      const apiKey = decryptStoredSecret(current.encryptedApiKey);
      try {
        models = await fetchOpenAiCompatibleModels(
          current,
          modelListBaseUrl(current, baseUrl),
          apiKey,
          modelListPath(current)
        );
      } catch (error) {
        if (isCustomCompatibleProvider(current) && current.models?.length) {
          return current.models;
        }
        throw error;
      }
    }

    const next: StoredProviderConfig = {
      ...current,
      providerId,
      baseUrl: current.baseUrl || defaultBaseUrl(current),
      models,
      updatedAt: new Date().toISOString(),
    };

    settings.providers[providerId] = next;
    if (models.length > 0 && (!settings.modelName || settings.modelProvider === providerId)) {
      settings.modelName = models[0].id;
    }
    writeSettings(settings);
    emitCapabilityStateInvalidation('model-settings');
    return models;
  },
};
