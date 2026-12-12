import { KeyRound, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';

import { Button, Select, SettingsCard, SettingsSection } from '../../../shared/ui';
import { tLang } from '@/shared/i18n';
import { modelKeyEndpoint, useModelKeyDraft } from '@/shared/hooks/useModelKeyDraft';
import {
  classifyDiscoveredModel,
  isForeignModelFamily,
  recommendedDiscoveredModels,
  type DiscoveredModel,
} from '@/shared/lib/modelDiscoveryFilter';
import { readModelCuration, writeModelCuration } from '@/shared/lib/modelCurationPreferences';
import { DiscoveredModelCurator } from './DiscoveredModelCurator';
import {
  MAIN_PROFILE_VALUE,
  validateCustomProviderDraft,
  type CustomProviderDraft,
  type OriaCoreModelCenterController,
  type PublicOriaCoreModelProvider,
} from './OriaCoreModelCenterHelpers';
import {
  ProviderBrandIcon,
  ProviderConfigurationStatus,
  authKindLabel,
} from './OriaCoreModelProviderParts';

const MIMO_TOKEN_PLAN: CustomProviderDraft = {
  name: 'MiMo Token Plan',
  baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
  apiMode: 'auto',
  defaultModel: 'mimo-v2.6-pro',
  models: 'mimo-v2.6-pro',
  discovery: true,
};

export function modelSettingsErrorGuidance(error: unknown, language: 'en' | 'zh'): string {
  const zh = language === 'zh';
  const message = error instanceof Error ? error.message : String(error);
  if (/\b429\b|rate.?limit|quota|too many requests/i.test(message)) {
    return zh
      ? '请检查服务商额度，或稍后重试。'
      : 'Check your provider quota or try again shortly.';
  }
  if (/\b(?:401|403)\b|unauthorized|forbidden|invalid.{0,8}(?:api.?key|token)/i.test(message)) {
    return zh ? '请检查 API Key 和服务商权限。' : 'Check your API key and provider permissions.';
  }
  if (
    /\b(?:404|DNS|ENOTFOUND|EAI_AGAIN|ECONNREFUSED)\b|not found|network|fetch failed/i.test(message)
  ) {
    return zh
      ? '请检查服务商地址和网络连接，然后重试。'
      : 'Check the provider URL and your network connection, then try again.';
  }
  return zh
    ? '暂时无法完成操作，请刷新模型设置后重试。'
    : 'This action couldn’t be completed. Refresh model settings and try again.';
}

function focusProviderKey(input: HTMLInputElement | null) {
  input?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  input?.focus({ preventScroll: true });
}

interface AddProviderPanelProps {
  controller: OriaCoreModelCenterController;
  selectedProfile: string | null;
  language: 'en' | 'zh';
  availableProviders: readonly PublicOriaCoreModelProvider[];
  connectProvider: PublicOriaCoreModelProvider | null;
  setConnectProvider(provider: PublicOriaCoreModelProvider): void;
  apiKeyRef: RefObject<HTMLInputElement | null>;
  oauthCode: string;
  setOauthCode(value: string): void;
  pending: boolean;
  onSaveKey(provider: PublicOriaCoreModelProvider): void;
  onStartOAuth(provider: PublicOriaCoreModelProvider): Promise<void>;
  onBeginCustomCreate(preset?: CustomProviderDraft): void;
  setLocalError(error: string): void;
}

export function AddProviderPanel({
  controller,
  selectedProfile,
  language,
  availableProviders,
  connectProvider,
  setConnectProvider,
  apiKeyRef,
  oauthCode,
  setOauthCode,
  pending,
  onSaveKey,
  onStartOAuth,
  onBeginCustomCreate,
  setLocalError,
}: AddProviderPanelProps) {
  const providerSlug = connectProvider?.slug;
  useEffect(() => {
    if (providerSlug) focusProviderKey(apiKeyRef.current);
  }, [apiKeyRef, providerSlug, selectedProfile]);

  return (
    <div data-model-center-add-panel className="space-y-3">
      <div className="text-xs font-medium text-text-300">
        {tLang(language, 'oriaCoreModelCenter.chooseProvider')}
      </div>
      <div className="max-h-[46vh] overflow-y-auto pr-1">
        <div className="grid gap-2 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
          {availableProviders.map((provider) => (
            <button
              key={provider.slug}
              type="button"
              data-available-provider-option={provider.slug}
              onClick={() => {
                if (provider.slug === providerSlug) focusProviderKey(apiKeyRef.current);
                setConnectProvider(provider);
              }}
              className={`space-y-2 rounded-xl border px-3 py-3 text-left shadow-[inset_0_1px_0_rgb(255_255_255_/_0.03)] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                connectProvider?.slug === provider.slug
                  ? 'border-accent/30 bg-accent/[0.07]'
                  : 'border-border-subtle bg-panel/70 hover:border-accent/20 hover:bg-control-hover'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-text-100">
                <ProviderBrandIcon provider={provider} size={16} />
                <span className="truncate">{provider.name}</span>
              </span>
              <span className="block truncate text-[11px] text-text-500">
                {authKindLabel(provider, language)}
              </span>
              <ProviderConfigurationStatus provider={provider} language={language} />
            </button>
          ))}
          {availableProviders.length === 0 ? (
            <p className="text-xs text-text-500">
              {tLang(language, 'oriaCoreModelCenter.notLoaded')}
            </p>
          ) : null}
        </div>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-model-center-mimo-token-plan
        onClick={() => onBeginCustomCreate(MIMO_TOKEN_PLAN)}
      >
        {MIMO_TOKEN_PLAN.name}
      </Button>
      <Button
        variant="ghost"
        data-model-center-create-custom-provider
        onClick={() => onBeginCustomCreate()}
        className="w-full border-dashed border-border!"
      >
        <Plus size={13} />
        {tLang(language, 'oriaCoreModelCenter.customProvider')}
      </Button>
      {connectProvider ? (
        <div className="space-y-2 border-t border-border-subtle pt-3">
          <div className="text-xs font-medium text-text-100">{connectProvider.name}</div>
          {connectProvider.authKind === 'api_key' ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                key={`${selectedProfile ?? MAIN_PROFILE_VALUE}:${connectProvider.slug}`}
                ref={apiKeyRef}
                data-model-center-api-key
                type="password"
                autoComplete="off"
                placeholder={tLang(language, 'oriaCoreModelCenter.apiKey')}
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-control px-3 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
              />
              <Button
                data-model-center-save-key
                variant="secondary"
                size="sm"
                disabled={controller.stale || pending}
                onClick={() => onSaveKey(connectProvider)}
              >
                <KeyRound size={13} />
                {tLang(language, 'oriaCoreModelCenter.saveConnection')}
              </Button>
            </div>
          ) : connectProvider.authKind === 'oauth' ? (
            <OAuthConnect
              provider={connectProvider}
              controller={controller}
              language={language}
              oauthCode={oauthCode}
              setOauthCode={setOauthCode}
              attempt={
                controller.mutation.authProvider === connectProvider.slug
                  ? controller.mutation.authAttempt
                  : null
              }
              onStart={onStartOAuth}
              setLocalError={setLocalError}
            />
          ) : (
            <Button
              data-model-center-local-refresh
              variant="secondary"
              size="sm"
              disabled={pending}
              onClick={() => void controller.refresh({ force: true })}
            >
              <RefreshCw size={13} />
              {tLang(language, 'oriaCoreModelCenter.refreshLocal')}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

interface OAuthConnectProps {
  provider: PublicOriaCoreModelProvider;
  controller: OriaCoreModelCenterController;
  language: 'en' | 'zh';
  oauthCode: string;
  setOauthCode(value: string): void;
  attempt: Awaited<ReturnType<ElectronAPI['oriaCore']['startModelProviderAuth']>> | null;
  onStart(provider: PublicOriaCoreModelProvider): Promise<void>;
  setLocalError(error: string): void;
}

export function OAuthConnect({
  provider,
  controller,
  language,
  oauthCode,
  setOauthCode,
  attempt,
  onStart,
  setLocalError,
}: OAuthConnectProps) {
  const starting =
    controller.mutation.authProvider === provider.slug &&
    controller.mutation.operation === 'startAuth' &&
    controller.mutation.pending &&
    attempt === null;
  return (
    <div data-model-center-oauth-attempt={attempt ? true : undefined} className="space-y-2">
      <Button
        data-model-center-oauth-start
        size="sm"
        disabled={controller.stale || controller.mutation.pending}
        onClick={() => void onStart(provider)}
      >
        {tLang(language, 'oriaCoreModelCenter.authorizeBrowser')}
      </Button>
      {starting ? (
        <p data-model-center-auth-starting role="status" className="text-xs text-text-400">
          {tLang(language, 'oriaCoreModelCenter.startingAuth')}
        </p>
      ) : null}
      {attempt ? (
        <>
          {attempt.userCode ? (
            <p className="text-xs text-text-400">
              {tLang(language, 'oriaCoreModelCenter.deviceCode')}:{' '}
              <strong>{attempt.userCode}</strong>
            </p>
          ) : null}
          <input
            aria-label={tLang(language, 'oriaCoreModelCenter.authCode')}
            value={oauthCode}
            onChange={(event) => setOauthCode(event.target.value)}
            className="h-8 w-full rounded-md border border-border bg-control px-2 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void controller
                  .getModelProviderAuthStatus({
                    provider: provider.slug,
                    attemptId: attempt.attemptId,
                  })
                  .catch((cause) =>
                    setLocalError(cause instanceof Error ? cause.message : String(cause))
                  )
              }
            >
              {tLang(language, 'oriaCoreModelCenter.checkStatus')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!oauthCode.trim()}
              onClick={() =>
                void controller
                  .completeModelProviderAuth({
                    provider: provider.slug,
                    attemptId: attempt.attemptId,
                    authorizationCode: oauthCode.trim(),
                  })
                  .catch((cause) =>
                    setLocalError(cause instanceof Error ? cause.message : String(cause))
                  )
              }
            >
              {tLang(language, 'oriaCoreModelCenter.completeAuth')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                void controller
                  .cancelModelProviderAuth({
                    provider: provider.slug,
                    attemptId: attempt.attemptId,
                  })
                  .then(() => setOauthCode(''))
                  .catch((cause) =>
                    setLocalError(cause instanceof Error ? cause.message : String(cause))
                  )
              }
            >
              {tLang(language, 'oriaCoreModelCenter.cancel')}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

interface CustomProviderFormProps {
  controller: OriaCoreModelCenterController;
  selectedProfile: string | null;
  language: 'en' | 'zh';
  draft: CustomProviderDraft;
  setDraft(draft: CustomProviderDraft | null): void;
  pending: boolean;
  stale: boolean;
  setLocalStatus(status: string): void;
  setLocalError(error: string): void;
  onSaved?: () => void;
  onCancel?: () => void;
}

export function CustomProviderForm({
  controller,
  selectedProfile,
  language,
  draft,
  setDraft,
  pending,
  stale,
  setLocalStatus,
  setLocalError,
  onSaved,
  onCancel,
}: CustomProviderFormProps) {
  const zh = language === 'zh';
  const baseUrl = draft.baseUrl.trim();
  const normalizedUrl = /^(?:[a-z\d-]+\.)+[a-z\d-]+(?::\d+)?(?:[/?#]|$)/iu.test(baseUrl)
    ? `https://${baseUrl}`
    : baseUrl;
  const validation = validateCustomProviderDraft({ ...draft, baseUrl: normalizedUrl }, language);
  const recipientId = useId();
  const recipient = modelKeyEndpoint(normalizedUrl);
  const { apiKey, setApiKey } = useModelKeyDraft(
    recipient,
    selectedProfile,
    draft.provider ?? null,
    draft.apiMode
  );
  // Updating a provider and replacing its stored key are separate operations.
  // Never move an authenticated provider before the replacement key is saved.
  const savedConnection = draft.provider
    ? controller.catalog?.providers.find((entry) => entry.slug === draft.provider)
    : undefined;
  const changedSavedOrigin = Boolean(
    savedConnection?.authKind === 'api_key' &&
    savedConnection.authenticated &&
    recipient &&
    modelKeyEndpoint(savedConnection.customConfig?.baseUrl ?? '')?.origin !== recipient.origin
  );
  const initial = draft.provider ? readModelCuration(draft.provider) : {};
  const discoveryEndpoint = (url: string) =>
    url
      .trim()
      .replace(/\/+$/u, '')
      .replace(/\/(chat\/completions|responses|messages|completions)$/iu, '')
      .replace(/\/+$/u, '');
  const cachedEndpoint =
    initial.baseUrl && discoveryEndpoint(initial.baseUrl) === discoveryEndpoint(normalizedUrl);
  const [entries, setEntries] = useState<DiscoveredModel[] | null>(
    (cachedEndpoint ? initial.discovered : undefined) ?? draft.discovered ?? null
  );
  const [manual, setManual] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryFailed, setDiscoveryFailed] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [detectedMode, setDetectedMode] = useState<string | undefined>(
    cachedEndpoint ? initial.detectedMode : undefined
  );
  const [quarantined, setQuarantined] = useState(initial.quarantined ?? []);
  const mountedRef = useRef(false);
  const savedProviderRef = useRef<string | undefined>(draft.provider);
  const generationRef = useRef(0);
  const curatedRef = useRef(Boolean(draft.models.trim()));
  const requestRef = useRef<() => Promise<void>>(async () => {});
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const checked = draft.models
    .split(/[\n,]/u)
    .map((id) => id.trim())
    .filter(Boolean);
  const editable = !stale && !pending && !saving;
  const saveDisabled = !editable || !validation.mutation || changedSavedOrigin;
  const saveDisabledReason = changedSavedOrigin
    ? tLang(language, 'oriaCoreModelCenter.keyOriginChanged')
    : stale
      ? tLang(language, 'oriaCoreModelCenter.staleWarning')
      : pending || saving
        ? tLang(language, 'oriaCoreModelCenter.applying')
        : discovering && !validation.mutation
          ? zh
            ? '正在发现模型…'
            : 'Discovering models…'
          : validation.error;
  const fieldClass =
    'h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, [selectedProfile, draft.provider]);

  const update = (patch: Partial<CustomProviderDraft>) =>
    setDraft({ ...draftRef.current, ...patch });
  const applyChecked = (models: string[]) =>
    update({
      models: models.join('\n'),
      defaultModel: models.includes(draftRef.current.defaultModel)
        ? draftRef.current.defaultModel
        : (models[0] ?? ''),
    });
  const setChecked = (models: string[]) => {
    curatedRef.current = true;
    applyChecked(models);
  };
  const probeInput = validateCustomProviderDraft(
    {
      ...draft,
      baseUrl: normalizedUrl,
      defaultModel: 'preview',
      models: 'preview',
    },
    language
  ).mutation;

  requestRef.current = async () => {
    if (!probeInput || !editable || discovering) return;
    const generation = ++generationRef.current;
    const ownsEditor = () => mountedRef.current && generationRef.current === generation;
    const requested = draftRef.current;
    setDiscovering(true);
    setDiscoveryFailed(false);
    setSaveError('');
    try {
      const result = await controller.testCustomModelProvider({
        ...probeInput,
        discovery: true,
        preview: {
          auto: draft.apiMode === 'auto',
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
      });
      if (!ownsEditor()) return;
      const discovered = (
        result.entries ??
        result.models.map((id) => ({ id, capabilities: undefined, featured: false }))
      ).map(({ id, capabilities, featured }) => ({
        id,
        featured,
        capabilities: classifyDiscoveredModel(id, capabilities).kind,
      }));
      if (!result.ok || !discovered.length) {
        setDiscoveryFailed(true);
        setManual(true);
        return;
      }
      const ids = new Set(discovered.map(({ id }) => id));
      const saved = requested.models.split(/[\n,]/u).filter(Boolean);
      const displaced = saved.filter(
        (id) => !ids.has(id) && isForeignModelFamily(requested.provider ?? requested.name, id)
      );
      setQuarantined((current) => [
        ...new Set([
          ...current.filter((id) => !ids.has(id)),
          ...displaced,
          ...(result.quarantined ?? []),
        ]),
      ]);
      setEntries(discovered);
      setDetectedMode(result.apiMode);
      setManual(false);
      const retained = saved.filter((id) => !displaced.includes(id));
      applyChecked(
        requested.provider || curatedRef.current
          ? retained
          : recommendedDiscoveredModels(discovered)
      );
      setLocalStatus(tLang(language, 'oriaCoreModelCenter.testPassed'));
    } catch {
      if (ownsEditor()) {
        setDiscoveryFailed(true);
        setManual(true);
      }
    } finally {
      if (ownsEditor()) setDiscovering(false);
    }
  };

  useEffect(() => {
    if (!draft.name.trim() || !draft.baseUrl.trim() || stale || (draft.provider && !apiKey)) return;
    const timer = setTimeout(() => void requestRef.current(), 650);
    return () => clearTimeout(timer);
  }, [draft.name, draft.baseUrl, draft.apiMode, draft.provider, apiKey, stale]);

  const changeConnection = (patch: Partial<CustomProviderDraft>) => {
    generationRef.current += 1;
    setLocalStatus('');
    setSaveError('');
    setDiscovering(false);
    setDiscoveryFailed(false);
    setDetectedMode(undefined);
    if (patch.baseUrl !== undefined) setEntries(null);
    update(patch);
  };

  const save = async () => {
    if (!validation.mutation || saveDisabled) return;
    const generation = ++generationRef.current;
    const ownsEditor = () => mountedRef.current && generationRef.current === generation;
    setSaveError('');
    setLocalError('');
    setDiscovering(false);
    setSaving(true);
    try {
      const apiMode =
        draft.apiMode === 'auto' &&
        (detectedMode === 'chat_completions' ||
          detectedMode === 'anthropic_messages' ||
          detectedMode === 'codex_responses')
          ? detectedMode
          : validation.mutation.apiMode;
      const provider = await controller.upsertCustomModelProvider({
        ...validation.mutation,
        ...(savedProviderRef.current ? { provider: savedProviderRef.current } : {}),
        apiMode,
        discovery: false,
      });
      if (!ownsEditor()) return;
      savedProviderRef.current = provider.slug;
      if (apiKey.trim()) {
        await controller.saveModelProviderKey({
          provider: provider.slug,
          apiKey: apiKey.trim(),
          clear: () => {
            if (ownsEditor()) setApiKey('');
          },
        });
      }
      if (!ownsEditor()) return;
      writeModelCuration(provider.slug, {
        baseUrl: normalizedUrl,
        apiMode: draft.apiMode,
        detectedMode: apiMode,
        ...(entries ? { discovered: entries } : {}),
        quarantined: quarantined.filter((id) => !checked.includes(id)),
      });
      setLocalStatus(tLang(language, 'oriaCoreModelCenter.settingsSaved'));
      setDraft(null);
      onSaved?.();
    } catch (cause) {
      if (ownsEditor()) setSaveError(modelSettingsErrorGuidance(cause, language));
    } finally {
      if (ownsEditor()) setSaving(false);
    }
  };

  const modelOptions = entries
    ? [
        ...entries,
        ...checked.filter((id) => !entries.some((entry) => entry.id === id)).map((id) => ({ id })),
      ]
    : checked.map((id) => ({ id }));

  return (
    <SettingsCard
      data-model-center-custom-form
      className="border-border-subtle surface-panel-elevated p-4 shadow-control"
    >
      <SettingsSection title={tLang(language, 'oriaCoreModelCenter.customProvider')}>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1.5 text-xs text-text-400">
            <span>{tLang(language, 'oriaCoreModelCenter.displayName')}</span>
            <input
              aria-label={tLang(language, 'oriaCoreModelCenter.providerName')}
              value={draft.name}
              disabled={saving}
              onChange={(event) => changeConnection({ name: event.target.value })}
              className={fieldClass}
            />
          </label>
          <label className="space-y-1.5 text-xs text-text-400">
            <span>{tLang(language, 'oriaCoreModelCenter.baseUrl')}</span>
            <input
              aria-label={tLang(language, 'oriaCoreModelCenter.baseUrl')}
              value={draft.baseUrl}
              disabled={saving}
              onChange={(event) => changeConnection({ baseUrl: event.target.value })}
              onBlur={() => {
                if (normalizedUrl !== baseUrl) changeConnection({ baseUrl: normalizedUrl });
              }}
              placeholder="https://api.example/v1"
              className={fieldClass}
            />
          </label>
          <label className="space-y-1.5 text-xs text-text-400 md:col-span-2">
            <span>{tLang(language, 'oriaCoreModelCenter.apiKey')}</span>
            <input
              type="password"
              autoComplete="off"
              aria-label={tLang(language, 'oriaCoreModelCenter.apiKey')}
              aria-describedby={recipientId}
              value={apiKey}
              disabled={saving || !recipient}
              className={fieldClass}
              onChange={(event) => {
                generationRef.current += 1;
                setDiscovering(false);
                setDiscoveryFailed(false);
                setLocalStatus('');
                setSaveError('');
                setApiKey(event.target.value);
              }}
            />
            <span id={recipientId} className="block break-all text-[11px] text-text-500">
              {recipient
                ? tLang(language, 'oriaCoreModelCenter.keyRecipient', { origin: recipient.origin })
                : tLang(language, 'oriaCoreModelCenter.validation.baseUrlRequired')}
            </span>
            {draft.provider && !changedSavedOrigin ? (
              <span className="block text-[11px] text-text-500">
                {zh
                  ? '留空保留已保存的密钥。需要重新发现受保护的模型时，请输入密钥。'
                  : 'Leave blank to keep the saved key. Enter a key to rediscover a protected catalog.'}
              </span>
            ) : null}
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            data-model-center-test-provider
            variant="secondary"
            size="sm"
            loading={discovering}
            disabled={!editable || discovering || !probeInput}
            onClick={() => void requestRef.current()}
          >
            <RefreshCw size={13} />
            {zh ? '发现模型' : 'Discover models'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving || discovering}
            onClick={() => setManual((current) => !current)}
          >
            {manual
              ? zh
                ? '使用勾选器'
                : 'Use model picker'
              : zh
                ? '手动输入模型 ID'
                : 'Enter model IDs manually'}
          </Button>
        </div>
        {discoveryFailed ? (
          <p role="status" className="text-xs text-warning">
            {zh
              ? '无法发现模型。可以重试，或手动输入模型 ID。'
              : 'Model discovery failed. Retry or enter model IDs manually.'}
          </p>
        ) : null}
        {manual ? (
          <label className="space-y-1.5 text-xs text-text-400">
            <span>{tLang(language, 'oriaCoreModelCenter.modelIds')}</span>
            <textarea
              aria-label={tLang(language, 'oriaCoreModelCenter.modelIds')}
              value={draft.models}
              disabled={saving}
              onChange={(event) => {
                curatedRef.current = true;
                const models = event.target.value;
                const ids = models
                  .split(/[\n,]/u)
                  .map((id) => id.trim())
                  .filter(Boolean);
                update({
                  models,
                  defaultModel: ids.includes(draft.defaultModel)
                    ? draft.defaultModel
                    : (ids[0] ?? ''),
                });
              }}
              className="min-h-20 w-full rounded-md border border-border bg-panel px-3 py-1.5 text-xs text-text-100"
            />
          </label>
        ) : modelOptions.length ? (
          <DiscoveredModelCurator
            models={modelOptions}
            checked={checked}
            language={language}
            disabled={!editable || discovering}
            onChange={setChecked}
          />
        ) : null}
        {checked.length > 1 ? (
          <label className="space-y-1.5 text-xs text-text-400">
            <span>{tLang(language, 'oriaCoreModelCenter.defaultModel')}</span>
            <Select
              aria-label={tLang(language, 'oriaCoreModelCenter.defaultModel')}
              options={checked.map((id) => ({ value: id, label: id }))}
              value={draft.defaultModel}
              disabled={!editable}
              onChange={(defaultModel) => update({ defaultModel })}
            />
          </label>
        ) : null}
        {quarantined.length ? (
          <p className="text-xs text-warning">
            {zh
              ? '已隔离历史模型，可通过手动输入恢复'
              : 'Quarantined legacy models can be restored through manual entry'}{' '}
            · {quarantined.join(', ')}
          </p>
        ) : null}
        <details className="text-xs text-text-400">
          <summary className="cursor-pointer">
            {zh ? '协议与兼容' : 'Protocol & compatibility'}
          </summary>
          <label className="mt-2 block space-y-1.5">
            <span>{tLang(language, 'oriaCoreModelCenter.apiMode')}</span>
            <Select
              aria-label={tLang(language, 'oriaCoreModelCenter.apiMode')}
              options={[
                { value: 'auto', label: zh ? '自动' : 'Automatic' },
                { value: 'chat_completions', label: 'Chat Completions' },
                { value: 'anthropic_messages', label: 'Anthropic Messages' },
                { value: 'codex_responses', label: 'Responses API' },
              ]}
              value={draft.apiMode}
              disabled={!editable}
              onChange={(value) =>
                changeConnection({ apiMode: value as CustomProviderDraft['apiMode'] })
              }
            />
          </label>
        </details>
        {saveError ? (
          <p data-model-center-custom-error role="alert" className="text-xs text-danger">
            {saveError}
          </p>
        ) : null}
        {saveDisabled && saveDisabledReason ? (
          <p className="text-xs text-text-400">{saveDisabledReason}</p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => {
              setDraft(null);
              onCancel?.();
            }}
          >
            {tLang(language, 'oriaCoreModelCenter.cancel')}
          </Button>
          <Button
            data-model-center-save-provider
            size="sm"
            loading={saving}
            disabled={saveDisabled}
            onClick={() => void save()}
          >
            {tLang(language, 'oriaCoreModelCenter.saveConnection')}
          </Button>
        </div>
      </SettingsSection>
    </SettingsCard>
  );
}
