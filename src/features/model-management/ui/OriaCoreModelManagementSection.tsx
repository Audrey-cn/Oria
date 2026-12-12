import { KeyRound, Loader2, Plus, RefreshCw, ShieldAlert, Zap } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';

import { Button, Modal, SegmentedControl, SettingsCard, SettingsSection } from '../../../shared/ui';
import { SettingsDisclosureCard } from '../../../shared/ui/SettingsPage';
import { tLang } from '@/shared/i18n';
import { ProviderBrandGlyph } from '@/shared/ui/ProviderBrandGlyph';
import { ModelChoiceList, MODEL_CHOICE_PANEL_CLASS } from '@/shared/ui/ModelChoiceList';
import { isUnavailableCatalogStandIn } from '@/shared/lib/oria-core/modelCatalogIdentity';
import { visibleProviderModels } from '@/shared/lib/modelDiscoveryFilter';
import {
  clearModelCuration,
  readModelCuration,
  useModelCurationRevision,
} from '@/shared/lib/modelCurationPreferences';
import {
  readProfileModelSpeed,
  writeProfileModelSpeed,
} from '@/shared/lib/oria-core/profileModelSpeed';
import {
  formatProviderLibraryConfirmation,
  type Confirmation,
  type CustomProviderDraft,
  type OriaCoreModelCenterController,
  type PublicOriaCoreModelOption,
  type PublicOriaCoreModelProvider,
} from './OriaCoreModelCenterHelpers';
import { OriaCoreModelAdvancedSettings } from './OriaCoreModelAdvancedSettings';
import { OriaCoreFallbackModelsControl } from './OriaCoreFallbackModelsControl';
import { OriaCoreModelProviderCard } from './OriaCoreModelProviderCard';
import {
  AddProviderPanel,
  CustomProviderForm,
  modelSettingsErrorGuidance,
} from './OriaCoreModelProviderDialogs';
import {
  runWithConcurrency,
  sanitizeProviderTestDiagnostic,
  type ProviderTestState,
} from './OriaCoreModelProviderParts';
import { OriaCoreProfileReasoningControl } from './OriaCoreProfileReasoningControl';

export { OriaCoreFallbackModelsControl };
export { runWithConcurrency };

interface OriaCoreModelManagementSectionProps {
  controller: OriaCoreModelCenterController;
  language: 'en' | 'zh';
  labels: Record<string, string>;
  selectedProfile: string | null;
  focusedProvider?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
  hideHeader?: boolean;
  auxiliaryRoutingLink?: ReactNode;
}

export function OriaCoreModelManagementSection({
  controller,
  language,
  labels,
  selectedProfile,
  focusedProvider = null,
  onDirtyChange,
  hideHeader = false,
  auxiliaryRoutingLink,
}: OriaCoreModelManagementSectionProps) {
  const selectedProfileRef = useRef(selectedProfile);
  const routingGenerationRef = useRef(0);
  if (selectedProfileRef.current !== selectedProfile) routingGenerationRef.current += 1;
  selectedProfileRef.current = selectedProfile;
  const mountedRef = useRef(false);
  const oauthRequestGenerationRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      oauthRequestGenerationRef.current += 1;
    };
  }, []);
  const configuredProviders = useMemo(
    () => controller.catalog?.providers.filter((provider) => provider.configured) ?? [],
    [controller.catalog]
  );
  const testableProviders = useMemo(
    () => configuredProviders.filter((provider) => provider.slug !== 'moa'),
    [configuredProviders]
  );

  const knownProviders = useMemo(() => {
    const providers = new Map<string, PublicOriaCoreModelProvider>();
    for (const provider of controller.catalog?.providers ?? [])
      providers.set(provider.slug, provider);
    for (const provider of controller.availableProviders ?? []) {
      if (!providers.get(provider.slug)?.configured) providers.set(provider.slug, provider);
    }
    return [...providers.values()];
  }, [controller.catalog, controller.availableProviders]);
  const focusConfigured = focusedProvider
    ? knownProviders.find((provider) => provider.slug === focusedProvider)?.configured
    : undefined;
  const needsFocusedProviderMetadata = Boolean(
    focusedProvider && focusConfigured === undefined && controller.availableProviders === null
  );
  const loadAvailableProviders = controller.loadAvailableProviders;
  useEffect(() => {
    if (needsFocusedProviderMetadata) void loadAvailableProviders();
  }, [needsFocusedProviderMetadata, loadAvailableProviders]);
  const pending = controller.mutation.pending;
  const destructiveDisabled = controller.stale || pending;

  useModelCurationRevision();
  const [showModelPicker, setShowModelPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const [profileSpeed, setProfileSpeed] = useState(() => readProfileModelSpeed(selectedProfile));
  useEffect(() => {
    setShowModelPicker(false);
    setProfileSpeed(readProfileModelSpeed(selectedProfile));
  }, [selectedProfile]);
  useEffect(() => {
    if (!showModelPicker) return;
    const closeOutside = (event: globalThis.MouseEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setShowModelPicker(false);
    };
    document.addEventListener('mousedown', closeOutside);
    return () => document.removeEventListener('mousedown', closeOutside);
  }, [showModelPicker]);
  const [expandedSlug, setExpandedSlug] = useState<string | null>(
    focusedProvider && knownProviders.some((provider) => provider.slug === focusedProvider)
      ? focusedProvider
      : null
  );
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [connectProvider, setConnectProvider] = useState<PublicOriaCoreModelProvider | null>(null);
  const [editTarget, setEditTarget] = useState<PublicOriaCoreModelProvider | null>(null);
  const [customDraft, setCustomDraft] = useState<CustomProviderDraft | null>(null);
  const [oauthCode, setOauthCode] = useState('');
  const [localStatus, setLocalStatus] = useState('');
  const [localError, setLocalError] = useState('');
  const [testState, setTestState] = useState<Record<string, ProviderTestState>>({});
  const [testingAll, setTestingAll] = useState(false);
  const [testAllStatus, setTestAllStatus] = useState('');
  const [singleTestAnnouncement, setSingleTestAnnouncement] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const apiKeyRef = useRef<HTMLInputElement>(null);
  const destructiveTriggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousProfileAuthorityRef = useRef('');
  const previousProviderTestAuthorityRef = useRef<{
    catalog: OriaCoreModelCenterController['catalog'];
    selectedProfile: string | null;
  } | null>(null);
  const providerTestGenerationRef = useRef(0);

  useEffect(() => {
    onDirtyChange?.(Boolean(customDraft));
  }, [customDraft, onDirtyChange]);

  useEffect(
    () => () => {
      onDirtyChange?.(false);
    },
    [onDirtyChange]
  );

  useEffect(() => {
    const authorityKey = JSON.stringify([
      selectedProfile,
      controller.catalog?.profile,
      focusedProvider,
      focusConfigured,
    ]);
    if (previousProfileAuthorityRef.current === authorityKey) return;
    previousProfileAuthorityRef.current = authorityKey;
    const focusedKnown =
      focusedProvider && knownProviders.some((provider) => provider.slug === focusedProvider)
        ? focusedProvider
        : null;
    const focusedConnection = knownProviders.find(
      (provider) => provider.slug === focusedKnown && !provider.configured
    );
    setExpandedSlug(focusedConnection ? null : focusedKnown);
    setCustomDraft(null);
    setEditTarget(null);
    setConnectProvider(focusedConnection ?? null);
    setShowAddPanel(Boolean(focusedConnection));
    setConfirmation(null);
    setLocalStatus('');
    setLocalError('');
    setOauthCode('');
  }, [
    knownProviders,
    selectedProfile,
    controller.catalog?.profile,
    focusedProvider,
    focusConfigured,
  ]);

  useEffect(() => {
    const previousAuthority = previousProviderTestAuthorityRef.current;
    if (
      previousAuthority?.catalog === controller.catalog &&
      previousAuthority.selectedProfile === selectedProfile
    ) {
      return;
    }
    previousProviderTestAuthorityRef.current = { catalog: controller.catalog, selectedProfile };
    const profileChanged = previousAuthority?.selectedProfile !== selectedProfile;
    providerTestGenerationRef.current += 1;
    if (profileChanged) {
      // Switching Profiles is a wholly different authority: discard the old
      // receipts so no stale dot leaks across Profiles.
      setTestState({});
      setTestingAll(false);
      setTestAllStatus('');
      setSingleTestAnnouncement('');
      return;
    }
    // A same-Profile refresh (e.g. after saving a key or updating config) must
    // not wipe the live-health dots. Keep results for providers still present,
    // only dropping those that no longer exist. The generation bump above still
    // cancels abandoned in-flight batch work; per-provider auto-tests fired right
    // after a save opt out of that guard and land their receipt.
    const slugs = new Set((controller.catalog?.providers ?? []).map((provider) => provider.slug));
    setTestState((state) => {
      const keep: Record<string, ProviderTestState> = {};
      for (const [slug, value] of Object.entries(state)) {
        if (slugs.has(slug) && value.phase === 'done') keep[slug] = value;
      }
      return keep;
    });
    setTestingAll(false);
    setTestAllStatus('');
    setSingleTestAnnouncement('');
  }, [controller.catalog, selectedProfile]);

  useEffect(() => {
    setExpandedSlug((current) =>
      knownProviders.some((provider) => provider.slug === current) ? current : null
    );
  }, [knownProviders]);

  const closeConfirmation = useCallback(() => {
    setConfirmation(null);
    destructiveTriggerRef.current?.focus();
  }, []);

  const rememberDestructiveTrigger = useCallback((event?: MouseEvent<HTMLButtonElement>) => {
    if (event?.currentTarget) destructiveTriggerRef.current = event.currentTarget;
  }, []);

  const handleDialogKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeConfirmation();
      }
    },
    [closeConfirmation]
  );

  useEffect(() => {
    if (!confirmation) return;
    if (typeof dialogRef.current?.querySelectorAll !== 'function') return;
    const actions = Array.from(
      dialogRef.current.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
    );
    actions.at(-1)?.focus();
  }, [confirmation]);

  const selectProvider = useCallback((provider: PublicOriaCoreModelProvider) => {
    oauthRequestGenerationRef.current += 1;
    setExpandedSlug((current) => (current === provider.slug ? null : provider.slug));
    setCustomDraft(null);
    setConnectProvider(null);
    setShowAddPanel(false);
  }, []);

  const setDefaultModel = useCallback(
    async (provider: PublicOriaCoreModelProvider, model: PublicOriaCoreModelOption) => {
      const generation = routingGenerationRef.current;
      const ownsRouting = () => mountedRef.current && generation === routingGenerationRef.current;
      setLocalError('');
      try {
        const result = await controller.setModel({
          provider: provider.slug,
          model: model.model,
          scope: 'profile',
        });
        if (!ownsRouting()) return;
        if (result.confirmationRequired) {
          setConfirmation({
            kind: 'expensive',
            model,
          });
        } else {
          setShowModelPicker(false);
        }
      } catch (cause) {
        if (ownsRouting()) setLocalError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [controller]
  );

  const runProviderTest = useCallback(
    async (
      provider: PublicOriaCoreModelProvider,
      generation = providerTestGenerationRef.current,
      announce = true,
      force = false
    ) => {
      if (
        (destructiveDisabled && !force) ||
        (!force && providerTestGenerationRef.current !== generation)
      )
        return false;
      setLocalError('');
      setTestState((current) => ({ ...current, [provider.slug]: { phase: 'testing' } }));
      if (announce) {
        setSingleTestAnnouncement(
          `${provider.name} (${provider.slug}): ${tLang(
            language,
            'oriaCoreModelCenter.providerHealthTesting'
          )}`
        );
      }
      try {
        const result = await controller.testModelProvider({ provider: provider.slug });
        const ok = result.ok && result.reachable && result.authenticated;
        if (!force && providerTestGenerationRef.current !== generation) return false;
        setTestState((current) => ({
          ...current,
          [provider.slug]: {
            phase: 'done',
            ok,
            reachable: result.reachable,
            authenticated: result.authenticated,
            message: sanitizeProviderTestDiagnostic(result.message),
          },
        }));
        if (announce) {
          setSingleTestAnnouncement(
            `${provider.name} (${provider.slug}): ${tLang(
              language,
              !result.reachable
                ? 'oriaCoreModelCenter.providerHealthUnreachable'
                : !result.authenticated
                  ? 'oriaCoreModelCenter.providerHealthReachableNeedAuth'
                  : 'oriaCoreModelCenter.providerHealthReachable'
            )}`
          );
        }
        return result.reachable;
      } catch (cause) {
        if (!force && providerTestGenerationRef.current !== generation) return false;
        const message = sanitizeProviderTestDiagnostic(
          cause instanceof Error ? cause.message : String(cause)
        );
        setTestState((current) => ({
          ...current,
          [provider.slug]: {
            phase: 'done',
            ok: false,
            reachable: false,
            authenticated: false,
            message,
          },
        }));
        if (announce) {
          setSingleTestAnnouncement(
            `${provider.name} (${provider.slug}): ${tLang(
              language,
              'oriaCoreModelCenter.providerHealthUnreachable'
            )}`
          );
        }
        return false;
      }
    },
    [controller, destructiveDisabled, language]
  );

  const testAllProviders = useCallback(async () => {
    if (destructiveDisabled) return;
    const generation = providerTestGenerationRef.current;
    setTestingAll(true);
    setLocalError('');
    setTestAllStatus(tLang(language, 'oriaCoreModelCenter.testingProviders'));
    try {
      const results = await runWithConcurrency(testableProviders, 2, (provider) =>
        runProviderTest(provider, generation, false)
      );
      if (providerTestGenerationRef.current !== generation) return;
      setTestAllStatus(
        tLang(language, 'oriaCoreModelCenter.testAllSummary', {
          reachable: String(results.filter(Boolean).length),
          count: String(testableProviders.length),
        })
      );
    } finally {
      if (providerTestGenerationRef.current === generation) setTestingAll(false);
    }
  }, [destructiveDisabled, language, runProviderTest, testableProviders]);

  const openAddPanel = useCallback(() => {
    setExpandedSlug(null);
    setShowAddPanel(true);
    setConnectProvider(null);
    setCustomDraft(null);
    void controller.loadAvailableProviders();
  }, [controller]);

  const beginCustomCreate = useCallback((preset?: CustomProviderDraft) => {
    if (apiKeyRef.current) apiKeyRef.current.value = '';
    setOauthCode('');
    setLocalError('');
    setLocalStatus('');
    setConnectProvider(null);
    setShowAddPanel(false);
    setCustomDraft(
      preset ?? {
        name: '',
        baseUrl: '',
        apiMode: 'auto',
        defaultModel: '',
        models: '',
        discovery: true,
      }
    );
  }, []);

  const closeEdit = useCallback(() => {
    setEditTarget(null);
    setCustomDraft(null);
  }, []);

  const closeAdd = useCallback(() => {
    oauthRequestGenerationRef.current += 1;
    setShowAddPanel(false);
    setConnectProvider(null);
    setCustomDraft(null);
  }, []);

  const beginEdit = useCallback((provider: PublicOriaCoreModelProvider) => {
    setExpandedSlug(null);
    setShowAddPanel(false);
    setConnectProvider(null);
    setLocalError('');
    setEditTarget(provider);
    setCustomDraft(
      provider.customConfig
        ? {
            provider: provider.slug,
            name: provider.name,
            baseUrl: provider.customConfig.baseUrl,
            apiMode:
              readModelCuration(provider.slug).apiMode === 'auto'
                ? 'auto'
                : provider.customConfig.apiMode,
            defaultModel: provider.customConfig.defaultModel,
            models: provider.customConfig.models.join('\n'),
            discovery: provider.customConfig.discovery,
            discovered: provider.models
              .filter(
                (model) => model.provider === provider.slug && !isUnavailableCatalogStandIn(model)
              )
              .map((model) => ({ id: model.model, featured: model.featured })),
          }
        : null
    );
  }, []);

  const startOAuth = useCallback(
    async (provider: PublicOriaCoreModelProvider) => {
      const owner = selectedProfile;
      const generation = ++oauthRequestGenerationRef.current;
      setLocalError('');
      setConnectProvider(provider);
      if (expandedSlug !== provider.slug) {
        setExpandedSlug(null);
        setShowAddPanel(true);
      }
      setCustomDraft(null);
      try {
        const started = await controller.startModelProviderAuth({ provider: provider.slug });
        if (
          !mountedRef.current ||
          selectedProfileRef.current !== owner ||
          oauthRequestGenerationRef.current !== generation ||
          !controller.isModelProviderAuthAttemptCurrent({
            provider: provider.slug,
            attemptId: started.attemptId,
          })
        )
          return;
        await window.electronAPI.openExternalUrl?.(started.authorizationUrl);
      } catch (cause) {
        if (
          mountedRef.current &&
          selectedProfileRef.current === owner &&
          oauthRequestGenerationRef.current === generation
        )
          setLocalError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [controller, selectedProfile, expandedSlug]
  );

  const saveKey = useCallback(
    (provider: PublicOriaCoreModelProvider) => {
      const input = apiKeyRef.current;
      if (!input?.value) return;
      setLocalError('');
      setLocalStatus(tLang(language, 'oriaCoreModelCenter.applying'));
      void controller
        .saveModelProviderKey({
          provider: provider.slug,
          apiKey: input.value,
          clear: () => {
            input.value = '';
          },
        })
        .then(() => setLocalStatus(tLang(language, 'oriaCoreModelCenter.settingsSaved')))
        .catch((cause) => setLocalError(cause instanceof Error ? cause.message : String(cause)));
    },
    [controller, language]
  );

  const saveEditKey = useCallback(
    async (provider: PublicOriaCoreModelProvider) => {
      const input = apiKeyRef.current;
      if (!input?.value) return;
      setLocalError('');
      try {
        await controller.saveModelProviderKey({
          provider: provider.slug,
          apiKey: input.value,
          clear: () => {
            input.value = '';
          },
        });
        void runProviderTest(provider, undefined, false, true);
        closeEdit();
      } catch (cause) {
        setLocalError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [controller, runProviderTest, closeEdit]
  );

  const openDelete = useCallback(
    async (provider: PublicOriaCoreModelProvider) => {
      if (destructiveDisabled) return;
      setLocalError('');
      if (provider.userDefined) {
        try {
          const impact = await controller.preflightDeleteCustomModelProvider({
            provider: provider.slug,
          });
          setConfirmation({ kind: 'delete', provider, impact });
        } catch (cause) {
          setLocalError(cause instanceof Error ? cause.message : String(cause));
        }
      } else {
        setConfirmation({ kind: 'remove-provider', provider });
      }
    },
    [controller, destructiveDisabled]
  );

  const performConfirmation = useCallback(async () => {
    if (!confirmation) return;
    setLocalError('');
    try {
      if (confirmation.kind === 'clear-key' || confirmation.kind === 'remove-provider') {
        await controller.disconnectModelProvider({ provider: confirmation.provider.slug });
        setLocalStatus(tLang(language, 'oriaCoreModelCenter.settingsSaved'));
      } else if (confirmation.kind === 'delete') {
        await controller.deleteCustomModelProvider({
          provider: confirmation.provider.slug,
          revision: confirmation.impact.revision,
          confirm: true,
        });
        clearModelCuration(confirmation.provider.slug);
        setLocalStatus(tLang(language, 'oriaCoreModelCenter.settingsSaved'));
      } else if (confirmation.kind === 'expensive') {
        await controller.setModel({
          provider: confirmation.model.provider,
          model: confirmation.model.model,
          scope: 'profile',
          confirmExpensiveModel: true,
        });
        setShowModelPicker(false);
      }
      closeConfirmation();
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [closeConfirmation, confirmation, controller, language]);

  const currentIdentity = controller.catalog?.current ?? null;
  const currentProvider = configuredProviders.find(
    (provider) => provider.slug === currentIdentity?.provider
  );
  const currentModel = currentProvider
    ? visibleProviderModels(currentProvider, readModelCuration(currentProvider.slug).enabled).find(
        (model) => model.model === currentIdentity?.model
      )
    : undefined;
  const activeProviderName = currentProvider?.name ?? currentIdentity?.provider;
  const speedLabelId = useId();
  const zh = language === 'zh';

  const confirmationText = confirmation
    ? confirmation.kind === 'expensive'
      ? tLang(language, 'oriaCoreModelCenter.confirmExpensive')
      : formatProviderLibraryConfirmation(confirmation, language)
    : '';

  return (
    <SettingsSection
      data-oria-core-model-center
      data-settings-editor="models"
      className="min-w-0 gap-[var(--settings-section-gap)]"
      aria-label={tLang(language, 'oriaCoreModelCenter.title')}
      title={hideHeader ? undefined : language === 'zh' ? '模型与 Bot' : 'Models & Bots'}
      subtitle={hideHeader ? undefined : labels.modelsScopeHint}
    >
      <SettingsCard
        className={`overflow-visible bg-[var(--oria-surface-card)] ${showModelPicker ? 'relative z-popover' : ''}`}
      >
        <div data-model-center-default data-model-routing className="px-4 py-3">
          {controller.stale ? (
            <div
              data-model-center-stale
              role="status"
              className="mb-3 flex items-center gap-2 border-l-2 border-warning px-2 text-xs text-warning"
            >
              {tLang(language, 'oriaCoreModelCenter.staleWarning')}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void controller.refresh({ force: true })}
              >
                {zh ? '刷新' : 'Refresh'}
              </Button>
            </div>
          ) : null}
          {controller.loading && !controller.catalog ? (
            <div
              role="status"
              aria-label={zh ? '正在加载模型' : 'Loading models'}
              className="h-9 animate-pulse rounded-md bg-control"
            />
          ) : (
            <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
              <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-3">
                <ProviderBrandGlyph
                  provider={currentIdentity?.provider ?? 'custom'}
                  name={activeProviderName}
                  className="text-text-400"
                />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate font-mono text-sm font-medium text-text-100"
                    title={currentIdentity?.model}
                  >
                    {currentIdentity?.model ??
                      tLang(language, 'oriaCoreModelCenter.noDefaultModel')}
                  </p>
                  {activeProviderName ? (
                    <p className="truncate text-xs text-text-500">
                      {activeProviderName} ·{' '}
                      {currentModel && currentProvider?.available
                        ? zh
                          ? '已连接'
                          : 'Connected'
                        : zh
                          ? '不可用'
                          : 'Unavailable'}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2">
                {currentModel ? (
                  <OriaCoreProfileReasoningControl
                    model={currentModel}
                    selectedProfile={selectedProfile}
                    language={language}
                    disabled={destructiveDisabled}
                    layout="inline"
                  />
                ) : null}
                {currentModel?.supportsFast ? (
                  <fieldset
                    disabled={destructiveDisabled}
                    className="flex min-w-0 flex-wrap items-center gap-2 disabled:opacity-50"
                  >
                    <span id={speedLabelId} className="text-xs text-text-500">
                      {zh ? '速度' : 'Speed'}
                      <span className="sr-only">
                        {zh ? '（新对话默认）' : ' (default for new conversations)'}
                      </span>
                    </span>
                    <SegmentedControl
                      aria-labelledby={speedLabelId}
                      size="sm"
                      value={profileSpeed ? 'fast' : 'smart'}
                      options={[
                        { value: 'fast', label: zh ? '更高效' : 'Faster' },
                        { value: 'smart', label: zh ? '更智能' : 'Smarter' },
                      ]}
                      onChange={(value) => {
                        if (destructiveDisabled) return;
                        const fast = value === 'fast';
                        try {
                          writeProfileModelSpeed(selectedProfile, fast);
                          setProfileSpeed(fast);
                        } catch (cause) {
                          setLocalError(cause instanceof Error ? cause.message : String(cause));
                        }
                      }}
                    />
                  </fieldset>
                ) : null}
                <div ref={pickerRef} className="relative">
                  <Button
                    data-model-center-change-model
                    variant="secondary"
                    size="sm"
                    aria-haspopup="menu"
                    aria-expanded={showModelPicker}
                    disabled={destructiveDisabled || controller.loading || !controller.catalog}
                    onClick={() => setShowModelPicker((open) => !open)}
                  >
                    {zh ? '更改' : 'Change'}
                  </Button>
                  {showModelPicker ? (
                    <div
                      role="menu"
                      aria-label={zh ? '主模型' : 'Main model'}
                      className={`absolute right-0 top-full z-popover mt-1 ${MODEL_CHOICE_PANEL_CLASS}`}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.stopPropagation();
                          setShowModelPicker(false);
                          pickerRef.current?.querySelector('button')?.focus();
                        }
                      }}
                    >
                      <ModelChoiceList
                        providers={configuredProviders}
                        current={currentIdentity}
                        language={language}
                        disabled={destructiveDisabled}
                        onSelect={(model) => {
                          const provider = configuredProviders.find(
                            ({ slug }) => slug === model.provider
                          );
                          if (provider) void setDefaultModel(provider, model);
                        }}
                      />
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          )}
        </div>
      </SettingsCard>

      <div data-settings-editor-pane="providers" className="min-w-0">
        <SettingsCard className="bg-[var(--oria-surface-card)] p-4 sm:p-5">
          <div data-model-provider-surface className="@container">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-text-400">
                {zh ? '已接入服务商' : 'Configured providers'}
              </span>
              {configuredProviders.length > 0 && (
                <Button
                  data-model-center-add-provider
                  variant="ghost"
                  size="sm"
                  disabled={destructiveDisabled}
                  onClick={openAddPanel}
                >
                  <Plus size={13} />
                  {tLang(language, 'oriaCoreModelCenter.addProvider')}
                </Button>
              )}
            </div>
            {showAddPanel || (customDraft && !editTarget) ? (
              <Modal
                isOpen
                onClose={closeAdd}
                title={tLang(language, 'oriaCoreModelCenter.addProvider')}
                size="md"
              >
                {customDraft && !editTarget ? (
                  <CustomProviderForm
                    controller={controller}
                    selectedProfile={selectedProfile}
                    language={language}
                    draft={customDraft}
                    setDraft={setCustomDraft}
                    pending={pending}
                    stale={controller.stale}
                    setLocalStatus={setLocalStatus}
                    setLocalError={setLocalError}
                    onCancel={closeAdd}
                  />
                ) : (
                  <AddProviderPanel
                    controller={controller}
                    selectedProfile={selectedProfile}
                    language={language}
                    availableProviders={knownProviders.filter((provider) => !provider.configured)}
                    connectProvider={connectProvider}
                    setConnectProvider={setConnectProvider}
                    apiKeyRef={apiKeyRef}
                    oauthCode={oauthCode}
                    setOauthCode={setOauthCode}
                    pending={pending}
                    onSaveKey={saveKey}
                    onStartOAuth={startOAuth}
                    onBeginCustomCreate={beginCustomCreate}
                    setLocalError={setLocalError}
                  />
                )}
              </Modal>
            ) : null}

            <div className="mt-4 space-y-2">
              {configuredProviders.map((provider) => (
                <OriaCoreModelProviderCard
                  key={provider.slug}
                  provider={provider}
                  expanded={expandedSlug === provider.slug}
                  test={testState[provider.slug]}
                  language={language}
                  controller={controller}
                  selectedProfile={selectedProfile}
                  destructiveDisabled={destructiveDisabled}
                  apiKeyRef={apiKeyRef}
                  oauthCode={oauthCode}
                  setOauthCode={setOauthCode}
                  onSelect={selectProvider}
                  onTest={(target) => void runProviderTest(target)}
                  onEdit={beginEdit}
                  onDelete={(target, event) => {
                    rememberDestructiveTrigger(event);
                    void openDelete(target);
                  }}
                  onSaveKey={saveKey}
                  onStartOAuth={startOAuth}
                  setLocalError={setLocalError}
                />
              ))}
              {configuredProviders.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <Button
                    data-model-center-add-provider
                    size="sm"
                    disabled={destructiveDisabled}
                    onClick={openAddPanel}
                  >
                    <Plus size={13} />
                    {zh ? '接入模型' : 'Connect a model'}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        </SettingsCard>
      </div>
      <div className="space-y-2.5 text-xs text-text-400">
        {auxiliaryRoutingLink === undefined ? (
          <OriaCoreModelAdvancedSettings
            controller={controller}
            language={language}
            selectedProfile={selectedProfile}
          />
        ) : (
          <SettingsCard className="flex min-h-14 flex-wrap items-center justify-between gap-3 bg-[var(--oria-surface-card)] px-4 py-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-text-200">
                {zh ? '辅助任务与多引擎路由' : 'Auxiliary & multi-engine routing'}
              </div>
              <p className="mt-0.5 text-[11px] text-text-500">
                {zh
                  ? '在「执行与路由」中统一管理辅助模型与本机 CLI 分工。'
                  : 'Manage auxiliary tasks and local CLI routing in Execution & Routing.'}
              </p>
            </div>
            {auxiliaryRoutingLink}
          </SettingsCard>
        )}

        <SettingsDisclosureCard
          cardClassName="bg-[var(--oria-surface-card)]"
          heading={zh ? '备用模型（自动故障转移）' : 'Fallback models (auto-failover)'}
          description={
            zh
              ? '主模型不可用、超时或触发限流时，按顺序自动切换。'
              : 'Automatically switches in order when the primary model fails or rate-limits.'
          }
        >
          <OriaCoreFallbackModelsControl
            key={selectedProfile ?? '__main__'}
            selectedProfile={selectedProfile}
            providers={configuredProviders}
            language={language}
            disabled={destructiveDisabled || controller.loading}
          />
        </SettingsDisclosureCard>

        <SettingsDisclosureCard
          cardClassName="bg-[var(--oria-surface-card)]"
          detailsProps={{ 'data-model-center-diagnostics': true }}
          heading={zh ? '诊断与目录维护' : 'Diagnostics & catalog'}
          description={
            zh
              ? '一键检测已接入服务商连通性，或强制刷新模型目录。'
              : 'Test provider connectivity or refresh the model catalog.'
          }
          contentClassName="space-y-3"
        >
          <div className="flex flex-wrap gap-2">
            <Button
              data-model-center-test-all
              variant="secondary"
              size="sm"
              loading={testingAll || controller.loading}
              disabled={destructiveDisabled || testingAll || !testableProviders.length}
              onClick={() => void testAllProviders()}
            >
              <Zap size={13} />
              {tLang(language, 'oriaCoreModelCenter.testAll')}
            </Button>
            <Button
              data-model-center-test-default
              variant="secondary"
              size="sm"
              loading={
                currentProvider ? testState[currentProvider.slug]?.phase === 'testing' : false
              }
              disabled={destructiveDisabled || !currentProvider || currentProvider.slug === 'moa'}
              onClick={() => currentProvider && void runProviderTest(currentProvider)}
            >
              <Zap size={13} />
              {tLang(language, 'oriaCoreModelCenter.testConnection')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={pending || controller.loading}
              onClick={() => void controller.refresh({ force: true })}
            >
              <RefreshCw size={13} />
              {zh ? '刷新目录' : 'Refresh catalog'}
            </Button>
          </div>
          {configuredProviders.some((provider) => {
            const quarantined = readModelCuration(provider.slug).quarantined ?? [];
            return Boolean(provider.customConfig || provider.warning || quarantined.length);
          }) ? (
            <div className="space-y-1.5 border-t border-[var(--oria-border-hairline)] pt-2.5 text-[11px]">
              {configuredProviders.map((provider) => {
                const quarantined = readModelCuration(provider.slug).quarantined ?? [];
                const config = provider.customConfig;
                if (!config && !provider.warning && !quarantined.length) return null;
                return (
                  <div key={provider.slug} className="space-y-0.5">
                    <p className="text-text-300">
                      {provider.name}
                      {config ? ` · ${config.apiMode}` : ''}
                    </p>
                    {config ? <p className="break-all text-text-500">{config.baseUrl}</p> : null}
                    {provider.warning ? <p className="text-warning">{provider.warning}</p> : null}
                    {quarantined.length ? (
                      <p className="text-warning">
                        {zh ? '已隔离异常项' : 'Quarantined'} · {quarantined.join(', ')}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
          {controller.mutation.refreshError ? (
            <p className="text-danger">{controller.mutation.refreshError}</p>
          ) : null}
        </SettingsDisclosureCard>
      </div>

      <div
        data-model-provider-live-announcement
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {singleTestAnnouncement}
      </div>
      <div
        data-model-center-live-status
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="col-span-full min-h-4 text-xs text-text-400"
      >
        {controller.loading ? (
          <span className="inline-flex items-center gap-1.5">
            <Loader2 size={12} className="animate-spin" />
            {tLang(language, 'oriaCoreModelCenter.loading')}
          </span>
        ) : (
          localStatus ||
          testAllStatus ||
          (pending ? tLang(language, 'oriaCoreModelCenter.applying') : '')
        )}
      </div>
      <div
        data-model-center-live-error
        role={localError || controller.error || controller.mutation.error ? 'alert' : 'status'}
        aria-live="assertive"
        aria-atomic="true"
        className="col-span-full min-h-4 text-xs text-danger"
      >
        {localError || controller.mutation.error || controller.error
          ? modelSettingsErrorGuidance(
              localError || controller.mutation.error || controller.error,
              language
            )
          : ''}
      </div>

      {editTarget ? (
        <Modal
          isOpen
          onClose={closeEdit}
          title={`${tLang(language, 'oriaCoreModelCenter.edit')} — ${editTarget.name}`}
          size="md"
        >
          {editTarget.customConfig && customDraft ? (
            <CustomProviderForm
              controller={controller}
              selectedProfile={selectedProfile}
              language={language}
              draft={customDraft}
              setDraft={setCustomDraft}
              pending={pending}
              stale={controller.stale}
              setLocalStatus={setLocalStatus}
              setLocalError={setLocalError}
              onSaved={() => {
                void runProviderTest(editTarget, undefined, false, true);
                closeEdit();
              }}
              onCancel={closeEdit}
            />
          ) : editTarget.authKind === 'api_key' ? (
            <div className="space-y-3">
              <p className="text-xs leading-5 text-text-300">
                {tLang(language, 'oriaCoreModelCenter.replaceKeyHint')}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  key={`edit-key:${editTarget.slug}`}
                  ref={apiKeyRef}
                  data-model-center-replace-key-input
                  type="password"
                  autoComplete="off"
                  placeholder={tLang(language, 'oriaCoreModelCenter.apiKey')}
                  className="h-8 min-w-0 flex-1 rounded-md border border-border bg-control px-3 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                />
                <Button
                  data-model-center-replace-key-save
                  variant="secondary"
                  size="sm"
                  disabled={controller.stale || pending}
                  onClick={() => void saveEditKey(editTarget)}
                >
                  <KeyRound size={13} />
                  {tLang(language, 'oriaCoreModelCenter.saveConnection')}
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-text-400">
              {tLang(language, 'oriaCoreModelCenter.editUnavailable')}
            </p>
          )}
        </Modal>
      ) : null}

      {confirmation ? (
        <div className="fixed inset-0 z-modal flex items-center justify-center scrim-modal">
          <div
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="oria-core-model-confirmation-title"
            aria-describedby="oria-core-model-confirmation-description"
            onKeyDown={handleDialogKeyDown}
            className="w-[min(440px,calc(100vw-32px))] rounded-[10px] bg-panel-elevated p-4 shadow-modal"
          >
            <div className="flex items-start gap-3">
              <ShieldAlert size={18} className="mt-0.5 shrink-0 text-warning" />
              <div>
                <h3
                  id="oria-core-model-confirmation-title"
                  className="text-sm font-medium text-text-100"
                >
                  {confirmation.kind === 'delete' || confirmation.kind === 'remove-provider'
                    ? tLang(language, 'oriaCoreModelCenter.confirmDeleteProvider')
                    : tLang(language, 'oriaCoreModelCenter.confirmCost')}
                </h3>
                <p
                  id="oria-core-model-confirmation-description"
                  className="mt-2 text-xs leading-5 text-text-300"
                >
                  {confirmationText}
                </p>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                data-model-center-dialog-cancel
                onClick={closeConfirmation}
              >
                {tLang(language, 'oriaCoreModelCenter.cancel')}
              </Button>
              <Button
                autoFocus
                data-model-center-confirm-delete={
                  confirmation.kind === 'delete' || confirmation.kind === 'remove-provider'
                    ? true
                    : undefined
                }
                data-model-center-confirm-action
                variant={
                  confirmation.kind === 'delete' || confirmation.kind === 'remove-provider'
                    ? 'danger'
                    : 'primary'
                }
                size="sm"
                loading={pending}
                onClick={() => void performConfirmation()}
              >
                {tLang(language, 'oriaCoreModelCenter.confirm')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}
