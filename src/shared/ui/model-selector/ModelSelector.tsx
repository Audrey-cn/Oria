import { useBrowserViewOcclusion } from '../../lib/browserViewOcclusion';
import { useState, useRef, useEffect, useId, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Settings, Sparkles } from 'lucide-react';
import {
  getModelStrategyLabel,
  getModelStrategyPreset,
  ModelStrategyControls,
} from './ModelStrategyControls';
import {
  readStrategyOverrides,
  writeStrategyOverrides,
  type StrategyKey,
  type StrategyOverrides,
} from './modelStrategyHints';
import { useEscapeDismissLayer } from '../../hooks/useEscapeDismissLayer';
import type { AppSettings, ModelPreferences, ProviderModelCapabilities } from '../../../types';
import {
  ALL_PROVIDERS,
  FALLBACK_MODELS,
  MODEL_LABELS,
  PROVIDER_LABELS,
  inferFallbackCapabilities,
  isApiKeyOptionalProviderCard,
  isComposerSelectableProvider,
  isLocalProviderCard,
  getProviderModelItems,
  loadProviderCards,
  loadProviderModels,
  resolveProviderSelection,
  type ProviderCardItem,
  type ProviderModelItem,
} from '../modelSelectorData';

interface ModelSelectorProps {
  provider: string;
  model: string;
  language?: AppSettings['language'];
  onProviderChange: (provider: string) => void;
  onModelChange: (model: string) => void;
  preferences: ModelPreferences;
  onPreferencesChange: (preferences: Partial<ModelPreferences>) => void;
  onOpenSettings?: () => void;
  className?: string;
  compact?: boolean;
  iconOnly?: boolean;
}

export function ModelSelector({
  provider,
  model,
  language = 'en',
  onProviderChange,
  onModelChange,
  preferences,
  onPreferencesChange,
  onOpenSettings,
  className = '',
  compact = false,
  iconOnly = false,
}: ModelSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [modelMenuProviderId, setModelMenuProviderId] = useState<string | null>(null);
  const [fetchedModels, setFetchedModels] = useState<ProviderModelItem[]>([]);
  const [providerCards, setProviderCards] = useState<ProviderCardItem[]>([]);
  const [strategyOverrides, setStrategyOverrides] = useState<StrategyOverrides>(() =>
    readStrategyOverrides()
  );

  const handleSetStrategyOverride = (strategy: StrategyKey, modelId: string | null) => {
    setStrategyOverrides((prev) => {
      const next = { ...prev };
      if (modelId) next[strategy] = modelId;
      else delete next[strategy];
      writeStrategyOverrides(next);
      return next;
    });
  };

  // Real per-strategy cost preview (output side — the per-strategy differentiator —
  // with the model's actual pricing). Input cost is the same across strategies and
  // only known at send time, so the picker shows the marginal output cost.
  const [strategyEstimates, setStrategyEstimates] = useState<
    Array<{
      strategy: 'fast' | 'balanced' | 'deep';
      outputTokens: number;
      estCostUsd: number | null;
    }>
  >([]);
  useEffect(() => {
    const estimate = window.electronAPI?.agent?.estimateStrategyCosts;
    if (!isOpen || !estimate) return;
    let cancelled = false;
    estimate({ modelId: model, inputTokens: 0 })
      .then((rows) => {
        if (!cancelled) setStrategyEstimates(rows ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOpen, model]);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const labels = {
    zh: {
      provider: '\u670d\u52a1\u5546',
      model: '\u6a21\u578b',
      current: '\u5f53\u524d',
      strategy: '\u6a21\u578b\u7b56\u7565',
      strategyDesc:
        '\u6309\u4efb\u52a1\u8282\u594f\u9009\u62e9\uff0c\u518d\u6620\u5c04\u5230\u670d\u52a1\u5546\u539f\u751f\u53c2\u6570\u6216\u63d0\u793a\u8bcd\u3002',
      balancedStrategy: '\u5747\u8861',
      fastStrategy: '\u5feb\u901f',
      deepStrategy: '\u6df1\u5165',
      balancedStrategyDesc:
        '\u65e5\u5e38\u9ed8\u8ba4\uff0c\u81ea\u52a8\u5e73\u8861\u8d28\u91cf\u4e0e\u901f\u5ea6\u3002',
      fastStrategyDesc:
        '\u66f4\u5feb\u8fd4\u56de\uff0c\u9002\u5408\u8f7b\u91cf\u4fee\u6539\u548c\u77ed\u56de\u7b54\u3002',
      deepStrategyDesc:
        '\u66f4\u5f3a\u63a8\u7406\uff0c\u9002\u5408\u590d\u6742\u4efb\u52a1\u548c\u4ee3\u7801\u5ba1\u67e5\u3002',
      nativeThinking: '\u539f\u751f\u601d\u8003',
      nativeControl: '\u539f\u751f\u53c2\u6570',
      promptEnhanced: '\u63d0\u793a\u589e\u5f3a',
      nativeThinkingShort: '\u539f\u751f',
      nativeControlShort: '\u53c2\u6570',
      promptEnhancedShort: '\u63d0\u793a',
      localProvider: '\u672c\u5730\u670d\u52a1',
      apiKeyConfigured: '\u5df2\u914d\u7f6e API Key',
      apiKeyMissing: '\u672a\u914d\u7f6e API Key',
      apiKeyMissingShort: '\u9700\u914d\u7f6e',
      manageModels: '\u7ba1\u7406\u6a21\u578b',
      back: '\u8fd4\u56de',
    },
    en: {
      provider: 'Provider',
      model: 'Model',
      current: 'Current',
      strategy: 'Model strategy',
      strategyDesc: 'Choose by task rhythm; native provider controls are used when available.',
      balancedStrategy: 'Balanced',
      fastStrategy: 'Fast',
      deepStrategy: 'Deep',
      balancedStrategyDesc: 'Default for everyday work, balancing quality and speed.',
      fastStrategyDesc: 'Faster replies for lightweight edits and short answers.',
      deepStrategyDesc: 'Stronger reasoning for complex tasks and code review.',
      nativeThinking: 'Native thinking',
      nativeControl: 'Native control',
      promptEnhanced: 'Prompt enhanced',
      nativeThinkingShort: 'Native',
      nativeControlShort: 'Control',
      promptEnhancedShort: 'Prompt',
      localProvider: 'Local provider',
      apiKeyConfigured: 'API Key configured',
      apiKeyMissing: 'API Key not set',
      apiKeyMissingShort: 'Set key',
      manageModels: 'Manage models',
      back: 'Back',
    },
  }[language === 'zh' ? 'zh' : 'en'];

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setModelMenuProviderId(null);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setModelMenuProviderId(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let disposed = false;
    const syncModels = async () => {
      const cards = await loadProviderCards(provider);
      const activeCard = cards.find((card) => card.providerId === provider);
      const models = activeCard?.models ?? (await loadProviderModels(provider));
      if (!disposed) {
        setProviderCards(cards);
        setFetchedModels(models);
      }
    };

    void syncModels();
    return () => {
      disposed = true;
    };
  }, [provider]);

  const activeProviderCard = providerCards.find((card) => card.providerId === provider);
  const providerKind = activeProviderCard?.providerType || provider;
  const resolvedModels =
    fetchedModels.length > 0
      ? fetchedModels.map((m) => m.id)
      : (FALLBACK_MODELS[providerKind] ?? FALLBACK_MODELS[provider] ?? FALLBACK_MODELS.anthropic);
  const resolvedModelItems: ProviderModelItem[] =
    fetchedModels.length > 0
      ? fetchedModels
      : resolvedModels.map((id) => ({
          id,
          name: MODEL_LABELS[id] || id,
          capabilities: inferFallbackCapabilities(providerKind, id),
        }));

  const providerLabel =
    activeProviderCard?.displayName ||
    PROVIDER_LABELS[providerKind] ||
    PROVIDER_LABELS[provider] ||
    provider;
  const activeModelItem = resolvedModelItems.find((item) => item.id === model);
  const activeModelLabel = `${providerLabel}/${activeModelItem?.name || MODEL_LABELS[model] || model}`;
  const compactTriggerLabel = providerLabel
    .replace(/[^a-z0-9\u4e00-\u9fa5]/gi, '')
    .slice(0, 3)
    .toUpperCase();
  const activeStrategyPreset = getModelStrategyPreset(preferences);
  const activeStrategyLabel = getModelStrategyLabel(labels, activeStrategyPreset);
  const menuProviderCards: ProviderCardItem[] = (
    providerCards.length ? providerCards : ALL_PROVIDERS.map((providerId) => ({ providerId }))
  ).filter((card) => isComposerSelectableProvider(card, provider));
  const getProviderLabel = (card: ProviderCardItem) =>
    card.displayName || PROVIDER_LABELS[card.providerType || card.providerId] || card.providerId;
  const modelMenuProvider = modelMenuProviderId
    ? (menuProviderCards.find((card) => card.providerId === modelMenuProviderId) ?? null)
    : null;
  const modelMenuItems = modelMenuProvider ? getProviderModelItems(modelMenuProvider) : [];
  const capabilityLabel = (capabilities?: ProviderModelCapabilities) => {
    if (capabilities?.nativeThinkingParameter) return labels.nativeControl;
    if (capabilities?.nativeThinking) return labels.nativeThinking;
    return labels.promptEnhanced;
  };

  const compactCapabilityLabel = (capabilities?: ProviderModelCapabilities) => {
    if (capabilities?.nativeThinkingParameter) return labels.nativeControlShort;
    if (capabilities?.nativeThinking) return labels.nativeThinkingShort;
    return labels.promptEnhancedShort;
  };

  const handleModelSelect = (newProvider: string, newModel: string) => {
    onProviderChange(newProvider);
    onModelChange(newModel);
    setIsOpen(false);
    setModelMenuProviderId(null);
  };

  useBrowserViewOcclusion(isOpen);
  useEscapeDismissLayer({
    enabled: isOpen,
    onDismiss: () => {
      setIsOpen(false);
      setModelMenuProviderId(null);
      triggerRef.current?.focus();
    },
    priority: 100,
  });

  const getMenuItems = () =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[data-model-menu-item]') ?? []
    ).filter((item) => !item.disabled);

  const focusMenuItem = (nextIndex: number) => {
    const items = getMenuItems();
    if (items.length === 0) return;

    const normalizedIndex = (nextIndex + items.length) % items.length;
    items[normalizedIndex]?.focus();
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = getMenuItems();
    const currentIndex = items.findIndex((item) => item === document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem(currentIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem(currentIndex - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem(items.length - 1);
    }
  };

  useEffect(() => {
    if (!isOpen) return;

    const frame = window.requestAnimationFrame(() => {
      const menuItems = getMenuItems();
      const selectedItem = menuItems.find((item) => item.getAttribute('aria-checked') === 'true');
      (selectedItem ?? menuItems[0])?.focus();
    });

    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, modelMenuProviderId]);

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        title={`${activeModelLabel} · ${activeStrategyLabel}`}
        aria-label={`${activeModelLabel} · ${activeStrategyLabel}`}
        aria-controls={isOpen ? menuId : undefined}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        className={`inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-md text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200 ${
          iconOnly ? 'w-8 justify-center px-0' : 'px-2'
        }`}
      >
        {iconOnly ? (
          <span className="text-[11px] font-medium">{compactTriggerLabel || 'AI'}</span>
        ) : (
          <span className={`truncate ${compact ? 'max-w-[92px]' : 'max-w-[140px]'}`}>
            {activeModelLabel}
          </span>
        )}
        {!iconOnly && (
          <ChevronDown
            size={13}
            className={`shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          />
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            key="model-selector-menu"
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={labels.model}
            onKeyDown={handleMenuKeyDown}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
            className="absolute bottom-full left-0 z-popover mb-1 w-[300px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[10px] border border-border-subtle surface-floating shadow-popover"
          >
            <div className="max-h-[min(64vh,520px)] overflow-y-auto">
              {modelMenuProvider ? (
                <>
                  <div className="border-b border-border-subtle px-2 py-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      data-model-menu-item
                      onClick={() => setModelMenuProviderId(null)}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
                    >
                      <ArrowLeft size={13} />
                      <span className="min-w-0 flex-1 truncate">
                        {getProviderLabel(modelMenuProvider)}
                      </span>
                    </button>
                  </div>

                  <div className="p-1">
                    {modelMenuItems.map((item) => {
                      const isSelected =
                        modelMenuProvider.providerId === provider && item.id === model;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          data-model-menu-item
                          onClick={() => handleModelSelect(modelMenuProvider.providerId, item.id)}
                          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors ${
                            isSelected
                              ? 'bg-accent/10 text-accent'
                              : 'text-text-300 hover:bg-control-hover'
                          }`}
                        >
                          <span className="flex h-4 w-4 items-center justify-center">
                            {isSelected && <Check size={13} />}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-left">
                            {item.name || MODEL_LABELS[item.id] || item.id}
                          </span>
                          <span
                            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] ${
                              item.capabilities?.nativeThinking
                                ? 'border-accent/20 bg-accent/10 text-accent'
                                : 'border-transparent bg-control text-text-500'
                            }`}
                            title={capabilityLabel(item.capabilities)}
                          >
                            {compactCapabilityLabel(item.capabilities)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <>
                  <div className="border-b border-border-subtle px-2.5 py-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-text-100">
                      <Sparkles size={13} className="text-accent" />
                      {labels.strategy}
                    </div>
                  </div>

                  <ModelStrategyControls
                    labels={labels}
                    preferences={preferences}
                    onPreferencesChange={onPreferencesChange}
                    availableModels={resolvedModels}
                    currentModelId={model}
                    onRouteModel={onModelChange}
                    modelLabel={(id) =>
                      resolvedModelItems.find((m) => m.id === id)?.name || MODEL_LABELS[id] || id
                    }
                    overrides={strategyOverrides}
                    onSetOverride={handleSetStrategyOverride}
                    estimates={strategyEstimates}
                  />

                  <div className="p-1">
                    <div className="px-2 py-1 text-[11px] font-medium text-text-400">
                      {labels.provider}
                    </div>
                    {menuProviderCards.map((card) => {
                      const p = card.providerId;
                      const label = getProviderLabel(card);
                      const isLocalProvider = isLocalProviderCard(card);
                      const isApiKeyOptional = isApiKeyOptionalProviderCard(card);
                      const needsApiKey =
                        !card.apiKeyConfigured && !isApiKeyOptional && !isLocalProvider;
                      const providerModels = getProviderModelItems(card);
                      const selectedModel =
                        p === provider
                          ? (providerModels.find((item) => item.id === model) ?? activeModelItem)
                          : providerModels[0];
                      const selectedModelLabel = selectedModel?.name || selectedModel?.id || '';
                      return (
                        <button
                          key={p}
                          type="button"
                          role="menuitem"
                          aria-haspopup="menu"
                          data-model-menu-item
                          onClick={() => {
                            const next = resolveProviderSelection({
                              card,
                              currentProvider: provider,
                              currentModel: model,
                              activeModelId: activeModelItem?.id,
                              providerModels,
                            });
                            onProviderChange(next.providerId);
                            onModelChange(next.modelId);
                            setModelMenuProviderId(p);
                          }}
                          aria-label={`${label} ${selectedModelLabel}`}
                          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors ${
                            p === provider
                              ? 'bg-accent/10 text-accent'
                              : 'text-text-300 hover:bg-control-hover'
                          }`}
                        >
                          <span className="flex h-4 w-4 items-center justify-center">
                            {p === provider && <Check size={13} />}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                          {needsApiKey ? (
                            <span
                              className="shrink-0 rounded-full border border-warning/25 bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning"
                              title={labels.apiKeyMissing}
                            >
                              {labels.apiKeyMissingShort}
                            </span>
                          ) : (
                            selectedModelLabel && (
                              <span className="max-w-[112px] truncate text-[11px] text-text-500">
                                {selectedModelLabel}
                              </span>
                            )
                          )}
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              needsApiKey ? 'bg-warning' : 'bg-success'
                            }`}
                            title={
                              isLocalProvider || isApiKeyOptional
                                ? labels.localProvider
                                : card.apiKeyConfigured
                                  ? labels.apiKeyConfigured
                                  : labels.apiKeyMissing
                            }
                          />
                          <ChevronRight size={13} className="shrink-0 text-text-500" />
                        </button>
                      );
                    })}
                  </div>
                  {onOpenSettings && (
                    <div className="border-t border-border-subtle px-1 py-1">
                      <button
                        type="button"
                        data-model-menu-item
                        onClick={() => {
                          setIsOpen(false);
                          onOpenSettings();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs text-text-400 hover:bg-control-hover hover:text-text-200"
                      >
                        <Settings size={13} />
                        <span>{labels.manageModels}</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
