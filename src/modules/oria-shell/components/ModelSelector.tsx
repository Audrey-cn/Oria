import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { ChevronDown, Loader2, Settings } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { sanitizeBrandDisplayText } from '../../../shared/brand';
import { ProviderBrandGlyph } from '@/shared/ui/ProviderBrandGlyph';
import { ModelChoiceList, MODEL_CHOICE_PANEL_CLASS } from '@/shared/ui/ModelChoiceList';
import { visibleProviderModels } from '@/shared/lib/modelDiscoveryFilter';
import { readModelCuration, useModelCurationRevision } from '@/shared/lib/modelCurationPreferences';
import { tLang } from '../../../shared/i18n';
import type { OriaCoreModelCatalogController } from '../hooks/useOriaCoreModelCatalog';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import {
  isUnavailableCatalogStandIn,
  type OriaCoreModelIdentity,
  type OriaCoreModelOption,
} from '../model/oriaCoreModelCatalog';
import {
  getReasoningEffortRejectionRevision,
  isReasoningEffortRejection,
  mapReasoningIntent,
  markReasoningEffortRejected,
  reasoningIntentFromEffort,
  reasoningOptions,
  resolveReasoningCapability,
  subscribeReasoningEffortRejections,
  type OriaCoreReasoningIntent,
} from '../model/reasoningCapability';

type SelectionScope = 'session' | 'once';

interface PendingExpensiveSelection {
  identity: OriaCoreModelIdentity;
  scope: SelectionScope;
}

type ReasoningEffort = NonNullable<OriaCoreModelOption['reasoningEfforts']>[number];

export interface OriaCoreModelCapabilitySelection {
  fast: boolean;
  reasoningEffort: ReasoningEffort | null;
  /** Retained while binary/fixed routes collapse the exact effort. */
  reasoningIntent?: OriaCoreReasoningIntent;
}

/** Oria 产品默认（重置为默认设置的目标）；OriaCoreChatShell 同源导入。 */
export const DEFAULT_ORIA_CORE_MODEL_CAPABILITY_SELECTION: OriaCoreModelCapabilitySelection = {
  fast: false,
  reasoningEffort: null,
};

function OptionPill({
  selected,
  disabled,
  children,
  ...rest
}: {
  selected: boolean;
  disabled?: boolean;
  children: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      className={`h-7 rounded-md px-2 text-[11px] ${
        selected
          ? 'bg-control-active text-text-100'
          : 'bg-control text-text-300 hover:bg-control-hover'
      } disabled:cursor-not-allowed disabled:opacity-50`}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface ModelSelectorProps {
  controller: OriaCoreModelCatalogController;
  profile: string | null;
  sessionId: string | null;
  language: 'en' | 'zh';
  busy: boolean;
  hasMessages?: boolean;
  draftModel?: OriaCoreModelIdentity | null;
  capabilitySelection: OriaCoreModelCapabilitySelection;
  onDraftModelChange(identity: OriaCoreModelIdentity): void;
  onCapabilitySelectionChange(selection: OriaCoreModelCapabilitySelection): void;
  onManageModels(input: { profile: string | null; provider: string | null }): void;
  onRunDiagnostics(): void;
  className?: string;
}

export function oriaCoreModelIdentityKey(identity: OriaCoreModelIdentity): string {
  return `${identity.provider}\u0000${identity.model}`;
}

function sameIdentity(
  left: OriaCoreModelIdentity | null | undefined,
  right: OriaCoreModelIdentity
): boolean {
  return left?.provider === right.provider && left.model === right.model;
}

export function ModelSelector({
  controller,
  profile,
  sessionId,
  language,
  busy,
  draftModel = null,
  capabilitySelection,
  onDraftModelChange,
  onCapabilitySelectionChange,
  onManageModels,
  className = '',
}: ModelSelectorProps) {
  const copy =
    language === 'zh'
      ? {
          model: '模型',
          // advanced options — always visible, no toggle label

          // modelPicker.workPower.keyboardControl.ariaLabel（强度分组名）
          power: '强度',
          // modelPicker.power.*
          faster: '更高效',
          smarter: '更智能',
          // modelPicker.work.reasoning.*（档位名）
          // intelligenceDropdown.effort.rowLabel/title（推理分组标签，C2-12 值采用）
          reasoning: '推理强度',
          // intelligenceDropdown.tooltip（触发器 title，C2-12 值采用）

          manage: '管理模型…',
          unavailable: '模型列表不可用',
          // D-4 Oria 自有：缺失目录身份 stand-in 的不可用状态（不复用“需要连接/列表不可用”）
          unavailableInCatalog: '当前目录中不可用',
          retry: '重试',
          stale: '模型列表已过期；请重试后再切换。',
          confirm: '仍要使用',
          cancel: '取消',
        }
      : {
          model: 'Model',
          // advanced options — always visible, no toggle label

          power: 'Power',
          faster: 'Faster',
          smarter: 'Smarter',
          // intelligenceDropdown.effort.rowLabel/title（推理分组标签，C2-12 值采用）
          reasoning: 'Effort',
          // intelligenceDropdown.tooltip（触发器 title，C2-12 值采用）

          manage: 'Manage models…',
          unavailable: 'Model inventory unavailable',
          // D-4 Oria 自有：缺失目录身份 stand-in 的不可用状态
          unavailableInCatalog: 'Unavailable in the current catalog',
          retry: 'Retry',
          stale: 'Model inventory is stale. Retry before switching.',
          confirm: 'Use anyway',
          cancel: 'Cancel',
        };
  const [isOpen, setIsOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [deferredSelection, setDeferredSelection] = useState<{
    identity: OriaCoreModelIdentity;
    catalogVersion: string;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<PendingExpensiveSelection | null>(null);
  const [eventSelection, setEventSelection] = useState<{
    identity: OriaCoreModelIdentity | null;
    catalogVersion: string;
  } | null>(null);
  const [pendingReasoning, setPendingReasoning] = useState<{
    model: OriaCoreModelOption;
    effort: ReasoningEffort;
    authorityKey: string;
    generation: number;
  } | null>(null);
  useSyncExternalStore(
    subscribeReasoningEffortRejections,
    getReasoningEffortRejectionRevision,
    getReasoningEffortRejectionRevision
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const operationGenerationRef = useRef(0);
  const committedOperationGenerationRef = useRef<number | null>(null);
  const modelIntentGenerationRef = useRef(0);
  const latestModelIntentRef = useRef<{
    identity: OriaCoreModelIdentity;
    confirming: boolean;
  } | null>(null);
  const confirmationTokenRef = useRef<string | null>(null);
  const capabilityGenerationRef = useRef({ fast: 0, reasoning: 0 });
  const capabilitySelectionRef = useRef(capabilitySelection);
  capabilitySelectionRef.current = capabilitySelection;
  const previousBusyRef = useRef({ authorityKey: '', busy });
  const authorityKey = JSON.stringify([profile, sessionId]);
  const authorityKeyRef = useRef(authorityKey);
  authorityKeyRef.current = authorityKey;
  const previousAuthorityKeyRef = useRef('');
  const committedCatalog = controller.catalog?.profile === profile ? controller.catalog : null;

  const configuredProviders = useMemo(
    () => committedCatalog?.providers.filter((provider) => provider.configured) ?? [],
    [committedCatalog]
  );
  const catalogIdentity = eventSelection
    ? eventSelection.identity
    : committedCatalog
      ? (committedCatalog.deferred ?? committedCatalog.sessionCurrent ?? committedCatalog.current)
      : null;
  const selectedIdentity = draftModel ?? deferredSelection?.identity ?? catalogIdentity;
  useModelCurationRevision();
  const selectedProvider = committedCatalog?.providers.find(
    (provider) => provider.slug === selectedIdentity?.provider
  );
  const selectedModel = selectedProvider?.configured
    ? visibleProviderModels(
        selectedProvider,
        readModelCuration(selectedProvider.slug).enabled
      ).find((model) => model.model === selectedIdentity?.model)
    : undefined;
  const reasoningCapability = resolveReasoningCapability(selectedModel);
  const effortOptions = reasoningOptions(reasoningCapability, language);
  const binaryThinking = reasoningCapability.kind === 'binary';
  const reasoningLabel = binaryThinking
    ? language === 'zh'
      ? '深度思考'
      : 'Thinking'
    : copy.reasoning;
  const displayLabel =
    selectedIdentity?.model ?? tLang(language, 'oriaCoreModelCenter.noDefaultModel');
  const providerName = selectedProvider?.name ?? selectedIdentity?.provider;
  const label = providerName ? `${providerName} / ${displayLabel}` : displayLabel;
  const unavailable = Boolean(selectedIdentity && !selectedModel);
  const fullLabel = unavailable ? `${label} (${copy.unavailableInCatalog})` : label;
  const retryActionRef = useRef<(() => void) | null>(null);
  const diagnosticSource =
    localError ??
    controller.mutation.error ??
    controller.error ??
    (controller.catalog && !committedCatalog
      ? language === 'zh'
        ? 'Oria Core 返回了其他代理的模型清单。'
        : 'Oria Core returned model inventory for a different Agent.'
      : null);
  const diagnostic = diagnosticSource
    ? sanitizeBrandDisplayText(formatOriaCoreComposerError(diagnosticSource, language), language)
    : null;

  useEffect(() => {
    operationGenerationRef.current += 1;
    committedOperationGenerationRef.current = null;
    modelIntentGenerationRef.current += 1;
    capabilityGenerationRef.current.fast += 1;
    capabilityGenerationRef.current.reasoning += 1;
    setIsOpen(false);
    setLocalError(null);
    retryActionRef.current = null;
    setDeferredSelection(null);
    setConfirmation(null);
    setEventSelection(null);
    latestModelIntentRef.current = null;
    confirmationTokenRef.current = null;
    setPendingReasoning(null);
    previousAuthorityKeyRef.current = authorityKey;
  }, [authorityKey]);

  useEffect(() => {
    const onEvent = window.electronAPI?.oriaCore?.onEvent;
    if (!sessionId || typeof onEvent !== 'function') return;
    let cancelled = false;
    const unsubscribe = onEvent((event) => {
      if (
        cancelled ||
        authorityKeyRef.current !== authorityKey ||
        event.type !== 'session.updated' ||
        event.session_id !== sessionId ||
        !event.payload ||
        typeof event.payload !== 'object' ||
        Array.isArray(event.payload)
      )
        return;
      const payload = event.payload as Record<string, unknown>;
      if (
        payload.operation !== 'model' ||
        !committedCatalog ||
        ('profile' in payload && payload.profile !== profile)
      )
        return;
      const pick =
        payload.payload && typeof payload.payload === 'object'
          ? (payload.payload as Record<string, unknown>)
          : {};
      // Canonical committed receipts carry model/provider with no status field.
      const committedEvent =
        payload.status === 'committed' ||
        (payload.status === undefined &&
          typeof payload.model === 'string' &&
          typeof payload.provider === 'string');
      const targetModel =
        payload.target_model ?? pick.model ?? (committedEvent ? payload.model : undefined);
      const targetProvider =
        payload.target_provider ?? pick.provider ?? (committedEvent ? payload.provider : undefined);
      const intent = latestModelIntentRef.current;
      if (
        intent &&
        (targetModel !== intent.identity.model ||
          (typeof targetProvider === 'string' && targetProvider !== intent.identity.provider))
      )
        return;
      const target =
        typeof targetModel === 'string' && typeof targetProvider === 'string'
          ? { model: targetModel, provider: targetProvider }
          : null;
      const provider = configuredProviders.find((row) => row.slug === target?.provider);
      const model = provider?.models.find((row) => row.model === target?.model);
      const confirmationRequired = payload.status === 'confirmation_required';
      if (
        confirmationRequired &&
        (!target ||
          !provider ||
          !model ||
          isUnavailableCatalogStandIn(provider) ||
          isUnavailableCatalogStandIn(model) ||
          (intent?.confirming &&
            typeof payload.confirm === 'string' &&
            payload.confirm === confirmationTokenRef.current))
      )
        return;
      if (!confirmationRequired && !committedEvent && payload.status !== 'refused') return;

      // A commit must preserve capability mapping in its later RPC response.
      // Confirmation/refusal instead supersede the optimistic result entirely.
      if (committedEvent) committedOperationGenerationRef.current = operationGenerationRef.current;
      else operationGenerationRef.current += 1;
      setDeferredSelection(null);
      const committed =
        typeof payload.committed_provider === 'string' &&
        typeof payload.committed_model === 'string'
          ? { provider: payload.committed_provider, model: payload.committed_model }
          : (committedCatalog.sessionCurrent ?? committedCatalog.current);
      setEventSelection({
        identity: committedEvent && target ? target : committed,
        catalogVersion: committedCatalog.refreshedAt,
      });
      if (confirmationRequired) {
        confirmationTokenRef.current = typeof payload.confirm === 'string' ? payload.confirm : null;
        modelIntentGenerationRef.current += 1;
        capabilityGenerationRef.current.reasoning += 1;
        setPendingReasoning(null);
        setLocalError(null);
        setConfirmation({
          identity: target!,
          scope: 'session',
        });
      } else {
        setConfirmation(null);
        if (payload.status === 'refused') {
          modelIntentGenerationRef.current += 1;
          setPendingReasoning(null);
          if (typeof payload.reason === 'string') setLocalError(payload.reason);
        }
        void controller.refresh({ force: true }).catch((cause) => {
          if (!cancelled && authorityKeyRef.current === authorityKey)
            setLocalError(cause instanceof Error ? cause.message : String(cause));
        });
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [authorityKey, sessionId, profile, committedCatalog, configuredProviders, controller]);

  useEffect(() => {
    if (
      eventSelection &&
      !confirmation &&
      committedCatalog &&
      eventSelection.catalogVersion !== committedCatalog.refreshedAt
    )
      setEventSelection(null);
  }, [eventSelection, confirmation, committedCatalog]);

  useEffect(() => {
    const previous = previousBusyRef.current;
    previousBusyRef.current = { authorityKey, busy };
    if (previous.authorityKey === authorityKey && previous.busy && !busy) {
      operationGenerationRef.current += 1;
      void controller.refresh({ force: true });
    }
  }, [authorityKey, busy, controller]);

  useEffect(() => {
    if (!deferredSelection) return;
    if (!committedCatalog) {
      setDeferredSelection(null);
      return;
    }
    if (committedCatalog.refreshedAt === deferredSelection.catalogVersion) return;
    const identity = deferredSelection.identity;
    if (
      sameIdentity(committedCatalog.sessionCurrent, identity) ||
      sameIdentity(committedCatalog.current, identity) ||
      !sameIdentity(committedCatalog.deferred, identity)
    ) {
      setDeferredSelection(null);
    }
  }, [committedCatalog, deferredSelection]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;
    const closeOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('mousedown', closeOutside);
    return () => document.removeEventListener('mousedown', closeOutside);
  }, [isOpen]);

  useEffect(
    () => () => {
      operationGenerationRef.current += 1;
      modelIntentGenerationRef.current += 1;
      capabilityGenerationRef.current.fast += 1;
      capabilityGenerationRef.current.reasoning += 1;
    },
    []
  );

  const applyCapabilitySelection = async (
    capability: 'fast' | 'reasoning',
    value: boolean | ReasoningEffort
  ) => {
    if (controller.stale || controller.mutation.pending) return;
    if (capability === 'reasoning') setPendingReasoning(null);
    const current = capabilitySelectionRef.current;
    retryActionRef.current = () => void applyCapabilitySelection(capability, value);
    const previousValue = capability === 'fast' ? current.fast : current.reasoningEffort;
    const next =
      capability === 'fast'
        ? { ...current, fast: value as boolean }
        : {
            ...current,
            reasoningEffort: value as ReasoningEffort,
            reasoningIntent: reasoningIntentFromEffort(value as ReasoningEffort),
          };
    capabilitySelectionRef.current = next;
    onCapabilitySelectionChange(next);
    setLocalError(null);
    if (!sessionId) return;

    const generation = ++capabilityGenerationRef.current[capability];
    const expectedAuthorityKey = authorityKey;
    try {
      if (capability === 'fast') {
        await controller.setSessionModelCapability({
          sessionId,
          capability,
          value: value as boolean,
        });
      } else {
        await controller.setSessionModelCapability({
          sessionId,
          capability,
          value: value as ReasoningEffort,
        });
      }
    } catch (cause) {
      if (
        capabilityGenerationRef.current[capability] !== generation ||
        authorityKeyRef.current !== expectedAuthorityKey
      ) {
        return;
      }
      const latest = capabilitySelectionRef.current;
      if (capability === 'reasoning' && selectedModel && isReasoningEffortRejection(cause)) {
        markReasoningEffortRejected(selectedModel);
      }
      const rolledBack =
        capability === 'fast'
          ? { ...latest, fast: previousValue as boolean }
          : {
              ...latest,
              reasoningEffort: previousValue as ReasoningEffort | null,
              ...(current.reasoningIntent === undefined
                ? { reasoningIntent: undefined }
                : { reasoningIntent: current.reasoningIntent }),
            };
      capabilitySelectionRef.current = rolledBack;
      onCapabilitySelectionChange(rolledBack);
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const mapSelectionToModel = (model: OriaCoreModelOption) => {
    const current = capabilitySelectionRef.current;
    if (current.reasoningEffort === null && !current.reasoningIntent) return null;
    const intent = current.reasoningIntent ?? reasoningIntentFromEffort(current.reasoningEffort);
    const capability = resolveReasoningCapability(model);
    const exact = current.reasoningEffort;
    const next = {
      ...current,
      reasoningEffort:
        exact && intent === reasoningIntentFromEffort(exact) && capability.efforts.includes(exact)
          ? exact
          : mapReasoningIntent(intent, capability),
      reasoningIntent: intent,
    };
    capabilitySelectionRef.current = next;
    onCapabilitySelectionChange(next);
    return next;
  };

  const persistMappedReasoning = async (
    model: OriaCoreModelOption,
    effort: ReasoningEffort,
    expectedAuthorityKey: string,
    modelGeneration: number
  ) => {
    if (!sessionId || !resolveReasoningCapability(model).efforts.includes(effort)) return;
    const generation = ++capabilityGenerationRef.current.reasoning;
    try {
      await controller.setSessionModelCapability({
        sessionId,
        capability: 'reasoning',
        value: effort,
      });
    } catch (cause) {
      if (
        authorityKeyRef.current !== expectedAuthorityKey ||
        modelIntentGenerationRef.current !== modelGeneration ||
        capabilityGenerationRef.current.reasoning !== generation
      )
        return;
      if (isReasoningEffortRejection(cause)) markReasoningEffortRejected(model);
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  useEffect(() => {
    if (
      !pendingReasoning ||
      busy ||
      controller.stale ||
      controller.mutation.pending ||
      !committedCatalog
    )
      return;
    if (
      pendingReasoning.authorityKey !== authorityKey ||
      pendingReasoning.generation !== modelIntentGenerationRef.current
    ) {
      setPendingReasoning(null);
      return;
    }
    const activeIdentity = committedCatalog.sessionCurrent ?? committedCatalog.current;
    if (
      !sameIdentity(activeIdentity, pendingReasoning.model) ||
      sameIdentity(committedCatalog.deferred, pendingReasoning.model)
    )
      return;
    setPendingReasoning(null);
    void persistMappedReasoning(
      pendingReasoning.model,
      pendingReasoning.effort,
      pendingReasoning.authorityKey,
      pendingReasoning.generation
    );
    // The queued operation is fenced by exact owner/model generation and settled catalog identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    pendingReasoning,
    busy,
    controller.stale,
    controller.mutation.pending,
    committedCatalog,
    authorityKey,
  ]);

  const applySelection = async (
    model: OriaCoreModelOption,
    scope: SelectionScope,
    confirmExpensiveModel = false
  ) => {
    retryActionRef.current = () => void applySelection(model, scope, confirmExpensiveModel);
    const selectionCatalog = committedCatalog;
    if (!selectionCatalog) return;
    // D-4：stand-in 仅用于展示缺失身份，任何路径（含无会话草稿）都不得提交。
    if (isUnavailableCatalogStandIn(model)) return;
    const identity = { provider: model.provider, model: model.model };
    latestModelIntentRef.current = { identity, confirming: confirmExpensiveModel };
    if (!confirmExpensiveModel) confirmationTokenRef.current = null;
    setEventSelection(null);
    const modelGeneration = ++modelIntentGenerationRef.current;
    capabilityGenerationRef.current.reasoning += 1;
    setPendingReasoning(null);
    if (!sessionId) {
      onDraftModelChange(identity);
      mapSelectionToModel(model);
      setLocalError(null);
      setIsOpen(false);
      return;
    }
    const generation = ++operationGenerationRef.current;
    committedOperationGenerationRef.current = null;
    const expectedAuthorityKey = authorityKey;
    setLocalError(null);
    try {
      const result = await controller.setModel({
        ...identity,
        scope,
        sessionId,
        ...(confirmExpensiveModel ? { confirmExpensiveModel: true } : {}),
      });
      if (
        generation !== operationGenerationRef.current ||
        expectedAuthorityKey !== authorityKeyRef.current
      ) {
        return;
      }
      const alreadyCommitted = committedOperationGenerationRef.current === generation;
      const deferred = result.deferred && !alreadyCommitted;
      if (result.confirmationRequired && !alreadyCommitted) {
        setConfirmation({
          identity,
          scope,
        });
        return;
      }
      setConfirmation(null);
      setDeferredSelection(
        deferred ? { identity, catalogVersion: selectionCatalog.refreshedAt } : null
      );
      const mapped = mapSelectionToModel(model);
      if (mapped?.reasoningEffort) {
        if (deferred || busy) {
          setPendingReasoning({
            model,
            effort: mapped.reasoningEffort,
            authorityKey: expectedAuthorityKey,
            generation: modelGeneration,
          });
        } else {
          await persistMappedReasoning(
            model,
            mapped.reasoningEffort,
            expectedAuthorityKey,
            modelGeneration
          );
        }
      }
      setIsOpen(false);
    } catch (cause) {
      if (
        generation === operationGenerationRef.current &&
        expectedAuthorityKey === authorityKeyRef.current
      ) {
        setLocalError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };

  const confirmedModel = confirmation
    ? configuredProviders
        .find((provider) => provider.slug === confirmation.identity.provider)
        ?.models.find((model) => model.model === confirmation.identity.model)
    : null;

  useBrowserViewOcclusion(
    Boolean(committedCatalog) && (isOpen || Boolean(confirmation && confirmedModel))
  );

  if (!committedCatalog) {
    if (
      controller.loading ||
      (previousAuthorityKeyRef.current !== '' &&
        previousAuthorityKeyRef.current !== authorityKey &&
        !diagnostic)
    ) {
      return (
        <div className={`flex min-w-0 items-center gap-1 ${className}`}>
          <Loader2 size={12} className="animate-spin text-muted" aria-hidden="true" />
          <span className="sr-only">
            {language === 'zh' ? '正在加载模型列表…' : 'Loading model inventory…'}
          </span>
        </div>
      );
    }

    return (
      <div className={`flex min-w-0 items-center gap-1 ${className}`}>
        <span
          role="status"
          data-oria-core-model-error
          className="min-w-0 max-w-[280px] break-words text-xs text-danger"
          title={diagnostic ?? copy.unavailable}
        >
          {diagnostic ?? copy.unavailable}
        </span>
        <button
          type="button"
          data-retry-oria-core-models
          onClick={() => controller.refresh({ force: true })}
          className="h-8 rounded-md px-2 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
        >
          {copy.retry}
        </button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <button
        type="button"
        data-oria-core-model-trigger
        aria-label={fullLabel}
        title={fullLabel}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
        className={`inline-flex h-8 max-w-[200px] min-w-0 items-center gap-1.5 rounded-md px-2 text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200 ${controller.mutation.pending ? 'opacity-60' : ''}`}
      >
        <span className="relative inline-flex">
          <ProviderBrandGlyph
            provider={selectedIdentity?.provider ?? 'custom'}
            name={providerName}
          />
          {unavailable ? (
            <span
              className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-warning"
              aria-hidden
            />
          ) : null}
        </span>
        <span className="truncate font-mono">{displayLabel}</span>
        <ChevronDown size={12} className="shrink-0 opacity-60" aria-hidden="true" />
      </button>

      {isOpen ? (
        <div className="absolute bottom-full left-0 z-popover mb-1">
          <div
            role="menu"
            aria-label={copy.model}
            className={MODEL_CHOICE_PANEL_CLASS}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setIsOpen(false);
                rootRef.current
                  ?.querySelector<HTMLButtonElement>('[data-oria-core-model-trigger]')
                  ?.focus();
              }
            }}
          >
            {controller.stale ? (
              <div
                role="alert"
                className="flex shrink-0 items-center gap-2 px-3 py-2 text-xs text-warning"
              >
                {copy.stale}
                <button
                  type="button"
                  className="underline"
                  onClick={() => void controller.refresh({ force: true })}
                >
                  {copy.retry}
                </button>
              </div>
            ) : null}
            <ModelChoiceList
              providers={committedCatalog.providers}
              available={controller.availableProviders ?? []}
              current={selectedIdentity}
              language={language}
              disabled={controller.stale || controller.mutation.pending}
              onSearch={() => void controller.loadAvailableProviders()}
              onSelect={(model) => void applySelection(model, 'session')}
              onOnce={sessionId ? (model) => void applySelection(model, 'once') : undefined}
              onConnect={(provider) => {
                onManageModels({ profile, provider: provider.slug });
                setIsOpen(false);
              }}
            />
            {diagnostic ? (
              <p
                role="alert"
                data-oria-core-model-error
                className="shrink-0 border-t border-border-subtle px-3 py-2 text-xs text-danger break-words"
                title={diagnostic}
              >
                {diagnostic}
                <button
                  type="button"
                  className="ml-2 underline"
                  onClick={() => {
                    if (retryActionRef.current) retryActionRef.current();
                    else void controller.refresh({ force: true });
                  }}
                >
                  {copy.retry}
                </button>
              </p>
            ) : null}
            {selectedModel && (selectedModel.supportsFast || effortOptions.length > 0) ? (
              <div className="shrink-0 border-t border-border-subtle px-2 pb-1 pt-1.5">
                {selectedModel.supportsFast ? (
                  <div role="radiogroup" aria-label={copy.power} data-oria-core-power-group>
                    <div className="mb-1 text-[10px] text-text-500">{copy.power}</div>
                    <div className="flex gap-1.5">
                      <OptionPill
                        data-oria-core-power="faster"
                        selected={capabilitySelection.fast}
                        disabled={controller.stale || controller.mutation.pending}
                        onClick={() => applyCapabilitySelection('fast', true)}
                      >
                        {copy.faster}
                      </OptionPill>
                      <OptionPill
                        data-oria-core-power="smarter"
                        selected={!capabilitySelection.fast}
                        disabled={controller.stale || controller.mutation.pending}
                        onClick={() => applyCapabilitySelection('fast', false)}
                      >
                        {copy.smarter}
                      </OptionPill>
                    </div>
                  </div>
                ) : null}
                {effortOptions.length > 0 ? (
                  <div
                    role="radiogroup"
                    aria-label={reasoningLabel}
                    data-oria-core-reasoning-group
                    className="mt-2.5"
                  >
                    <div className="mb-1 text-[10px] text-text-500">{reasoningLabel}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {effortOptions.map(({ effort, label }) => {
                        return (
                          <OptionPill
                            key={effort}
                            data-oria-core-reasoning={effort}
                            aria-label={`${reasoningLabel}${binaryThinking ? (language === 'zh' ? '：' : ': ') : ' '}${label}`}
                            selected={capabilitySelection.reasoningEffort === effort}
                            disabled={controller.stale || controller.mutation.pending || busy}
                            onClick={() => applyCapabilitySelection('reasoning', effort)}
                          >
                            {label}
                          </OptionPill>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="shrink-0 border-t border-border-subtle p-1">
              <button
                type="button"
                role="menuitem"
                data-manage-oria-core-models
                onClick={() => {
                  onManageModels({ profile, provider: selectedIdentity?.provider ?? null });
                  setIsOpen(false);
                }}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                <Settings size={13} />
                {copy.manage}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {confirmation && confirmedModel ? (
        <div
          role="alertdialog"
          aria-modal="true"
          className="absolute bottom-full left-0 z-modal mb-1 w-[320px] rounded-[10px] border border-border bg-panel-elevated p-3 shadow-modal"
        >
          <p className="text-sm leading-5 text-text-200">
            {language === 'zh'
              ? '该模型单价较高，仍要使用？'
              : 'This model costs more. Use it anyway?'}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmation(null)}
              className="h-8 rounded-md px-3 text-xs text-text-400 hover:bg-control-hover"
            >
              {copy.cancel}
            </button>
            <button
              type="button"
              autoFocus
              data-confirm-expensive-model
              onClick={() => applySelection(confirmedModel, confirmation.scope, true)}
              className="h-8 rounded-md bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover"
            >
              {copy.confirm}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
