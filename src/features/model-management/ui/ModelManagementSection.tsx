import type { Dispatch, SetStateAction } from 'react';
import { useId } from 'react';
import { modelKeyEndpoint } from '../../../shared/hooks/useModelKeyDraft';
import { tLang } from '../../../shared/i18n';
import {
  Button,
  Select,
  SettingsActionGroup,
  SettingsCard,
  SettingsSection,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';
import {
  defaultBaseUrl,
  compatibleProviderTemplates,
  defaultModelForProvider,
  isApiKeyOptionalProvider,
  providerLabel,
  providerRuntimeType,
  providerTemplates,
  type ProviderConnectionState,
  type ProviderDiagnosticMessage,
  type ProviderFormState,
  type ProviderHealthStatus,
  type ProviderModelOption,
} from '../model';

const healthDot: Record<ProviderHealthStatus, { color: string; label: string; labelZh: string }> = {
  connected: { color: 'bg-success', label: 'Connected', labelZh: '已连接' },
  disconnected: { color: 'bg-text-400', label: 'Not connected', labelZh: '未连接' },
  error: { color: 'bg-danger', label: 'Error', labelZh: '连接错误' },
  unknown: { color: 'bg-warning', label: 'Unknown', labelZh: '未知' },
};

function modelManagementCopy(language: string) {
  const zh = language === 'zh';
  return {
    justNow: zh ? '刚刚' : 'just now',
    minutesAgo: (n: number) => (zh ? `${n} 分钟前` : `${n}m ago`),
    providerHint: zh
      ? '添加云端或本地服务商。常见本地兼容服务会带入默认地址，高级接口路径保持在后台兼容。'
      : 'Add cloud or local providers. Common local-compatible services use default URLs while advanced endpoint paths stay behind the scenes.',
    apiKeyOptional: (label: string) => (zh ? `${label}（可选）` : `${label} (optional)`),
    apiKeyOptionalPlaceholder: zh
      ? '可留空，部分本地服务不需要'
      : 'Optional for local compatible services',
    fetchModels: zh ? '拉取模型' : 'Fetch models',
    fetchingModels: zh ? '拉取中...' : 'Fetching...',
    testAll: zh ? '检测全部' : 'Test all',
    discoverOllama: zh ? '发现 Ollama' : 'Discover Ollama',
    addProvider: zh ? '添加服务商' : 'Add provider',
    compatibleFormat: zh ? '兼容格式' : 'Compatible format',
    manualModelId: zh ? '手动模型 ID' : 'Manual model ID',
    manualModelIdPlaceholder: zh ? '例如 qwen-coder-local' : 'For example qwen-coder-local',
    providerAdvanced: zh ? '高级设置' : 'Advanced settings',
    contextWindowOverride: zh ? '最大上下文 Token' : 'Maximum context tokens',
    contextWindowPlaceholder: zh ? '留空则自动识别' : 'Leave blank to detect automatically',
    contextWindowHint: zh
      ? '仅在 API 或内置目录无法准确识别时手动设置；该值会覆盖此服务商所有模型的自动结果。'
      : 'Set only when API/catalog detection is inaccurate; this overrides automatic results for this provider.',
    contextLabel: zh ? '上下文' : 'Context',
    contextSource: (source?: string) => {
      if (source === 'manual-override') return zh ? '手动覆盖' : 'manual override';
      if (source === 'provider-metadata') return zh ? 'API 识别' : 'API detected';
      if (source === 'built-in-catalog') return zh ? '内置目录' : 'built-in catalog';
      return zh ? '未识别' : 'unknown';
    },
    fetchedModels: (n: number) => (zh ? `已拉取到 ${n} 个模型` : `Fetched ${n} models`),
    moreModelsHidden: (n: number) => (zh ? `还有 ${n} 个模型未展示` : `${n} more models hidden`),
    close: zh ? '关闭' : 'Close',
    addAndSave: zh ? '添加并保存' : 'Add and save',
    modelLabel: zh ? '模型：' : 'Model: ',
    modelCount: (n: number) => (zh ? `${n} 个模型` : `${n} models`),
    use: zh ? '设为当前' : 'Use',
    labelFor: (item: { label: string; labelZh?: string }) =>
      zh ? (item.labelZh ?? item.label) : item.label,
    statusFor: (status: string) =>
      zh
        ? healthDot[status as keyof typeof healthDot]?.labelZh
        : healthDot[status as keyof typeof healthDot]?.label,
  };
}

function formatTokenLimit(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`;
  if (tokens >= 1_000) return `${Number((tokens / 1_000).toFixed(1))}K`;
  return String(tokens);
}

function formatHealthAge(checkedAt: number, language: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - checkedAt) / 60_000));
  const c = modelManagementCopy(language);
  if (minutes < 1) return c.justNow;
  return c.minutesAgo(minutes);
}

interface ModelManagementSectionProps {
  settings: AppSettings;
  t: Record<string, string>;
  providerCards: ProviderConnectionState[];
  providerForm: ProviderFormState;
  setProviderForm: Dispatch<SetStateAction<ProviderFormState>>;
  editingProviderId: string | null;
  isProviderFormOpen: boolean;
  setIsProviderFormOpen: Dispatch<SetStateAction<boolean>>;
  isSavingProvider: boolean;
  isFetchingModels: boolean;
  isDiagnosingProviderForm: boolean;
  providerFormDiagnostic: ProviderDiagnosticMessage | null;
  providerFormFetchedModels: ProviderModelOption[];
  modelFetchError: string;
  onUpdate: (updates: Partial<AppSettings>) => void;
  handleProviderTemplateChange: (providerType: string) => void;
  openProviderForm: (provider?: ProviderConnectionState) => void;
  saveProviderCard: (fetchAfterSave?: boolean) => Promise<void>;
  fetchProviderFormModels: () => Promise<void>;
  clearProviderFormFetchedModels: () => void;
  deleteProviderCard: (providerId: string) => Promise<void>;
  pingAllProviders: () => void;
  pingSummary?: string | null;
  refreshOllamaModels: () => Promise<unknown[]>;
}

export function ModelManagementSection({
  settings,
  t,
  providerCards,
  providerForm,
  setProviderForm,
  editingProviderId,
  isProviderFormOpen,
  setIsProviderFormOpen,
  isSavingProvider,
  isFetchingModels,
  isDiagnosingProviderForm,
  providerFormDiagnostic,
  providerFormFetchedModels,
  modelFetchError,
  onUpdate,
  handleProviderTemplateChange,
  openProviderForm,
  saveProviderCard,
  fetchProviderFormModels,
  clearProviderFormFetchedModels,
  deleteProviderCard,
  pingAllProviders,
  pingSummary,
  refreshOllamaModels,
}: ModelManagementSectionProps) {
  const copy = modelManagementCopy(settings.language);
  const recipientId = useId();
  const recipient = modelKeyEndpoint(
    providerForm.baseUrl.trim() || defaultBaseUrl(providerForm.providerType)
  );
  const selectedProviderTemplate = providerTemplates.find(
    (item) => item.value === providerRuntimeType(providerForm.providerType)
  );
  const selectedCompatibleProviderTemplate = compatibleProviderTemplates.find(
    (item) => item.value === providerForm.providerType
  );
  const selectedProviderHint =
    settings.language === 'zh'
      ? (selectedCompatibleProviderTemplate?.hintZh ?? selectedProviderTemplate?.hintZh)
      : (selectedCompatibleProviderTemplate?.hint ?? selectedProviderTemplate?.hint);
  const providerSelectValue =
    providerRuntimeType(providerForm.providerType) === 'openai-compatible' ||
    providerRuntimeType(providerForm.providerType) === 'anthropic-compatible'
      ? 'openai-compatible'
      : providerForm.providerType;
  const showCompatibleTemplateSelect =
    providerRuntimeType(providerForm.providerType) === 'openai-compatible' ||
    providerRuntimeType(providerForm.providerType) === 'anthropic-compatible';
  const isSelectedProviderKeyOptional = isApiKeyOptionalProvider(providerForm.providerType);
  const apiKeyLabel = isSelectedProviderKeyOptional
    ? copy.apiKeyOptional(t.apiKeyLabel)
    : t.apiKeyLabel;
  const apiKeyPlaceholder = editingProviderId
    ? '************'
    : isSelectedProviderKeyOptional
      ? copy.apiKeyOptionalPlaceholder
      : t.apiKeyPlaceholder;
  const fetchDraftLabel = copy.fetchModels;
  const fetchingDraftLabel = copy.fetchingModels;
  const providerFormDiagnosticClass =
    providerFormDiagnostic?.status === 'error'
      ? 'border-danger/25 bg-danger/10 text-danger'
      : providerFormDiagnostic?.status === 'success'
        ? 'border-success/25 bg-success/10 text-success'
        : 'border-border-subtle bg-control text-text-400';

  return (
    <section
      data-settings-editor="models"
      className="grid min-w-0 gap-x-5 gap-y-[var(--settings-section-gap)] xl:grid-cols-[minmax(220px,0.7fr)_minmax(360px,1.3fr)]"
    >
      <div data-settings-editor-pane="providers" className="order-1 min-w-0">
        <SettingsCard className="px-4 py-3">
          <SettingsSection title={t.provider} subtitle={copy.providerHint}>
            <SettingsActionGroup className="flex-wrap">
              <Button variant="secondary" size="sm" onClick={pingAllProviders}>
                {copy.testAll}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void refreshOllamaModels()}
                disabled={isFetchingModels}
              >
                {isFetchingModels ? t.fetchingModels : copy.discoverOllama}
              </Button>
              <Button size="sm" onClick={() => openProviderForm()}>
                {copy.addProvider}
              </Button>
            </SettingsActionGroup>
          </SettingsSection>
        </SettingsCard>
      </div>

      {pingSummary && (
        <div className="order-3 rounded-lg border border-border-subtle bg-panel px-3 py-2 text-xs text-text-300 xl:col-span-2">
          {pingSummary}
        </div>
      )}

      {isProviderFormOpen && (
        <div
          data-settings-editor-pane="details"
          className="order-2 min-w-0 xl:col-start-2 xl:row-start-1"
        >
          <SettingsCard variant="secondary" className="p-4 shadow-control">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="space-y-1.5 text-xs text-text-400">
                <span>{t.provider}</span>
                <Select
                  options={providerTemplates.map((item) => ({
                    value: item.value,
                    label: copy.labelFor(item),
                  }))}
                  value={providerSelectValue}
                  onChange={handleProviderTemplateChange}
                />
                {selectedProviderHint && (
                  <p className="text-[11px] leading-5 text-text-500">{selectedProviderHint}</p>
                )}
              </label>
              {showCompatibleTemplateSelect && (
                <label className="space-y-1.5 text-xs text-text-400">
                  <span>{copy.compatibleFormat}</span>
                  <Select
                    options={compatibleProviderTemplates.map((item) => ({
                      value: item.value,
                      label: copy.labelFor(item),
                    }))}
                    value={providerForm.providerType}
                    onChange={handleProviderTemplateChange}
                  />
                </label>
              )}
              <label className="space-y-1.5 text-xs text-text-400">
                <span>{t.displayName}</span>
                <input
                  value={providerForm.displayName}
                  onChange={(event) =>
                    setProviderForm((current) => ({
                      ...current,
                      displayName: event.target.value,
                    }))
                  }
                  className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
              </label>
              <label className="space-y-1.5 text-xs text-text-400 md:col-span-2">
                <span>{t.baseUrl}</span>
                <input
                  value={providerForm.baseUrl}
                  onChange={(event) =>
                    setProviderForm((current) => ({
                      ...current,
                      baseUrl: event.target.value,
                    }))
                  }
                  className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
              </label>
              <label className="space-y-1.5 text-xs text-text-400 md:col-span-2">
                <span>{apiKeyLabel}</span>
                <input
                  key={`${editingProviderId ?? 'new'}:${providerForm.providerId}:${providerForm.providerType}`}
                  aria-label={apiKeyLabel}
                  aria-describedby={recipientId}
                  autoComplete="off"
                  value={providerForm.apiKey}
                  disabled={!recipient}
                  onChange={(event) =>
                    setProviderForm((current) => ({ ...current, apiKey: event.target.value }))
                  }
                  type="password"
                  placeholder={apiKeyPlaceholder}
                  className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
                <span id={recipientId} className="block break-all text-[11px] text-text-500">
                  {recipient
                    ? tLang(settings.language, 'oriaCoreModelCenter.keyRecipient', {
                        origin: recipient.origin,
                      })
                    : tLang(settings.language, 'oriaCoreModelCenter.validation.baseUrlRequired')}
                </span>
                {editingProviderId && (
                  <p className="text-[11px] leading-5 text-text-500">{t.replaceKeyHint}</p>
                )}
              </label>
              {(providerRuntimeType(providerForm.providerType) === 'openai-compatible' ||
                providerRuntimeType(providerForm.providerType) === 'anthropic-compatible' ||
                providerForm.providerType === 'lm-studio') && (
                <>
                  <label className="space-y-1.5 text-xs text-text-400">
                    <span>{copy.manualModelId}</span>
                    <input
                      value={providerForm.manualModelId}
                      onChange={(event) =>
                        setProviderForm((current) => ({
                          ...current,
                          manualModelId: event.target.value,
                        }))
                      }
                      placeholder={copy.manualModelIdPlaceholder}
                      className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                    />
                  </label>
                </>
              )}
            </div>
            <details className="mt-3 rounded-lg border border-border-subtle bg-panel px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-text-300">
                {copy.providerAdvanced}
              </summary>
              <label className="mt-3 block space-y-1.5 text-xs text-text-400">
                <span id="provider-context-window-label">{copy.contextWindowOverride}</span>
                <input
                  value={providerForm.contextWindowOverride}
                  onChange={(event) =>
                    setProviderForm((current) => ({
                      ...current,
                      contextWindowOverride: event.target.value,
                    }))
                  }
                  type="number"
                  min={1024}
                  step={1024}
                  aria-labelledby="provider-context-window-label"
                  aria-describedby="provider-context-window-description"
                  placeholder={copy.contextWindowPlaceholder}
                  className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
                <p
                  id="provider-context-window-description"
                  className="text-[11px] leading-5 text-text-500"
                >
                  {copy.contextWindowHint}
                </p>
              </label>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className="space-y-1.5 text-xs text-text-400">
                  <span id="provider-temperature-label">{t.temperature}</span>
                  <input
                    value={providerForm.temperature}
                    onChange={(event) =>
                      setProviderForm((current) => ({
                        ...current,
                        temperature: event.target.value,
                      }))
                    }
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    aria-labelledby="provider-temperature-label"
                    aria-describedby="provider-temperature-description"
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                  <p
                    id="provider-temperature-description"
                    className="text-[11px] leading-5 text-text-500"
                  >
                    {t.temperatureDesc}
                  </p>
                </label>
                <label className="space-y-1.5 text-xs text-text-400">
                  <span id="provider-max-tokens-label">{t.maxTokens}</span>
                  <input
                    value={providerForm.maxTokens}
                    onChange={(event) =>
                      setProviderForm((current) => ({
                        ...current,
                        maxTokens: event.target.value,
                      }))
                    }
                    type="number"
                    min={1}
                    step={1}
                    aria-labelledby="provider-max-tokens-label"
                    aria-describedby="provider-max-tokens-description"
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                  <p
                    id="provider-max-tokens-description"
                    className="text-[11px] leading-5 text-text-500"
                  >
                    {t.maxTokensDesc}
                  </p>
                </label>
              </div>
            </details>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => void fetchProviderFormModels()}
                disabled={isDiagnosingProviderForm || isSavingProvider || isFetchingModels}
                className="h-8 rounded-md border border-border bg-control px-3 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
              >
                {isDiagnosingProviderForm ? fetchingDraftLabel : fetchDraftLabel}
              </button>
              <button
                type="button"
                onClick={() => setIsProviderFormOpen(false)}
                className="h-8 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
              >
                {t.pluginCancel}
              </button>
              <button
                type="button"
                onClick={() => void saveProviderCard(false)}
                disabled={isSavingProvider}
                className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                {isSavingProvider ? t.fetchingModels : t.saveConnection}
              </button>
            </div>
            {providerFormDiagnostic && (
              <div
                className={`mt-3 rounded-md border px-3 py-2 text-xs leading-5 ${providerFormDiagnosticClass}`}
              >
                {providerFormDiagnostic.message}
              </div>
            )}
            {providerFormFetchedModels.length > 0 && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 px-4">
                <div className="w-full max-w-md rounded-lg border border-border bg-panel-elevated p-4 shadow-floating">
                  <div className="text-sm font-medium text-text-100">
                    {copy.fetchedModels(providerFormFetchedModels.length)}
                  </div>
                  <div className="mt-3 max-h-52 overflow-auto rounded-md border border-border-subtle bg-panel">
                    {providerFormFetchedModels.slice(0, 24).map((model) => (
                      <div
                        key={model.id}
                        className="border-b border-border-subtle px-3 py-2 text-xs text-text-300 last:border-b-0"
                      >
                        <div className="truncate font-medium text-text-100">{model.name}</div>
                        <div className="truncate text-text-500">{model.id}</div>
                        {model.contextWindowTokens ? (
                          <div className="mt-0.5 text-text-500">
                            {copy.contextLabel}: {formatTokenLimit(model.contextWindowTokens)} ·{' '}
                            {copy.contextSource(model.contextWindowSource)}
                          </div>
                        ) : null}
                      </div>
                    ))}
                    {providerFormFetchedModels.length > 24 && (
                      <div className="px-3 py-2 text-xs text-text-500">
                        {copy.moreModelsHidden(providerFormFetchedModels.length - 24)}
                      </div>
                    )}
                  </div>
                  <div className="mt-3 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={clearProviderFormFetchedModels}
                      className="h-8 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
                    >
                      {copy.close}
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveProviderCard(false)}
                      disabled={isSavingProvider}
                      className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                    >
                      {copy.addAndSave}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </SettingsCard>
        </div>
      )}

      {modelFetchError && (
        <div className="order-3 rounded-md border border-danger/20 bg-danger/10 px-3 py-2 text-xs leading-5 text-danger xl:col-span-2">
          {modelFetchError}
        </div>
      )}

      <div className="order-3 grid min-w-0 gap-3 xl:col-span-2">
        {providerCards.map((provider) => {
          const isActive = provider.providerId === settings.modelProvider;
          const models = provider.models ?? [];
          const defaultModel = isActive
            ? settings.modelName
            : models[0]?.id ||
              defaultModelForProvider(provider.providerType || provider.providerId);
          const statusText = copy.statusFor(provider.healthStatus || 'unknown') ?? '';
          const displayedModel = models.find((model) => model.id === defaultModel) ?? models[0];
          const displayedContextWindow =
            provider.contextWindowOverride ?? displayedModel?.contextWindowTokens;
          const displayedContextSource = provider.contextWindowOverride
            ? 'manual-override'
            : displayedModel?.contextWindowSource;
          return (
            <div
              key={provider.providerId}
              className={`rounded-xl border p-3.5 transition-colors ${
                isActive ? 'border-accent/45 bg-accent/5' : 'border-border-subtle bg-panel'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-text-100">
                      {provider.displayName ||
                        providerLabel(provider.providerId, provider.providerType)}
                    </span>
                    {isActive && (
                      <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-medium text-accent-fg">
                        {t.active}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate text-xs text-text-400">
                    {provider.baseUrl ||
                      defaultBaseUrl(provider.providerType || provider.providerId)}
                  </div>
                  {isActive && (
                    <div className="mt-1 truncate text-xs text-text-500">
                      {copy.modelLabel}
                      {defaultModel}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => openProviderForm(provider)}
                    className="h-7 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                  >
                    {t.automationEdit}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteProviderCard(provider.providerId)}
                    className="h-7 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                  >
                    {t.pluginRemove}
                  </button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-text-500">
                <span className="flex items-center gap-1.5">
                  <span
                    className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${healthDot[provider.healthStatus || 'unknown'].color}`}
                  />
                  {statusText}
                </span>
                {provider.healthCheckedAt ? (
                  <span>
                    {formatHealthAge(provider.healthCheckedAt, settings.language)} ·{' '}
                    {provider.healthLatencyMs != null ? `${provider.healthLatencyMs}ms` : '—'}
                  </span>
                ) : (
                  <span>{t.healthNever}</span>
                )}
                {provider.healthStatus === 'error' && provider.healthError && (
                  <span className="text-danger">{provider.healthError}</span>
                )}
                {models.length > 0 && <span>{copy.modelCount(models.length)}</span>}
                {displayedContextWindow ? (
                  <span>
                    {copy.contextLabel}: {formatTokenLimit(displayedContextWindow)} ·{' '}
                    {copy.contextSource(displayedContextSource)}
                  </span>
                ) : null}
                {!isActive && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdate({ modelProvider: provider.providerId, modelName: defaultModel })
                    }
                    className="text-text-300 underline-offset-2 hover:text-text-100 hover:underline"
                  >
                    {copy.use}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
