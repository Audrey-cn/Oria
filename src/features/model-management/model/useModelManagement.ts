import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from 'react';
import { modelKeyEndpoint } from '../../../shared/hooks/useModelKeyDraft';
import { tLang } from '../../../shared/i18n';
import { useConfirmStore } from '../../../shared/ui/GlobalConfirmDialog';
import type { AppSettings } from '../../../types';
import {
  compatibleProviderTemplates,
  defaultBaseUrl,
  defaultModelForProvider,
  isApiKeyOptionalProvider,
  providerLabel,
  providerRuntimeType,
  providerTemplates,
} from './providerConfig';
import type {
  ProviderConnectionState,
  ProviderDiagnosticMessage,
  ProviderFormState,
  ProviderHealthStatus,
  ProviderModelOption,
} from './types';

interface UseModelManagementOptions {
  enabled?: boolean;
  settings: AppSettings;
  labels: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
}

function keyOrigin(form: ProviderFormState) {
  return modelKeyEndpoint(form.baseUrl.trim() || defaultBaseUrl(form.providerType))?.origin;
}

export function resolveModelsForProviderSave(input: {
  editing: boolean;
  manualModelId: string;
  fetchedModels: ProviderModelOption[];
}): ProviderModelOption[] | undefined {
  if (input.fetchedModels.length > 0) return input.fetchedModels;
  if (input.editing) return undefined;
  const manualModelId = input.manualModelId.trim();
  return manualModelId ? [{ id: manualModelId, name: manualModelId }] : undefined;
}

export function parseContextWindowOverride(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 1_024 ? Math.floor(parsed) : null;
}

export function parseProviderTemperature(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 2 ? parsed : null;
}

export function parseProviderMaxTokens(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : null;
}

function computeHealthStatus(card: Partial<ProviderConnectionState>): ProviderHealthStatus {
  // 健康状态只来自真实检测结果（ping / 诊断写入），不再由“曾拉到模型列表”推导。
  if (card.healthStatus) return card.healthStatus;
  const providerType = card.providerType || card.providerId || '';
  if (!card.apiKeyConfigured && !isApiKeyOptionalProvider(providerType)) return 'disconnected';
  return 'unknown';
}

function buildProviderCard(
  providerId: string,
  config?: Partial<ProviderConnectionState>
): ProviderConnectionState {
  const cachedHealth = readProviderHealth(providerId);
  const card: ProviderConnectionState = {
    providerId,
    providerType: config?.providerType,
    displayName: config?.displayName || providerLabel(providerId, config?.providerType),
    baseUrl: config?.baseUrl ?? defaultBaseUrl(config?.providerType || providerId),
    modelListPath: config?.modelListPath,
    chatCompletionPath: config?.chatCompletionPath,
    openRouterReferer: config?.openRouterReferer,
    openRouterTitle: config?.openRouterTitle,
    contextWindowOverride: config?.contextWindowOverride,
    temperature: config?.temperature,
    maxTokens: config?.maxTokens,
    apiKeyConfigured: Boolean(config?.apiKeyConfigured),
    updatedAt: config?.updatedAt,
    models: config?.models ?? [],
    // 健康状态只来自真实检测结果（缓存），不再由“曾拉到模型”推导。
    healthStatus: computeHealthStatus({ ...config, healthStatus: cachedHealth?.status }),
    healthCheckedAt: cachedHealth?.checkedAt,
    healthLatencyMs: cachedHealth?.latencyMs,
    healthError: cachedHealth?.error,
  };
  return card;
}

function readStoredProvider(providerId: string): Partial<ProviderConnectionState> {
  try {
    return JSON.parse(
      localStorage.getItem(`new-cc-provider-${providerId}`) || '{}'
    ) as Partial<ProviderConnectionState>;
  } catch {
    return {};
  }
}

function readStoredProviderIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem('new-cc-provider-ids') || '[]') as string[];
  } catch {
    return [];
  }
}

const HEALTH_CACHE_PREFIX = 'new-cc-provider-health-';

interface ProviderHealthCache {
  status: ProviderHealthStatus;
  checkedAt: number;
  latencyMs?: number;
  error?: string;
}

function readProviderHealth(providerId: string): ProviderHealthCache | null {
  try {
    const raw = localStorage.getItem(HEALTH_CACHE_PREFIX + providerId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProviderHealthCache;
    if (!parsed || !parsed.status || typeof parsed.checkedAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeProviderHealth(providerId: string, cache: ProviderHealthCache): void {
  try {
    localStorage.setItem(HEALTH_CACHE_PREFIX + providerId, JSON.stringify(cache));
  } catch {
    /* storage unavailable — non-fatal */
  }
}

function clearProviderHealth(providerId: string): void {
  try {
    localStorage.removeItem(HEALTH_CACHE_PREFIX + providerId);
  } catch {
    /* ignore */
  }
}

export function useModelManagement({
  enabled = true,
  settings,
  labels: t,
  onUpdate,
}: UseModelManagementOptions) {
  const [providerCards, setProviderCards] = useState<ProviderConnectionState[]>([]);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [isProviderFormOpen, setIsProviderFormOpen] = useState(false);
  const [providerForm, writeProviderForm] = useState<ProviderFormState>({
    providerId: 'deepseek',
    providerType: 'deepseek',
    displayName: 'DeepSeek',
    baseUrl: defaultBaseUrl('deepseek'),
    modelListPath: '',
    chatCompletionPath: '',
    apiKey: '',
    manualModelId: '',
    contextWindowOverride: '',
    temperature: String(settings.temperature),
    maxTokens: String(settings.maxTokens),
  });
  const [isSavingProvider, setIsSavingProvider] = useState(false);
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [diagnosingProviderId, setDiagnosingProviderId] = useState<string | null>(null);
  const [providerDiagnostics, setProviderDiagnostics] = useState<Record<string, string>>({});
  const [isDiagnosingProviderForm, setIsDiagnosingProviderForm] = useState(false);
  const [providerFormDiagnostic, setProviderFormDiagnostic] =
    useState<ProviderDiagnosticMessage | null>(null);
  const [providerFormFetchedModels, setProviderFormFetchedModels] = useState<ProviderModelOption[]>(
    []
  );
  const [pingSummary, setPingSummary] = useState<string | null>(null);
  const providerCardsRef = useRef<ProviderConnectionState[]>([]);
  useEffect(() => {
    providerCardsRef.current = providerCards;
  }, [providerCards]);
  const [modelFetchError, setModelFetchError] = useState('');
  const draftGeneration = useRef(0);
  const setProviderForm = useCallback((action: SetStateAction<ProviderFormState>) => {
    writeProviderForm((current) => {
      const next = typeof action === 'function' ? action(current) : action;
      const origin = keyOrigin(next);
      return origin &&
        origin === keyOrigin(current) &&
        next.providerId === current.providerId &&
        next.providerType === current.providerType
        ? next
        : { ...next, apiKey: '' };
    });
  }, []);
  useLayoutEffect(() => {
    setProviderFormDiagnostic(null);
    setProviderFormFetchedModels([]);
    setIsDiagnosingProviderForm(false);
    setIsSavingProvider(false);
    setModelFetchError('');
    return () => {
      draftGeneration.current += 1;
    };
  }, [
    enabled,
    isProviderFormOpen,
    providerForm.providerId,
    providerForm.providerType,
    providerForm.baseUrl,
    providerForm.modelListPath,
    providerForm.apiKey,
  ]);

  const describeModelFetchError = useCallback(
    (error: unknown, providerId: string) => {
      const provider = providerCards.find((card) => card.providerId === providerId);
      const providerType = provider?.providerType || providerId;
      const providerName = provider?.displayName || providerLabel(providerId, providerType);
      const baseUrl = provider?.baseUrl || defaultBaseUrl(providerType);
      const rawMessage = error instanceof Error ? error.message : String(error || '');
      const normalized = rawMessage.trim();
      const isLocalProvider = providerType === 'ollama' || providerType === 'lm-studio';
      const template = isLocalProvider ? t.localModelConnectError : t.cloudModelConnectError;

      if (!baseUrl) {
        return t.modelFetchNoBaseUrl.replace('{{provider}}', providerName);
      }

      if (!normalized) {
        return t.modelFetchError;
      }

      const connectionPattern =
        /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|network|connect.*(?:failed|refused)|ERR_NETWORK/i;
      const timeoutPattern = /timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i;
      const badResponsePattern = /json|syntaxerror|unexpected token|unexpected end of json/i;
      const noModelsPattern = /no models|returned 0 models|empty/i;
      const emptyPayloadPattern = /empty.*(list|models)|models list.*empty/i;
      const statusMatch = normalized.match(/\b(4\d{2}|5\d{2})\b/);
      const statusTextMatch = normalized.match(/\b(4\d{2}|5\d{2})\s+([A-Za-z][A-Za-z\s]+)/);
      const status = statusMatch?.[0];
      const statusText = (statusTextMatch?.[2] || '').trim();
      const hasAuthKeyword = /401|403|unauthorized|forbidden|invalid\s*api|expired/i.test(
        normalized
      );

      if (connectionPattern.test(normalized)) {
        return template.replace('{{provider}}', providerName).replace('{{baseUrl}}', baseUrl);
      }

      if (timeoutPattern.test(normalized)) {
        return t.modelFetchTimeout;
      }

      if (badResponsePattern.test(normalized)) {
        return `${t.modelFetchBadResponse} ${normalized}`;
      }

      if (noModelsPattern.test(normalized) || emptyPayloadPattern.test(normalized)) {
        return t.modelFetchNoModels;
      }

      if (status) {
        const code = Number.parseInt(status, 10);
        if (code === 401 || code === 403 || hasAuthKeyword) {
          return template.replace('{{provider}}', providerName).replace('{{baseUrl}}', baseUrl);
        }

        return t.modelFetchHttpError
          .replace('{{status}}', status)
          .replace('{{statusText}}', statusText || t.modelFetchError);
      }

      return `${t.modelFetchError}: ${normalized}`;
    },
    [
      providerCards,
      t.cloudModelConnectError,
      t.localModelConnectError,
      t.modelFetchBadResponse,
      t.modelFetchError,
      t.modelFetchHttpError,
      t.modelFetchNoBaseUrl,
      t.modelFetchNoModels,
      t.modelFetchTimeout,
    ]
  );

  const refreshProviderCards = useCallback(
    async (excludeProviderId?: string) => {
      if (!enabled) {
        return [];
      }

      const api = window.electronAPI?.modelSettings;
      if (!api?.get) {
        const cards = readStoredProviderIds()
          .map((providerId) => {
            if (providerId === excludeProviderId) return null;
            const stored = localStorage.getItem(`new-cc-provider-${providerId}`);
            return stored ? buildProviderCard(providerId, readStoredProvider(providerId)) : null;
          })
          .filter((card): card is ProviderConnectionState => Boolean(card));
        const fallback = buildProviderCard(
          settings.modelProvider,
          readStoredProvider(settings.modelProvider)
        );
        const nextCards = cards.some((card) => card.providerId === settings.modelProvider)
          ? cards
          : [fallback, ...cards];
        setProviderCards(nextCards);
        return nextCards;
      }

      const result = (await api.get()) as {
        providers?: Record<string, ProviderConnectionState>;
        modelProvider?: string;
      };
      const cards = Object.entries(result.providers ?? {})
        .filter(([providerId]) => providerId !== excludeProviderId)
        .map(([providerId, provider]) => buildProviderCard(providerId, provider));
      const hasActive = cards.some((provider) => provider.providerId === settings.modelProvider);
      const nextCards = hasActive ? cards : [buildProviderCard(settings.modelProvider), ...cards];
      setProviderCards(nextCards);
      return nextCards;
    },
    [enabled, settings.modelProvider]
  );

  const pingProvider = useCallback(
    async (providerId: string): Promise<{ ok: boolean; error?: string; latencyMs?: number }> => {
      const api = window.electronAPI?.modelSettings;
      const apply = (
        status: ProviderHealthStatus,
        checkedAt: number,
        latencyMs?: number,
        error?: string
      ) => {
        setProviderCards((prev) =>
          prev.map((card) =>
            card.providerId === providerId
              ? {
                  ...card,
                  healthStatus: status,
                  healthCheckedAt: checkedAt,
                  healthLatencyMs: latencyMs,
                  healthError: error,
                }
              : card
          )
        );
        writeProviderHealth(providerId, { status, checkedAt, latencyMs, error });
      };

      if (!api?.pingProvider) {
        const msg = t.detectUnavailable;
        apply('unknown', Date.now(), undefined, msg);
        return { ok: false, error: msg };
      }

      apply('unknown', Date.now());
      try {
        const result = await api.pingProvider(providerId);
        if (result.ok) {
          apply('connected', Date.now(), result.latencyMs, undefined);
        } else {
          apply('error', Date.now(), result.latencyMs, result.error);
        }
        return result;
      } catch (error) {
        const msg = error instanceof Error ? error.message : t.testFail;
        apply('error', Date.now(), undefined, msg);
        return { ok: false, error: msg };
      }
    },
    [t.detectUnavailable, t.testFail]
  );
  const pingProviderRef = useRef(pingProvider);
  useEffect(() => {
    pingProviderRef.current = pingProvider;
  }, [pingProvider]);

  useEffect(() => {
    if (enabled) {
      let cancelled = false;
      void (async () => {
        const cards = await refreshProviderCards();
        // 进入面板后自动检测一次，让健康灯反映真实状态而非历史缓存。
        // 仅在桌面环境（能真正 ping）下执行，避免网页预览把缓存状态覆盖成“不可用”。
        if (!cancelled && window.electronAPI?.modelSettings?.pingProvider) {
          cards.forEach((card) => void pingProviderRef.current(card.providerId));
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    setProviderCards([]);
    setModelFetchError('');
    setIsSavingProvider(false);
    setIsFetchingModels(false);
    setDiagnosingProviderId(null);
    setIsDiagnosingProviderForm(false);
    setProviderFormDiagnostic(null);
    setProviderFormFetchedModels([]);
  }, [enabled, refreshProviderCards]);

  const openProviderForm = useCallback(
    (provider?: ProviderConnectionState) => {
      const providerType = provider?.providerType || provider?.providerId || 'deepseek';
      const runtimeType = providerRuntimeType(providerType);
      const generatedId = provider
        ? provider.providerId
        : runtimeType === 'openai-compatible' || runtimeType === 'anthropic-compatible'
          ? `${providerType}-${Date.now()}`
          : providerCards.some((card) => card.providerId === providerType)
            ? `${providerType}-${Date.now()}`
            : providerType;
      setEditingProviderId(provider?.providerId ?? null);
      setProviderForm({
        providerId: generatedId,
        providerType,
        displayName: provider?.displayName || providerLabel(generatedId, providerType),
        baseUrl: provider?.baseUrl || defaultBaseUrl(providerType),
        modelListPath: provider?.modelListPath || '',
        chatCompletionPath: provider?.chatCompletionPath || '',
        apiKey: '',
        manualModelId: provider?.models?.[0]?.id || '',
        contextWindowOverride: provider?.contextWindowOverride
          ? String(provider.contextWindowOverride)
          : '',
        temperature: String(provider?.temperature ?? settings.temperature),
        maxTokens: String(provider?.maxTokens ?? settings.maxTokens),
      });
      setModelFetchError('');
      setProviderFormDiagnostic(null);
      setProviderFormFetchedModels([]);
      setIsProviderFormOpen(true);
    },
    [providerCards, settings.maxTokens, settings.temperature, setProviderForm]
  );

  const handleProviderTemplateChange = useCallback(
    (providerType: string) => {
      const template =
        providerTemplates.find((item) => item.value === providerType) ??
        compatibleProviderTemplates.find((item) => item.value === providerType);
      const runtimeType = providerRuntimeType(providerType);
      const providerId =
        editingProviderId ||
        (runtimeType === 'openai-compatible' || runtimeType === 'anthropic-compatible'
          ? `${providerType}-${Date.now()}`
          : providerCards.some((card) => card.providerId === providerType)
            ? `${providerType}-${Date.now()}`
            : providerType);
      setProviderForm((current) => ({
        ...current,
        providerId,
        providerType,
        apiKey: '',
        displayName:
          current.displayName &&
          current.displayName !== providerLabel(current.providerId, current.providerType)
            ? current.displayName
            : (template?.label ?? providerType),
        baseUrl: template?.defaultBaseUrl || defaultBaseUrl(providerType),
        modelListPath: '',
        chatCompletionPath: '',
        manualModelId: '',
        contextWindowOverride: '',
        temperature: String(settings.temperature),
        maxTokens: String(settings.maxTokens),
      }));
      setProviderFormDiagnostic(null);
      setProviderFormFetchedModels([]);
    },
    [editingProviderId, providerCards, settings.maxTokens, settings.temperature, setProviderForm]
  );

  const refreshModels = useCallback(async (providerId: string) => {
    const api = window.electronAPI?.modelSettings;
    if (!api?.refreshProviderModels) return [];
    const result = await api.refreshProviderModels(providerId);
    const models = result ?? [];
    setProviderCards((prev) =>
      prev.map((card) => (card.providerId === providerId ? { ...card, models } : card))
    );
    return models;
  }, []);

  const saveProviderCard = useCallback(
    async (fetchAfterSave = false) => {
      const providerId = providerForm.providerId.trim();
      const displayName =
        providerForm.displayName.trim() || providerLabel(providerId, providerForm.providerType);
      const baseUrl = providerForm.baseUrl.trim() || defaultBaseUrl(providerForm.providerType);
      if (!providerId || !baseUrl) return;

      const existingProvider = providerCards.find((provider) => provider.providerId === providerId);
      const generation = ++draftGeneration.current;
      const ownsDraft = () => generation === draftGeneration.current;
      setIsDiagnosingProviderForm(false);
      if (
        existingProvider?.apiKeyConfigured &&
        !providerForm.apiKey.trim() &&
        (modelKeyEndpoint(existingProvider.baseUrl ?? '')?.origin !== keyOrigin(providerForm) ||
          (existingProvider.providerType || providerId) !== providerForm.providerType)
      ) {
        setModelFetchError(tLang(settings.language, 'oriaCoreModelCenter.keyOriginChanged'));
        return;
      }
      if (existingProvider?.apiKeyConfigured && providerForm.apiKey.trim()) {
        if (
          !(await useConfirmStore
            .getState()
            .showConfirm({ message: t.confirmReplaceKey, danger: false }))
        ) {
          return;
        }
      }
      if (!ownsDraft()) return;

      setIsSavingProvider(true);
      setModelFetchError('');
      setProviderFormDiagnostic(null);
      try {
        const api = window.electronAPI?.modelSettings;
        let savedModels = resolveModelsForProviderSave({
          editing: editingProviderId !== null,
          manualModelId: providerForm.manualModelId,
          fetchedModels: providerFormFetchedModels,
        });
        const shouldHandshake =
          Boolean(api?.diagnoseProviderDraft) &&
          providerFormFetchedModels.length === 0 &&
          (editingProviderId === null || Boolean(providerForm.apiKey.trim()));
        if (shouldHandshake && api?.diagnoseProviderDraft) {
          const diagnostic = await api.diagnoseProviderDraft({
            providerId,
            providerType: providerRuntimeType(providerForm.providerType),
            baseUrl,
            modelListPath: providerForm.modelListPath.trim(),
            apiKey: providerForm.apiKey.trim() || undefined,
          });
          if (!ownsDraft()) return;
          if (diagnostic.ok && diagnostic.models?.length) {
            savedModels = diagnostic.models;
          } else if (!savedModels?.length) {
            throw new Error(diagnostic.error || t.testFail);
          }
        }
        const update = {
          providerId,
          providerType: providerRuntimeType(providerForm.providerType),
          displayName,
          baseUrl,
          modelListPath: providerForm.modelListPath.trim(),
          chatCompletionPath: providerForm.chatCompletionPath.trim(),
          apiKey: providerForm.apiKey.trim() || undefined,
          contextWindowOverride: parseContextWindowOverride(providerForm.contextWindowOverride),
          temperature: parseProviderTemperature(providerForm.temperature),
          maxTokens: parseProviderMaxTokens(providerForm.maxTokens),
          models: savedModels,
        };
        const saved = api?.setProviderConfig
          ? await api.setProviderConfig(update)
          : {
              ...update,
              apiKey: undefined,
              apiKeyConfigured: false,
              updatedAt: new Date().toISOString(),
              models: [],
            };

        if (!api?.setProviderConfig) {
          localStorage.setItem(`new-cc-provider-${providerId}`, JSON.stringify(saved));
          const storedIds = readStoredProviderIds();
          localStorage.setItem(
            'new-cc-provider-ids',
            JSON.stringify(Array.from(new Set([providerId, ...storedIds])))
          );
        }

        if (!ownsDraft()) return;
        const cards = await refreshProviderCards();
        if (!ownsDraft()) return;
        const nextModel =
          saved.models?.[0]?.id || defaultModelForProvider(providerForm.providerType);
        onUpdate({ modelProvider: providerId, modelName: nextModel });
        if (fetchAfterSave && api?.refreshProviderModels) {
          setIsFetchingModels(true);
          const models = await refreshModels(providerId);
          await refreshProviderCards();
          if (ownsDraft() && models[0]) {
            onUpdate({ modelProvider: providerId, modelName: models[0].id });
          }
        } else if (!cards.length) {
          await refreshProviderCards();
        }
        if (ownsDraft()) setIsProviderFormOpen(false);
      } catch (error) {
        if (ownsDraft()) setModelFetchError(describeModelFetchError(error, providerId));
      } finally {
        if (ownsDraft()) setIsSavingProvider(false);
        if (fetchAfterSave) setIsFetchingModels(false);
      }
    },
    [
      describeModelFetchError,
      editingProviderId,
      onUpdate,
      providerCards,
      providerForm,
      providerFormFetchedModels,
      refreshModels,
      refreshProviderCards,
      t.confirmReplaceKey,
      t.testFail,
      settings.language,
    ]
  );

  const fetchProviderFormModels = useCallback(async () => {
    const providerId = providerForm.providerId.trim();
    const providerType = providerRuntimeType(providerForm.providerType);
    const displayName =
      providerForm.displayName.trim() || providerLabel(providerId, providerForm.providerType);
    const baseUrl = providerForm.baseUrl.trim() || defaultBaseUrl(providerForm.providerType);

    if (!providerId) {
      setProviderFormDiagnostic({
        status: 'error',
        message:
          t.providerRequired ||
          (settings.language === 'zh'
            ? '请先填写服务商 ID，再进行诊断。'
            : 'Provider ID is required before diagnostics.'),
      });
      return;
    }

    if (!baseUrl) {
      setProviderFormDiagnostic({
        status: 'error',
        message: t.modelFetchNoBaseUrl.replace('{{provider}}', displayName),
      });
      return;
    }

    const api = window.electronAPI?.modelSettings;
    if (!api?.diagnoseProviderDraft) {
      setProviderFormDiagnostic({ status: 'error', message: t.browserPreviewModels });
      return;
    }

    const generation = ++draftGeneration.current;
    setIsDiagnosingProviderForm(true);
    setModelFetchError('');
    setProviderFormFetchedModels([]);
    setProviderFormDiagnostic({ status: 'running', message: t.fetchingModels });
    try {
      const result = await api.diagnoseProviderDraft({
        providerId,
        providerType,
        baseUrl,
        modelListPath: providerForm.modelListPath.trim(),
        apiKey: providerForm.apiKey.trim() || undefined,
      });
      if (generation !== draftGeneration.current) return;
      setProviderFormDiagnostic({
        status: result.ok ? 'success' : 'error',
        message: result.ok
          ? t.fetchedModels.replace('{{count}}', String(result.modelCount ?? 0))
          : result.error || t.testFail,
      });
      setProviderFormFetchedModels(result.ok ? (result.models ?? []) : []);
    } catch (error) {
      if (generation !== draftGeneration.current) return;
      setProviderFormDiagnostic({
        status: 'error',
        message: describeModelFetchError(error, providerId),
      });
      setProviderFormFetchedModels([]);
    } finally {
      if (generation === draftGeneration.current) setIsDiagnosingProviderForm(false);
    }
  }, [
    describeModelFetchError,
    providerForm,
    t.browserPreviewModels,
    t.fetchedModels,
    t.fetchingModels,
    t.modelFetchNoBaseUrl,
    t.providerRequired,
    t.testFail,
    settings.language,
  ]);

  const fetchModelsForProviderCard = useCallback(
    async (providerId: string) => {
      setIsFetchingModels(true);
      setModelFetchError('');
      try {
        const api = window.electronAPI?.modelSettings;
        if (!api?.refreshProviderModels) {
          setModelFetchError(t.browserPreviewModels);
          return;
        }
        const models = await refreshModels(providerId);
        await refreshProviderCards();
        if (models[0]) {
          onUpdate({ modelProvider: providerId, modelName: models[0].id });
        }
      } catch (error) {
        setModelFetchError(describeModelFetchError(error, providerId));
      } finally {
        setIsFetchingModels(false);
      }
    },
    [describeModelFetchError, onUpdate, refreshModels, refreshProviderCards, t.browserPreviewModels]
  );

  const deleteProviderCard = useCallback(
    async (providerId: string) => {
      if (!(await useConfirmStore.getState().showConfirm({ message: t.confirmDeleteProvider }))) {
        return;
      }
      clearProviderHealth(providerId);
      const api = window.electronAPI?.modelSettings;
      try {
        let nextProvider: string | undefined;
        let nextModel: string | undefined;

        if (api?.deleteProviderConfig) {
          const nextSettings = (await api.deleteProviderConfig(providerId)) as Partial<AppSettings>;
          nextProvider = nextSettings.modelProvider || settings.modelProvider;
          nextModel = nextSettings.modelName || settings.modelName;
        } else {
          localStorage.removeItem(`new-cc-provider-${providerId}`);
          const storedIds = readStoredProviderIds();
          localStorage.setItem(
            'new-cc-provider-ids',
            JSON.stringify(storedIds.filter((id) => id !== providerId))
          );
          if (settings.modelProvider === providerId) {
            nextProvider = 'anthropic';
            nextModel = defaultModelForProvider('anthropic');
          }
        }

        // Refresh provider cards BEFORE updating the parent state.
        // Pass the deleted providerId so refreshProviderCards knows to exclude it,
        // avoiding the stale closure re-adding the just-deleted provider.
        await refreshProviderCards(providerId);

        // Now update the parent — a fresh render will use the correct active provider.
        if (nextProvider) {
          onUpdate({
            modelProvider: nextProvider,
            modelName: nextModel || settings.modelName,
          });
        }
      } catch (error) {
        setModelFetchError(describeModelFetchError(error, providerId));
      }
    },
    [
      describeModelFetchError,
      onUpdate,
      refreshProviderCards,
      settings.modelName,
      settings.modelProvider,
      t.confirmDeleteProvider,
    ]
  );

  const pingAllProviders = useCallback(async () => {
    const api = window.electronAPI?.modelSettings;
    if (!api?.pingProvider) {
      setPingSummary(t.detectUnavailable);
      return;
    }

    const configured = providerCardsRef.current.filter((card) => {
      const providerType = card.providerType || card.providerId;
      return card.apiKeyConfigured || isApiKeyOptionalProvider(providerType);
    });
    if (configured.length === 0) {
      setPingSummary(t.detectNoProviders);
      return;
    }

    setPingSummary(null);
    const results = await Promise.all(configured.map((card) => pingProvider(card.providerId)));
    const okCount = results.filter((r) => r.ok).length;
    const failCount = results.length - okCount;
    setPingSummary(
      failCount === 0
        ? t.detectAllOk.replace('{{count}}', String(results.length))
        : t.detectPartial
            .replace('{{count}}', String(results.length))
            .replace('{{ok}}', String(okCount))
            .replace('{{fail}}', String(failCount))
    );
  }, [pingProvider, t]);

  const diagnoseProviderCard = useCallback(
    async (providerId: string) => {
      const api = window.electronAPI?.modelSettings;
      if (!api?.diagnoseProvider) {
        setProviderDiagnostics((current) => ({
          ...current,
          [providerId]: t.browserPreviewModels,
        }));
        return;
      }

      setDiagnosingProviderId(providerId);
      setProviderDiagnostics((current) => ({
        ...current,
        [providerId]: t.fetchingModels,
      }));
      setModelFetchError('');

      try {
        const diagnostic = await api.diagnoseProvider(providerId);
        const diagStatus: ProviderHealthStatus = diagnostic.ok ? 'connected' : 'error';
        const diagCheckedAt = Date.now();
        setProviderCards((prev) =>
          prev.map((card) =>
            card.providerId === providerId
              ? {
                  ...card,
                  healthStatus: diagStatus,
                  healthCheckedAt: diagCheckedAt,
                  healthError: diagnostic.ok ? undefined : diagnostic.error,
                }
              : card
          )
        );
        writeProviderHealth(providerId, {
          status: diagStatus,
          checkedAt: diagCheckedAt,
          error: diagnostic.ok ? undefined : diagnostic.error,
        });

        if (!diagnostic.ok) {
          setProviderDiagnostics((current) => ({
            ...current,
            [providerId]: diagnostic.error || t.testFail,
          }));
          return;
        }

        setProviderDiagnostics((current) => ({
          ...current,
          [providerId]: t.fetchedModels.replace('{{count}}', String(diagnostic.modelCount)),
        }));
      } catch (error) {
        const errMsg = describeModelFetchError(error, providerId);
        const errCheckedAt = Date.now();
        setProviderCards((prev) =>
          prev.map((card) =>
            card.providerId === providerId
              ? {
                  ...card,
                  healthStatus: 'error',
                  healthCheckedAt: errCheckedAt,
                  healthError: errMsg,
                }
              : card
          )
        );
        writeProviderHealth(providerId, {
          status: 'error',
          checkedAt: errCheckedAt,
          error: errMsg,
        });
        setProviderDiagnostics((current) => ({
          ...current,
          [providerId]: errMsg,
        }));
      } finally {
        setDiagnosingProviderId(null);
      }
    },
    [describeModelFetchError, t.browserPreviewModels, t.fetchedModels, t.fetchingModels, t.testFail]
  );

  const refreshOllamaModels = useCallback(async () => {
    setIsFetchingModels(true);
    setModelFetchError('');
    try {
      const models = await refreshModels('ollama');
      await refreshProviderCards();
      if (models[0]) {
        onUpdate({ modelProvider: 'ollama', modelName: models[0].id });
      }
      return models;
    } catch (error) {
      setModelFetchError(describeModelFetchError(error, 'ollama'));
      return [];
    } finally {
      setIsFetchingModels(false);
    }
  }, [describeModelFetchError, onUpdate, refreshModels, refreshProviderCards]);

  return {
    providerCards,
    providerForm,
    setProviderForm,
    editingProviderId,
    isProviderFormOpen,
    setIsProviderFormOpen,
    isSavingProvider,
    isFetchingModels,
    diagnosingProviderId,
    providerDiagnostics,
    isDiagnosingProviderForm,
    providerFormDiagnostic,
    providerFormFetchedModels,
    modelFetchError,
    handleProviderTemplateChange,
    openProviderForm,
    saveProviderCard,
    diagnoseProviderForm: fetchProviderFormModels,
    fetchProviderFormModels,
    clearProviderFormFetchedModels: () => setProviderFormFetchedModels([]),
    fetchModelsForProviderCard,
    deleteProviderCard,
    pingProvider,
    pingAllProviders,
    pingSummary,
    diagnoseProviderCard,
    refreshModels,
    refreshOllamaModels,
  };
}
