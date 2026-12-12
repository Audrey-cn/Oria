import { ArrowRight, Pin, PinOff, Sparkles } from 'lucide-react';
import type { ModelPreferences } from '../../../types';
import { relativeTokenWeight, routeStrategyModel, type StrategyKey } from './modelStrategyHints';
import {
  getModelStrategyLabel,
  getModelStrategyPreset,
  type ModelStrategyPreset,
} from '../modelSelectorData';

// Re-export for backward compatibility with ModelSelector.tsx
export { getModelStrategyLabel, getModelStrategyPreset, type ModelStrategyPreset };

interface ModelStrategyLabels {
  balancedStrategy: string;
  fastStrategy: string;
  deepStrategy: string;
  balancedStrategyDesc: string;
  fastStrategyDesc: string;
  deepStrategyDesc: string;
}

interface ModelStrategyControlsProps {
  labels: ModelStrategyLabels;
  preferences: ModelPreferences;
  onPreferencesChange: (preferences: Partial<ModelPreferences>) => void;
  /** Active provider's model ids — enables cross-model routing display + apply. */
  availableModels?: string[];
  /** The currently selected model id (routing fallback / change detection). */
  currentModelId?: string;
  /** Apply the routed model when a strategy is picked (usually = onModelChange). */
  onRouteModel?: (modelId: string) => void;
  /** Map a model id to a friendly display name. */
  modelLabel?: (modelId: string) => string;
  /** User pins per strategy (a pinned model wins over the tier heuristic). */
  overrides?: Partial<Record<StrategyKey, string>>;
  /** Toggle pinning `currentModelId` to a strategy (null clears the pin). */
  onSetOverride?: (strategy: StrategyKey, modelId: string | null) => void;
  /** Real per-strategy cost preview (output side) from the backend estimator. */
  estimates?: Array<{ strategy: StrategyKey; outputTokens: number; estCostUsd: number | null }>;
}

function formatStrategyCost(
  estimate: { outputTokens: number; estCostUsd: number | null } | undefined,
  fallbackWeight: number
): string {
  if (!estimate) return fallbackWeight === 1 ? '≈1×' : `≈${fallbackWeight}×`;
  if (estimate.estCostUsd !== null) {
    return estimate.estCostUsd >= 0.01
      ? `≈$${estimate.estCostUsd.toFixed(2)}`
      : `≈$${estimate.estCostUsd.toFixed(3)}`;
  }
  const k = estimate.outputTokens / 1000;
  return k >= 1 ? `≈${k.toFixed(1)}k` : `≈${estimate.outputTokens}`;
}

const STRATEGY_PREFERENCES: Record<Exclude<ModelStrategyPreset, 'custom'>, ModelPreferences> = {
  balanced: { intelligence: 'standard', speed: 'standard', thinking: 'auto' },
  fast: { intelligence: 'standard', speed: 'fast', thinking: 'auto' },
  deep: { intelligence: 'high', speed: 'standard', thinking: 'on' },
};

function getModelStrategyDescription(labels: ModelStrategyLabels, preset: ModelStrategyPreset) {
  switch (preset) {
    case 'fast':
      return labels.fastStrategyDesc;
    case 'deep':
      return labels.deepStrategyDesc;
    default:
      return labels.balancedStrategyDesc;
  }
}

function segmentedButtonClass(active: boolean) {
  return `h-7 rounded-md px-2 text-xs transition-colors ${
    active
      ? 'bg-panel-elevated text-accent shadow-control'
      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
  }`;
}

export function ModelStrategyControls({
  labels,
  preferences,
  onPreferencesChange,
  availableModels,
  currentModelId,
  onRouteModel,
  modelLabel,
  overrides,
  onSetOverride,
  estimates,
}: ModelStrategyControlsProps) {
  const activePreset = getModelStrategyPreset(preferences);
  const options: Array<{ value: Exclude<ModelStrategyPreset, 'custom'>; label: string }> = [
    { value: 'fast', label: labels.fastStrategy },
    { value: 'balanced', label: labels.balancedStrategy },
    { value: 'deep', label: labels.deepStrategy },
  ];

  const routingOn = Boolean(availableModels && availableModels.length > 0 && currentModelId);

  const handlePick = (value: Exclude<ModelStrategyPreset, 'custom'>) => {
    onPreferencesChange(STRATEGY_PREFERENCES[value]);
    if (routingOn && onRouteModel) {
      const routed = routeStrategyModel(value, availableModels!, currentModelId!, overrides);
      if (routed.changed) onRouteModel(routed.modelId);
    }
  };

  // Routing target for the active strategy (for the hint line).
  const routed =
    routingOn && currentModelId
      ? routeStrategyModel(activePreset, availableModels!, currentModelId, overrides)
      : null;
  const routedLabel = routed ? (modelLabel ? modelLabel(routed.modelId) : routed.modelId) : null;
  const activePinned = overrides?.[activePreset];
  const isCurrentPinned = Boolean(activePinned && activePinned === currentModelId);
  const canPin = routingOn && Boolean(onSetOverride) && Boolean(currentModelId);

  const togglePin = () => {
    if (!onSetOverride || !currentModelId) return;
    onSetOverride(activePreset, isCurrentPinned ? null : currentModelId);
  };

  return (
    <div className="space-y-1.5 border-b border-border-subtle p-2">
      <div className="grid min-w-0 grid-cols-3 gap-1 rounded-lg bg-control p-0.5">
        {options.map((item) => {
          const isActive = activePreset === item.value;
          const weight = relativeTokenWeight(item.value);
          const estimate = estimates?.find((e) => e.strategy === item.value);
          return (
            <button
              key={item.value}
              type="button"
              role="menuitemradio"
              aria-checked={isActive}
              data-model-menu-item
              data-model-strategy={item.value}
              onClick={() => handlePick(item.value)}
              className={segmentedButtonClass(isActive)}
            >
              <span className="block truncate">{item.label}</span>
              {routingOn && (
                <span
                  className="block truncate text-[10px] leading-3 text-text-500"
                  data-model-strategy-cost={item.value}
                >
                  {formatStrategyCost(estimate, weight)}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 px-1 text-[11px] leading-4 text-text-500">
        <Sparkles size={12} className="shrink-0 text-accent" />
        <span className="truncate">{getModelStrategyDescription(labels, activePreset)}</span>
      </div>
      {routedLabel && (
        <div
          className="flex min-w-0 items-center gap-1 px-1 text-[11px] leading-4 text-text-400"
          data-model-strategy-routed={routed?.modelId}
        >
          <ArrowRight size={11} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate">
            {routedLabel}
            {activePinned ? ' ·已固定' : routed?.nearest ? ' ·近似档' : ''}
          </span>
          {canPin && (
            <button
              type="button"
              onClick={togglePin}
              data-model-strategy-pin={activePreset}
              aria-pressed={isCurrentPinned}
              title={isCurrentPinned ? '取消固定当前模型' : '将当前模型固定到此策略'}
              className="shrink-0 rounded p-0.5 text-text-500 hover:bg-control-hover hover:text-text-100"
            >
              {isCurrentPinned ? <PinOff size={11} /> : <Pin size={11} />}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
