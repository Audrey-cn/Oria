import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react';
import { ArrowRight, CalendarClock, Check, ChevronLeft, Moon, Workflow } from 'lucide-react';
import { oriaStarterRoutines } from '../../shared/lib/oriaStarterRoutines';
import { modelKeyEndpoint, useModelKeyDraft } from '../../shared/hooks/useModelKeyDraft';
import { ThemeSelector } from '../../shared/ui/ThemeSelector';
import { LocalExample } from '../../shared/ui/LocalExample';
import {
  applyAppTheme,
  getActiveThemeMode,
  subscribeThemeChange,
  type ThemeMode,
} from '../../shared/lib/appTheme';
import { onboardingCompletionPendingKey, useAppStore } from '../../stores/useAppStore';
import type {
  WorkspaceMigrationCategory,
  WorkspaceMigrationSource,
  WorkspaceMigrationSourceId,
} from '../../types/electron-api-features';
import { ONBOARDING_COPY } from './onboardingCopy';
import './onboarding.css';

const STEPS = ['identity', 'model', 'space'] as const;
const SPACES = ['workbench', 'bots'] as const;
const PROVIDERS = ['openai', 'anthropic', 'custom'] as const;
const DEFAULT_ENDPOINTS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  custom: '',
};
const QUICK_PRESETS = [
  { zh: 'DeepSeek', en: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  {
    zh: 'Qwen',
    en: 'Qwen',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  { zh: '火山方舟', en: 'Volcano Ark', url: 'https://ark.cn-beijing.volces.com/api/v3', model: '' },
  { zh: 'OpenRouter', en: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: '' },
] as const;

type Provider = (typeof PROVIDERS)[number];
type Space = (typeof SPACES)[number];

interface ConnectedModel {
  provider: Provider;
  apiKey: string;
  endpoint: URL | null;
  providerName?: string;
  model: string;
}

const IMPORT_CATEGORIES: readonly WorkspaceMigrationCategory[] = [
  'config',
  'history',
  'memories',
  'tasks',
];

/** A model the provider actually returned for the draft key. */
interface DiscoveredModel {
  id: string;
  name?: string | null;
  warning?: string | null;
}

interface SavedProvider {
  identity: string;
  slug: string;
  keySaved: boolean;
}

interface SaveKeyRequest {
  identity: string;
  provider: Provider;
  providerLabel: string;
  origin: string;
  apiKey: string;
  endpoint: URL | null;
  model: string;
}

function connectedIdentity(model: ConnectedModel) {
  return JSON.stringify([model.provider, model.endpoint?.toString() ?? '', model.apiKey]);
}

function categoryCount(source: WorkspaceMigrationSource, category: WorkspaceMigrationCategory) {
  switch (category) {
    case 'config':
      return source.configCount;
    case 'history':
      return source.historyFileCount;
    case 'memories':
      return source.memoryCount;
    case 'tasks':
      return source.skillCount;
  }
}

function modelWarning(models: readonly DiscoveredModel[], id: string) {
  return models.find((model) => model.id === id)?.warning ?? null;
}

/**
 * `diagnoseProviderDraft` is a read-only check: it neither stores a key nor
 * asks the kernel's cost / data guard, so key saving needs its own consent.
 */
async function saveProviderCredential(
  request: SaveKeyRequest,
  cache: { current: SavedProvider | null }
): Promise<SavedProvider> {
  const core = window.electronAPI?.oriaCore;
  if (!core?.saveModelProviderKey) throw new Error('Model service is unavailable');
  if (cache.current?.identity === request.identity && cache.current.keySaved) {
    // The provider and key are already stored for this exact draft.
    return cache.current;
  }
  let provider: string = request.provider;
  if (request.endpoint) {
    // Registering an endpoint writes a provider record, not a credential;
    // overwriting the same URL keeps the previous slug and secret.
    const saved = await core.upsertCustomModelProvider({
      profile: null,
      name: request.providerLabel || request.endpoint.hostname,
      baseUrl: request.endpoint.toString(),
      apiMode: request.provider === 'anthropic' ? 'anthropic_messages' : 'chat_completions',
      defaultModel: request.model,
      models: [request.model],
      discovery: true,
    });
    provider = saved.slug;
  }
  await core.saveModelProviderKey({ profile: null, provider, apiKey: request.apiKey });
  const savedProvider = { identity: request.identity, slug: provider, keySaved: true };
  cache.current = savedProvider;
  return savedProvider;
}

/**
 * Provider and credential are already stored; this only tries to select the
 * model. The kernel's cost / data reminder is never answered on the user's
 * behalf, and `confirmExpensiveModel` is sent only after an explicit choice.
 */
async function enableConnectedModel(
  model: ConnectedModel,
  provider: string,
  confirmExpensive: boolean
) {
  const core = window.electronAPI?.oriaCore;
  if (!core?.setModel) throw new Error('Model service is unavailable');
  return core.setModel({
    profile: null,
    scope: 'profile',
    provider,
    model: model.model,
    ...(confirmExpensive ? { confirmExpensiveModel: true } : {}),
  });
}

function connectionGuidance(error: unknown, lang: 'en' | 'zh') {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/\b429\b|rate.?limit|quota|too many requests/i.test(message)) {
    return lang === 'zh'
      ? '请检查服务商额度，或稍后重试。'
      : 'Check your provider quota or try again shortly.';
  }
  if (/\b(?:401|403)\b|unauthorized|forbidden|invalid.{0,8}(?:api.?key|token)/i.test(message)) {
    return lang === 'zh'
      ? '请检查 API Key 和服务商权限。'
      : 'Check your API key and provider permissions.';
  }
  if (
    /\b(?:404|DNS|ENOTFOUND|EAI_AGAIN|ECONNREFUSED)\b|not found|network|fetch failed/i.test(message)
  ) {
    return lang === 'zh'
      ? '请检查服务商地址和网络连接，然后重试。'
      : 'Check the provider URL and your network connection, then try again.';
  }
  return ONBOARDING_COPY[lang].model.testFailed;
}

function SpacePreview({ space }: { space: Space }) {
  return (
    <span className="onboarding-space-preview" aria-hidden="true">
      <span className="onboarding-space-sidebar">
        <i />
        <i />
        <i />
      </span>
      <span className="onboarding-space-content">
        {space === 'bots' ? (
          <Workflow size={24} />
        ) : (
          <span className="onboarding-space-editor">
            <i />
            <i />
            <i />
          </span>
        )}
        <span className="onboarding-space-composer" />
      </span>
    </span>
  );
}

interface AvatarChoice<Preset extends string> {
  id: Preset;
  zh: string;
  en: string;
}

export interface OnboardingWizardProps {
  mode: 'live' | 'preview';
  onClose: () => void;
  onOpenModels?: () => void;
}

function useOnboardingTheme(isPreview: boolean) {
  const savedTheme = useAppStore((state) => state.settings.theme);
  const activeTheme = useSyncExternalStore(subscribeThemeChange, getActiveThemeMode);
  const theme = isPreview ? activeTheme : savedTheme;

  // A Settings replay may span several steps. Restore the latest preference
  // (including another window's changes) on every exit, before the next paint.
  useLayoutEffect(() => {
    if (!isPreview) return;
    return () => {
      const latest = useAppStore.getState().settings.theme;
      if (getActiveThemeMode() !== latest) applyAppTheme(latest, { syncNative: false });
    };
  }, [isPreview]);

  function selectTheme(next: ThemeMode) {
    if (next === theme) return;
    if (isPreview) {
      applyAppTheme(next, { preview: next !== savedTheme, syncNative: false });
    } else useAppStore.getState().setTheme(next);
  }

  return { theme, selectTheme };
}

export function OnboardingWizard<Preset extends string>({
  mode,
  onClose,
  onOpenModels,
  companion,
}: OnboardingWizardProps & {
  companion: {
    Portrait: ComponentType<{ id: Preset; hero?: boolean }>;
    objects: readonly AvatarChoice<Preset>[];
    current: () => { id: Preset; photoDataUrl?: string };
    select: (id: Preset) => void;
  };
}) {
  const { Portrait } = companion;
  const isPreview = mode === 'preview';
  const { theme, selectTheme } = useOnboardingTheme(isPreview);
  const language = useAppStore((state) => state.settings.language);
  const lang = language === 'zh' ? 'zh' : 'en';
  const t = ONBOARDING_COPY[lang];
  const [step, setStep] = useState(0);
  const [userName, setUserName] = useState(() => useAppStore.getState().settings.userName);
  const [initialAppearance] = useState(companion.current);
  const [selectedId, setSelectedId] = useState<Preset | null>(null);
  const avatarId = selectedId ?? initialAppearance.id;
  const avatarPhoto = selectedId === null ? initialAppearance.photoDataUrl : undefined;
  const [space, setSpace] = useState<Space>(
    () => useAppStore.getState().settings.defaultLandingMode ?? 'workbench'
  );
  const [routineId, setRoutineId] = useState<string | null>(null);
  const [dream, setDream] = useState(false);
  const [provider, setProvider] = useState<Provider>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const recipient = modelKeyEndpoint(baseUrl.trim() || DEFAULT_ENDPOINTS[provider]);
  const { apiKey, setApiKey } = useModelKeyDraft(recipient, mode, provider);
  const [modelId, setModelId] = useState('');
  const selectedPreset = QUICK_PRESETS.find((preset) => preset.url === baseUrl.trim());
  const showInlineModel = selectedPreset?.model === '';
  const [advanced, setAdvanced] = useState(false);
  const [modelStatus, setModelStatus] = useState('');
  const [modelBusy, setModelBusy] = useState(false);
  const [candidates, setCandidates] = useState<DiscoveredModel[]>([]);
  const [chosenModel, setChosenModel] = useState('');
  const [noticeAcknowledged, setNoticeAcknowledged] = useState(false);
  const [connectedModel, setConnectedModel] = useState<ConnectedModel | null>(null);
  const [configuredProviders, setConfiguredProviders] = useState<string[]>([]);
  const [sources, setSources] = useState<WorkspaceMigrationSource[]>([]);
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [nativeQueued, setNativeQueued] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [sourceIds, setSourceIds] = useState<WorkspaceMigrationSourceId[]>([]);
  const [categories, setCategories] = useState<WorkspaceMigrationCategory[]>([]);
  const [importNative, setImportNative] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importStatus, setImportStatus] = useState('');
  const [finishBusy, setFinishBusy] = useState(false);
  const [finishFailure, setFinishFailure] = useState<'initialization' | 'model' | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<string | null>(null);
  const [keySavedNotice, setKeySavedNotice] = useState<string | null>(null);
  const [saveKeyPrompt, setSaveKeyPrompt] = useState<SaveKeyRequest | null>(null);
  const initializedHere = useRef(false);
  const modelAttempt = useRef(0);
  const savedProvider = useRef<SavedProvider | null>(null);

  useEffect(() => {
    let active = true;
    const api = window.electronAPI;
    void api?.workspaceMigration
      ?.scan?.()
      .then((found) => {
        if (active) setSources(found.filter((source) => source.detected));
      })
      .catch(() => undefined);
    void (async () => {
      const init = await api?.oriaCoreInitialization?.status?.();
      if (!active) return;
      if (init?.initialized) initializedHere.current = true;
      setNativeAvailable(Boolean(init?.sourceAvailable && !init.initialized));
      if (init && !init.initialized) return;
      const catalog = await api?.oriaCore?.listModelOptions?.({ profile: null });
      if (active && catalog) {
        setConfiguredProviders(
          catalog.providers.filter((entry) => entry.configured).map((entry) => entry.slug)
        );
      }
    })().catch(() => undefined);
    return () => {
      active = false;
      modelAttempt.current += 1;
    };
  }, []);

  // The first-run model RPCs are gated until initialization. The connection is
  // verified here and saved to the initialized profile only after the user finishes.
  const addedProviders = [
    ...configuredProviders,
    ...(connectedModel && !isPreview
      ? [
          connectedModel.providerName ??
            connectedModel.endpoint?.hostname ??
            connectedModel.provider,
        ]
      : []),
  ];
  const canDream = addedProviders.length > 0;
  const selectedSources = sources.filter((source) => sourceIds.includes(source.id));
  const hasExternalSelection = selectedSources.length > 0 && categories.length > 0;
  const canImport = hasExternalSelection || importNative;
  const chosenWarning = modelWarning(candidates, chosenModel);
  const categoryTotal = (category: WorkspaceMigrationCategory) =>
    selectedSources.reduce((total, source) => total + categoryCount(source, category), 0);

  function toggleSource(id: WorkspaceMigrationSourceId) {
    setSourceIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
    );
  }

  function toggleCategory(category: WorkspaceMigrationCategory) {
    setCategories((current) =>
      current.includes(category)
        ? current.filter((entry) => entry !== category)
        : [...current, category]
    );
  }

  // Cancelling restores the previous state: nothing imported, nothing queued.
  function cancelImport() {
    if (importBusy) return;
    setSourceIds([]);
    setCategories([]);
    setImportNative(false);
    setImportStatus('');
    setImportOpen(false);
  }

  async function importLegacyData() {
    if (isPreview) {
      setImportStatus(t.migration.preview);
      return;
    }
    // An empty selection never falls back to "everything".
    if (!hasExternalSelection && !importNative) {
      setImportStatus(t.migration.emptySelection);
      return;
    }
    setImportBusy(true);
    setImportStatus('');
    try {
      if (hasExternalSelection) {
        const migration = window.electronAPI?.workspaceMigration;
        if (!migration?.import) throw new Error('Import service is unavailable');
        const report = await migration.import({
          sourceIds: selectedSources.map((source) => source.id),
          categories,
        });
        setImportStatus(t.migration.success(report.imported, report.memoriesDistilled));
      }
      if (importNative) {
        setNativeQueued(true);
        setImportStatus((status) => [status, t.migration.nativeQueued].filter(Boolean).join(' '));
      }
    } catch {
      // The ticked sources and categories stay as they are so the user can retry.
      setImportStatus(t.migration.failure);
    } finally {
      setImportBusy(false);
    }
  }

  function invalidateDiagnosis() {
    modelAttempt.current += 1;
    setModelBusy(false);
    setModelStatus('');
    setConnectedModel(null);
    setPendingConfirmation(null);
    setSaveKeyPrompt(null);
    setKeySavedNotice(null);
  }

  function invalidateConnection() {
    invalidateDiagnosis();
    savedProvider.current = null;
    setCandidates([]);
    setChosenModel('');
    setNoticeAcknowledged(false);
  }

  function chooseProvider(next: Provider) {
    invalidateConnection();
    setProvider(next);
    setBaseUrl('');
    setModelId('');
    if (next === 'custom') setAdvanced(true);
  }

  async function handleModelAction(action: 'test' | 'save') {
    if (isPreview || modelBusy) return;
    if (!recipient) {
      setAdvanced(true);
      setModelStatus(t.model.invalidUrl);
      return;
    }
    const secret = apiKey.trim();
    if (!secret) {
      setModelStatus(t.model.missingKey);
      return;
    }

    const endpoint = baseUrl.trim() ? recipient : null;

    const attempt = ++modelAttempt.current;
    setModelBusy(true);
    setModelStatus('');
    try {
      const diagnose = window.electronAPI?.modelSettings?.diagnoseProviderDraft;
      if (!diagnose) {
        setModelStatus(t.model.unavailable);
        return;
      }
      const result = await diagnose({
        providerId: provider,
        providerType:
          provider === 'anthropic' ? 'anthropic' : endpoint ? 'openai-compatible' : 'openai',
        apiKey: secret,
        baseUrl: recipient.toString(),
      });
      if (attempt !== modelAttempt.current) return;
      if (!result?.ok) {
        setModelStatus(connectionGuidance(result?.error, lang));
        return;
      }
      // Show what the provider actually offers instead of picking one silently.
      const discovered: DiscoveredModel[] = result.models ?? [];
      setCandidates(discovered);
      const picked = discovered.some((entry) => entry.id === chosenModel) ? chosenModel : '';
      if (!picked) setChosenModel('');
      const warning = modelWarning(discovered, chosenModel);
      if (warning !== chosenWarning) setNoticeAcknowledged(false);
      if (action === 'test') {
        setModelStatus(t.model.testPassed);
        return;
      }
      const manual = modelId.trim();
      const model = manual || picked;
      if (!model) {
        if (discovered.length) {
          setModelStatus(t.model.chooseModel);
          return;
        }
        if (!showInlineModel) setAdvanced(true);
        setModelStatus(
          showInlineModel
            ? lang === 'zh'
              ? '请填写上方的模型或接入点 ID。'
              : 'Enter the model or endpoint ID above.'
            : t.model.missingModel
        );
        return;
      }
      if (!manual && warning && (!noticeAcknowledged || warning !== chosenWarning)) {
        setModelStatus(t.model.acknowledgeRequired);
        return;
      }
      setConnectedModel({
        provider,
        apiKey: secret,
        endpoint,
        model,
        providerName: selectedPreset?.[lang],
      });
      setStep(2);
    } catch (error) {
      if (attempt === modelAttempt.current) {
        setModelStatus(connectionGuidance(error, lang));
      }
    } finally {
      if (attempt === modelAttempt.current) setModelBusy(false);
    }
  }

  function skipConnection() {
    invalidateConnection();
    setDream(false);
    setStep(2);
  }

  function openModelSettings() {
    onClose();
    if (onOpenModels) onOpenModels();
    else
      window.dispatchEvent(new CustomEvent('oria:open-settings', { detail: { view: 'models' } }));
  }

  async function persistOnboarding(pending: boolean) {
    // A killed renderer can lose the last localStorage write. Await the main
    // process's atomic settings replacement before initialization or entry.
    const store = window.electronAPI?.store;
    if (store?.saveSettings) await store.saveSettings({ onboardingPending: pending });
    try {
      if (pending) localStorage.setItem(onboardingCompletionPendingKey, '1');
      else localStorage.removeItem(onboardingCompletionPendingKey);
    } catch (error) {
      if (!store?.saveSettings) throw error;
    }
  }

  async function finish(enterAnyway = false, modelConfirmed = false, approvedKey?: SaveKeyRequest) {
    if (finishBusy) return;
    if (isPreview) {
      onClose();
      return;
    }

    setFinishBusy(true);
    setFinishFailure(null);
    let failure: 'initialization' | 'model' = 'initialization';
    try {
      const initialization = window.electronAPI?.oriaCoreInitialization;
      if (initialization) await persistOnboarding(true);
      if (initialization?.initialize && !initializedHere.current) {
        // The user can finish before the mount-time status request returns, or
        // resume after a failed model save. Recheck before creating a profile.
        const status = await initialization.status();
        if (status.busy || status.error || status.restartRequired) {
          throw new Error(t.launch.initializationFailed);
        }
        if (!status.initialized && !initializedHere.current) {
          const result = await initialization.initialize(
            nativeQueued ? { mode: 'import' } : { mode: 'fresh' }
          );
          if (!result.ok) throw new Error(result.error);
        }
        initializedHere.current = true;
      }
      if (connectedModel && !enterAnyway) {
        failure = 'model';
        const identity = connectedIdentity(connectedModel);
        let credential = savedProvider.current;
        if (!credential || credential.identity !== identity || !credential.keySaved) {
          if (
            !approvedKey ||
            approvedKey.identity !== identity ||
            approvedKey.model !== connectedModel.model
          ) {
            // Nothing is written before the user separately consents to storing
            // the key. The kernel reminder below is a distinct later choice.
            setSaveKeyPrompt({
              identity,
              provider: connectedModel.provider,
              providerLabel:
                connectedModel.providerName ??
                connectedModel.endpoint?.hostname ??
                t.model.providerNames[connectedModel.provider],
              origin:
                connectedModel.endpoint?.origin ?? recipient?.origin ?? connectedModel.provider,
              apiKey: connectedModel.apiKey,
              endpoint: connectedModel.endpoint,
              model: connectedModel.model,
            });
            return;
          }
          setSaveKeyPrompt(null);
          credential = await saveProviderCredential(approvedKey, savedProvider);
        }
        setKeySavedNotice(t.model.saveKeySaved(credential.slug));
        const result = await enableConnectedModel(connectedModel, credential.slug, modelConfirmed);
        // A cost or data reminder is never answered on the user's behalf. By
        // now the key is saved as requested, while the model is not enabled.
        if (result?.confirmationRequired) {
          setPendingConfirmation(result.confirmationMessage ?? t.model.confirmFallback);
          return;
        }
        setPendingConfirmation(null);
        failure = 'initialization';
      }

      const store = useAppStore.getState();
      if (selectedId !== null) companion.select(selectedId);
      store.updateSettings({
        ...(userName.trim() ? { userName: userName.trim() } : {}),
        defaultLandingMode: enterAnyway ? 'workbench' : space,
        ...(canDream && dream && !enterAnyway
          ? { autoDreamEnabled: true, dreamConsolidationMode: 'light-model' }
          : {}),
      });
      const routine = oriaStarterRoutines.find((item) => item.id === routineId);
      store.setPendingLaunchTask(
        routine && !enterAnyway
          ? {
              space,
              routineId: routine.id,
              prompt: lang === 'zh' ? routine.zhPrompt : routine.enPrompt,
            }
          : null
      );
      if (initialization) await persistOnboarding(false);
      onClose();
    } catch {
      setFinishFailure(failure);
    } finally {
      setFinishBusy(false);
    }
  }

  function back() {
    setSaveKeyPrompt(null);
    setPendingConfirmation(null);
    setFinishFailure(null);
    setStep(step - 1);
  }

  function avatarChoice(choice: AvatarChoice<Preset>) {
    return (
      <button
        key={choice.id}
        type="button"
        className="onboarding-choice onboarding-avatar-choice"
        aria-pressed={!avatarPhoto && avatarId === choice.id}
        onClick={() => setSelectedId(choice.id)}
      >
        <Portrait id={choice.id} />
        <span>{choice[lang]}</span>
      </button>
    );
  }

  const modelField = (
    <label className="onboarding-field">
      {t.model.id}
      <input
        placeholder={
          showInlineModel
            ? selectedPreset.en === 'Volcano Ark'
              ? lang === 'zh'
                ? '输入接入点 ID，例如 ep-…'
                : 'Enter endpoint ID, e.g. ep-…'
              : lang === 'zh'
                ? '输入模型 ID，例如 openai/gpt-4o-mini'
                : 'Enter model ID, e.g. openai/gpt-4o-mini'
            : undefined
        }
        spellCheck={false}
        value={modelId}
        onChange={(event) => {
          invalidateConnection();
          setModelId(event.target.value);
        }}
      />
    </label>
  );

  return (
    <div
      className="onboarding-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div className="onboarding-modal onboarding-card">
        <div className="onboarding-stage">
          <header className="onboarding-header">
            {step > 0 && (
              <button
                type="button"
                className="onboarding-btn-secondary onboarding-back"
                onClick={back}
                disabled={modelBusy || finishBusy}
              >
                <ChevronLeft size={16} aria-hidden="true" /> {t.back}
              </button>
            )}
            <div className="onboarding-step-track" role="group" aria-label={t.progress(step + 1)}>
              {STEPS.map((name, index) => (
                <span
                  key={name}
                  className="onboarding-step-dot"
                  data-active={index === step || undefined}
                  data-past={index < step || undefined}
                />
              ))}
            </div>
            {isPreview && (
              <button
                type="button"
                className="onboarding-btn-secondary onboarding-preview"
                onClick={onClose}
                aria-label={t.close}
              >
                {t.preview} <span aria-hidden="true">×</span>
              </button>
            )}
          </header>

          <div key={step} className="onboarding-body">
            <div className="onboarding-step" data-step={STEPS[step]}>
              {step === 0 && (
                <>
                  <h1 id="onboarding-title">{t.identity.title}</h1>
                  <p className="onboarding-subtitle">{t.identity.subtitle}</p>
                  <div className="onboarding-theme">
                    <ThemeSelector
                      language={language}
                      value={theme}
                      onChange={selectTheme}
                      compact
                    />
                  </div>
                  <div className="onboarding-companion-stage">
                    {avatarPhoto ? (
                      <img
                        src={avatarPhoto}
                        alt={t.identity.photo}
                        className="onboarding-avatar-photo"
                      />
                    ) : (
                      <Portrait id={avatarId} hero />
                    )}
                  </div>
                  <div
                    className="onboarding-avatars onboarding-objects"
                    role="group"
                    aria-label={t.identity.objects}
                  >
                    {companion.objects.map(avatarChoice)}
                  </div>
                  <LocalExample language={lang} className="onboarding-local-example" />
                  <label className="onboarding-field">
                    {t.identity.name}
                    <input
                      autoComplete="nickname"
                      value={userName}
                      onChange={(event) => setUserName(event.target.value)}
                    />
                  </label>
                </>
              )}

              {step === 1 && (
                <>
                  <h1 id="onboarding-title">{t.model.title}</h1>
                  {(sources.length > 0 || nativeAvailable) && (
                    <section
                      className="onboarding-import"
                      aria-labelledby="onboarding-import-title"
                    >
                      <h2 id="onboarding-import-title">{t.migration.title}</h2>
                      <p className="onboarding-status">{t.migration.description}</p>
                      {!importOpen ? (
                        <button
                          type="button"
                          className="onboarding-choice"
                          onClick={() => setImportOpen(true)}
                        >
                          {t.migration.review}
                        </button>
                      ) : (
                        <>
                          <div
                            className="onboarding-checks"
                            role="group"
                            aria-label={t.migration.sources}
                          >
                            {sources.map((source) => (
                              <label className="onboarding-check" key={source.id}>
                                <input
                                  type="checkbox"
                                  className="onboarding-check-input"
                                  checked={sourceIds.includes(source.id)}
                                  disabled={importBusy}
                                  onChange={() => toggleSource(source.id)}
                                />
                                <span className="onboarding-check-box" aria-hidden="true">
                                  {sourceIds.includes(source.id) && (
                                    <Check size={12} strokeWidth={1.75} />
                                  )}
                                </span>
                                <span>
                                  <span className="onboarding-choice-title">{source.label}</span>
                                  <span className="onboarding-choice-detail">
                                    {t.migration.sourceCounts(
                                      source.configCount,
                                      source.historyFileCount,
                                      source.memoryCount,
                                      source.skillCount
                                    )}
                                  </span>
                                </span>
                              </label>
                            ))}
                            {nativeAvailable && (
                              <label className="onboarding-check">
                                <input
                                  type="checkbox"
                                  className="onboarding-check-input"
                                  checked={importNative}
                                  disabled={importBusy}
                                  onChange={(event) => setImportNative(event.target.checked)}
                                />
                                <span className="onboarding-check-box" aria-hidden="true">
                                  {importNative && <Check size={12} strokeWidth={1.75} />}
                                </span>
                                <span>
                                  <span className="onboarding-choice-title">
                                    {t.migration.native}
                                  </span>
                                  <span className="onboarding-choice-detail">
                                    {t.migration.nativeDetail}
                                  </span>
                                </span>
                              </label>
                            )}
                          </div>
                          <div
                            className="onboarding-checks"
                            role="group"
                            aria-label={t.migration.categories}
                          >
                            {IMPORT_CATEGORIES.map((category) => (
                              <label className="onboarding-check" key={category}>
                                <input
                                  type="checkbox"
                                  className="onboarding-check-input"
                                  checked={categories.includes(category)}
                                  disabled={importBusy}
                                  onChange={() => toggleCategory(category)}
                                />
                                <span className="onboarding-check-box" aria-hidden="true">
                                  {categories.includes(category) && (
                                    <Check size={12} strokeWidth={1.75} />
                                  )}
                                </span>
                                <span>
                                  <span className="onboarding-choice-title">
                                    {t.migration.categoryNames[category]}
                                    {selectedSources.length > 0
                                      ? ` · ${t.migration.count(categoryTotal(category))}`
                                      : ''}
                                  </span>
                                  <span className="onboarding-choice-detail">
                                    {t.migration.categoryDetails[category]}
                                  </span>
                                </span>
                              </label>
                            ))}
                          </div>
                          <p className="onboarding-status">{t.migration.selectionHint}</p>
                          <div className="onboarding-import-actions">
                            <button
                              type="button"
                              className="onboarding-choice"
                              disabled={importBusy || !canImport}
                              onClick={() => void importLegacyData()}
                            >
                              {importBusy ? t.migration.busy : t.migration.action}
                            </button>
                            <button
                              type="button"
                              className="onboarding-btn-secondary"
                              disabled={importBusy}
                              onClick={cancelImport}
                            >
                              {t.migration.cancel}
                            </button>
                          </div>
                        </>
                      )}
                      {importStatus && (
                        <p
                          role="status"
                          data-error={
                            importStatus === t.migration.failure ||
                            importStatus === t.migration.emptySelection
                          }
                        >
                          {importStatus}
                        </p>
                      )}
                    </section>
                  )}
                  <fieldset className="onboarding-model-fields">
                    <div className="onboarding-chips" role="group" aria-label={t.model.providers}>
                      {PROVIDERS.map((option) => (
                        <button
                          key={option}
                          type="button"
                          className="onboarding-choice"
                          aria-pressed={provider === option}
                          onClick={() => chooseProvider(option)}
                        >
                          {t.model.providerNames[option]}
                        </button>
                      ))}
                    </div>
                    {provider === 'openai' && (
                      <div className="onboarding-chips" role="group" aria-label={t.model.presets}>
                        {QUICK_PRESETS.map((preset) => (
                          <button
                            key={preset.url}
                            type="button"
                            className="onboarding-choice"
                            aria-pressed={baseUrl === preset.url}
                            onClick={() => {
                              invalidateConnection();
                              setBaseUrl(preset.url);
                              setModelId(preset.model);
                            }}
                          >
                            {preset[lang]}
                          </button>
                        ))}
                      </div>
                    )}
                    {isPreview ? (
                      <p className="onboarding-status">{t.model.preview}</p>
                    ) : (
                      <div className="onboarding-field">
                        <label htmlFor="onboarding-model-key">{t.model.key}</label>
                        <input
                          id="onboarding-model-key"
                          aria-describedby="onboarding-model-recipient"
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          disabled={!recipient}
                          value={apiKey}
                          onChange={(event) => {
                            invalidateConnection();
                            setApiKey(event.target.value);
                          }}
                        />
                        <span
                          className="onboarding-status"
                          id="onboarding-model-recipient"
                          data-error={!recipient}
                        >
                          {recipient ? t.model.recipient(recipient.origin) : t.model.invalidUrl}
                        </span>
                      </div>
                    )}
                    {showInlineModel && modelField}
                    {candidates.length > 0 && (
                      <div
                        className="onboarding-candidates"
                        role="group"
                        aria-label={t.model.candidates}
                      >
                        <p className="onboarding-status">{t.model.candidatesHint}</p>
                        {candidates.map((candidate) => (
                          <button
                            key={candidate.id}
                            type="button"
                            className="onboarding-choice onboarding-candidate"
                            aria-pressed={chosenModel === candidate.id}
                            onClick={() => {
                              // Keep the list and any already saved key. A pending probe
                              // belongs to the previous choice and cannot advance this step.
                              invalidateDiagnosis();
                              setModelId('');
                              setChosenModel(candidate.id);
                              setNoticeAcknowledged(false);
                            }}
                          >
                            <span className="onboarding-choice-title">
                              {candidate.name || candidate.id}
                            </span>
                            <span className="onboarding-choice-detail">{candidate.id}</span>
                          </button>
                        ))}
                        <p className="onboarding-status">
                          {t.model.summary(
                            selectedPreset?.[lang] ?? t.model.providerNames[provider],
                            recipient?.origin ?? '',
                            chosenModel || modelId.trim() || '—'
                          )}
                        </p>
                        <p className="onboarding-status">{t.model.costReminder}</p>
                        <p className="onboarding-status">
                          {t.model.dataReminder(recipient?.origin ?? '')}
                        </p>
                        {chosenWarning && (
                          <div className="onboarding-notice" role="note">
                            <p>{chosenWarning}</p>
                            <label className="onboarding-check">
                              <input
                                type="checkbox"
                                className="onboarding-check-input"
                                checked={noticeAcknowledged}
                                onChange={(event) => {
                                  invalidateDiagnosis();
                                  setNoticeAcknowledged(event.target.checked);
                                }}
                              />
                              <span className="onboarding-check-box" aria-hidden="true">
                                {noticeAcknowledged && <Check size={12} strokeWidth={1.75} />}
                              </span>
                              <span>{t.model.acknowledge}</span>
                            </label>
                          </div>
                        )}
                      </div>
                    )}
                    <details
                      className="onboarding-disclosure"
                      open={advanced}
                      onToggle={(event) => setAdvanced(event.currentTarget.open)}
                    >
                      <summary>{t.model.advanced}</summary>
                      <div className="onboarding-disclosure-body">
                        <label className="onboarding-field">
                          {t.model.baseUrl}
                          <input
                            type="url"
                            aria-invalid={!recipient}
                            placeholder="https://"
                            spellCheck={false}
                            value={baseUrl}
                            onChange={(event) => {
                              invalidateConnection();
                              setBaseUrl(event.target.value);
                            }}
                          />
                        </label>
                        {!showInlineModel && modelField}
                        {!isPreview && (
                          <button
                            type="button"
                            className="onboarding-choice"
                            disabled={modelBusy}
                            onClick={() => void handleModelAction('test')}
                          >
                            {t.model.test}
                          </button>
                        )}
                      </div>
                    </details>
                  </fieldset>
                  {modelStatus && (
                    <p
                      className="onboarding-status"
                      role="status"
                      data-error={modelStatus !== t.model.testPassed}
                    >
                      {modelStatus}
                    </p>
                  )}
                </>
              )}

              {step === 2 && (
                <>
                  <h1 id="onboarding-title">{t.launch.title}</h1>
                  {connectedModel && (
                    <p className="onboarding-status break-all">
                      {t.model.summary(
                        connectedModel.providerName ??
                          t.model.providerNames[connectedModel.provider],
                        connectedModel.endpoint?.origin ?? recipient?.origin ?? '',
                        connectedModel.model
                      )}
                    </p>
                  )}
                  <div className="onboarding-spaces" role="group" aria-label={t.launch.spaces}>
                    {SPACES.map((option) => (
                      <button
                        key={option}
                        type="button"
                        className="onboarding-choice onboarding-space"
                        aria-pressed={space === option}
                        disabled={finishBusy}
                        onClick={() => setSpace(option)}
                      >
                        <SpacePreview space={option} />
                        <span className="onboarding-choice-title">{t.launch[option].name}</span>
                        <span className="onboarding-choice-detail">{t.launch[option].detail}</span>
                      </button>
                    ))}
                  </div>
                  <section
                    className="onboarding-routines"
                    aria-labelledby="onboarding-routines-title"
                  >
                    <h2 id="onboarding-routines-title">{t.launch.routines}</h2>
                    {oriaStarterRoutines.map((routine) => {
                      const selected = routineId === routine.id;
                      return (
                        <button
                          key={routine.id}
                          type="button"
                          className="onboarding-choice onboarding-routine"
                          aria-pressed={selected}
                          disabled={finishBusy}
                          onClick={() => setRoutineId(selected ? null : routine.id)}
                        >
                          <CalendarClock size={18} aria-hidden="true" />
                          <span>
                            <span className="onboarding-choice-title">
                              {lang === 'zh' ? routine.zhTitle : routine.enTitle}
                            </span>
                            <span className="onboarding-choice-detail">
                              {lang === 'zh' ? routine.zhDesc : routine.enDesc}
                            </span>
                            {/* Selecting a routine only prefills a draft; nothing is enabled.
                                Clicking the selected routine again cancels it. */}
                            {selected && (
                              <span className="onboarding-choice-detail" data-routine-draft>
                                {t.launch.routineDraftOnly}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </section>
                  <label className="onboarding-dream">
                    <Moon size={18} aria-hidden="true" />
                    <span>
                      <span id="onboarding-dream-name" className="onboarding-choice-title">
                        {t.launch.dream}
                      </span>
                      <span id="onboarding-dream-description" className="onboarding-choice-detail">
                        {canDream ? t.launch.dreamDescription : t.launch.dreamUnavailable}
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-labelledby="onboarding-dream-name"
                      aria-describedby="onboarding-dream-description"
                      checked={canDream && dream}
                      disabled={!canDream || finishBusy}
                      onChange={(event) => setDream(event.target.checked)}
                    />
                  </label>
                  {finishFailure && (
                    <p className="onboarding-status" role="alert">
                      {finishFailure === 'model'
                        ? t.launch.modelSaveFailed
                        : t.launch.initializationFailed}
                    </p>
                  )}
                  {keySavedNotice && (pendingConfirmation || finishFailure) && (
                    <p className="onboarding-status" role="status">
                      {keySavedNotice}
                    </p>
                  )}
                  {(saveKeyPrompt || pendingConfirmation) && (
                    <div className="onboarding-notice onboarding-confirm" role="alert">
                      <p className="onboarding-choice-title">
                        {saveKeyPrompt ? t.model.saveKeyTitle : t.model.confirmTitle}
                      </p>
                      <p>
                        {saveKeyPrompt
                          ? t.model.saveKeyCopy(saveKeyPrompt.providerLabel, saveKeyPrompt.origin)
                          : pendingConfirmation}
                      </p>
                      {saveKeyPrompt ? (
                        <p className="onboarding-choice-detail">{t.model.saveKeyPending}</p>
                      ) : (
                        <p className="onboarding-choice-detail">{t.model.confirmCancelEffect}</p>
                      )}
                      <div className="onboarding-import-actions">
                        <button
                          type="button"
                          className="onboarding-choice"
                          disabled={finishBusy}
                          onClick={() => {
                            if (saveKeyPrompt) void finish(false, false, saveKeyPrompt);
                            else void finish(false, true);
                          }}
                        >
                          {saveKeyPrompt ? t.model.saveKeyAction : t.model.confirmAction}
                        </button>
                        <button
                          type="button"
                          className="onboarding-btn-secondary"
                          disabled={finishBusy}
                          onClick={() => {
                            if (saveKeyPrompt) setSaveKeyPrompt(null);
                            else back();
                          }}
                        >
                          {saveKeyPrompt ? t.model.saveKeySkip : t.model.confirmCancel}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <footer className="onboarding-footer">
            {step === 1 && (
              <button
                type="button"
                className="onboarding-btn-secondary"
                onClick={isPreview ? openModelSettings : skipConnection}
              >
                {isPreview ? t.model.settings : t.model.skip}
              </button>
            )}
            {step === 2 && (finishFailure === 'model' || saveKeyPrompt) && (
              <button
                type="button"
                className="onboarding-btn-secondary"
                onClick={() => void finish(true)}
              >
                {lang === 'zh' ? '先进入工作台，稍后配置' : 'Enter workspace anyway'}
              </button>
            )}
            <button
              type="button"
              className="onboarding-btn-primary"
              disabled={
                (step === 1 && modelBusy) ||
                finishBusy ||
                Boolean(pendingConfirmation) ||
                Boolean(saveKeyPrompt)
              }
              onClick={() => {
                if (step === 0) setStep(1);
                else if (step === 1 && isPreview) skipConnection();
                else if (step === 1) void handleModelAction('save');
                else void finish();
              }}
            >
              {step === 0
                ? t.next
                : step === 1
                  ? isPreview
                    ? t.model.skip
                    : modelBusy
                      ? t.model.busy
                      : t.model.connect
                  : finishBusy
                    ? t.launch.busy
                    : t.launch.enter(t.launch[space].name)}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </footer>
        </div>
      </div>
    </div>
  );
}
