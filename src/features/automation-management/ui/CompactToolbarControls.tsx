import { useEffect, useState } from 'react';
import { tLang } from '../../../shared/i18n';
import type { Dispatch, ElementType, SetStateAction } from 'react';
import { CheckCircle2, ChevronDown, Sparkles } from 'lucide-react';
import type {
  AppSettings,
  ModelIntelligence,
  ModelPreferences,
  ModelSpeed,
  ModelThinkingMode,
} from '../../../types';
import {
  automationModelStrategyLabel,
  automationModelStrategyPreset,
  reconcileAutomationModelIdentity,
  useAutomationModelSource,
  type AutomationFormState,
  type AutomationItem,
  type AutomationModelOption,
  type AutomationModelSource,
  type AutomationModelStrategyPreset,
} from '../model';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ToolbarMenuId = 'runs' | 'project' | 'model' | 'reasoning';
export type PopoverAnchor = { left?: number; right?: number; bottom: number };

// ---------------------------------------------------------------------------
// Helpers (also used by the main component via re-export)
// ---------------------------------------------------------------------------

export function popoverAnchorFromTrigger(
  trigger: HTMLElement,
  popoverWidth: number,
  options: { align?: 'start' | 'end' | 'left-of' } = {}
): PopoverAnchor {
  const rect = trigger.getBoundingClientRect();
  const margin = 16;
  const preferredLeft =
    options.align === 'left-of'
      ? rect.left - popoverWidth - 8
      : options.align === 'end'
        ? rect.right - popoverWidth
        : rect.left;

  return {
    left: Math.min(window.innerWidth - popoverWidth - margin, Math.max(margin, preferredLeft)),
    bottom: Math.max(12, window.innerHeight - rect.top + 4),
  };
}

export function automationModelLabel(
  item: Pick<AutomationItem, 'modelProvider' | 'modelName'> | AutomationFormState,
  appSettings: AppSettings,
  source?: AutomationModelSource | null
) {
  if (source === null) return tLang(appSettings.language, 'automation.modelUnavailable');
  const provider = item.modelProvider || source?.current.provider || appSettings.modelProvider;
  const model = item.modelName || source?.current.model || appSettings.modelName;
  const option = source?.options.find(
    (candidate) => candidate.provider === provider && candidate.model === model
  );
  return `${option?.providerName || provider}/${option?.name || model}`;
}

export function automationModelPreferences(form: AutomationFormState): ModelPreferences {
  return {
    intelligence: form.modelIntelligence,
    speed: form.modelSpeed,
    thinking: form.modelThinkingMode,
  };
}

export function automationStrategyLabels(t: Record<string, string>) {
  return {
    balancedStrategy: t.balancedStrategy || '均衡',
    fastStrategy: t.fastStrategy || '快速',
    deepStrategy: t.deepStrategy || '深度',
    balancedStrategyDesc: t.balancedStrategyDesc || '适合大多数自动化任务。',
    fastStrategyDesc: t.fastStrategyDesc || '优先更快完成，适合简单检查。',
    deepStrategyDesc: t.deepStrategyDesc || '加强推理，适合复杂分析和代码审查。',
  };
}

export function automationStrategyLabel(
  t: Record<string, string>,
  item: { modelIntelligence?: string; modelSpeed?: string; modelThinkingMode?: string }
) {
  const labels = automationStrategyLabels(t);
  const preset = automationModelStrategyPreset({
    intelligence: (item.modelIntelligence ?? 'standard') as ModelIntelligence,
    speed: (item.modelSpeed ?? 'standard') as ModelSpeed,
    thinking: (item.modelThinkingMode ?? 'auto') as ModelThinkingMode,
  });
  return automationModelStrategyLabel(labels, preset);
}

// Private helpers

const strategyPreferences: Record<AutomationModelStrategyPreset, ModelPreferences> = {
  balanced: { intelligence: 'standard', speed: 'standard', thinking: 'auto' },
  fast: { intelligence: 'standard', speed: 'fast', thinking: 'auto' },
  deep: { intelligence: 'high', speed: 'standard', thinking: 'on' },
};

const toolbarMenus: Record<
  Exclude<ToolbarMenuId, 'model' | 'reasoning'>,
  Array<{ id: string; labelKey?: string; fallback: string; selected?: boolean; muted?: boolean }>
> = {
  runs: [
    { id: 'local', labelKey: 'automationLocal', fallback: 'Local', selected: true },
    { id: 'cloud', fallback: 'Cloud', muted: true },
  ],
  project: [{ id: 'standalone', fallback: 'Standalone', selected: true }],
};

// ---------------------------------------------------------------------------
// CompactReasoningControl
// ---------------------------------------------------------------------------

export function CompactReasoningControl({
  t,
  automationForm,
  setAutomationForm,
  openMenuId,
  setOpenMenuId,
  closeScheduleMenu,
}: {
  t: Record<string, string>;
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
  openMenuId: ToolbarMenuId | null;
  setOpenMenuId: Dispatch<SetStateAction<ToolbarMenuId | null>>;
  closeScheduleMenu: () => void;
}) {
  const labels = automationStrategyLabels(t);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const isOpen = openMenuId === 'reasoning';
  const preferences = automationModelPreferences(automationForm);
  const activePreset = automationModelStrategyPreset(preferences);
  const selectedValue = automationModelStrategyLabel(labels, activePreset);
  const popoverWidth = 248;
  const options: AutomationModelStrategyPreset[] = ['balanced', 'fast', 'deep'];

  return (
    <span
      title={`${t.automationReasoning || 'Reasoning'}: ${selectedValue}`}
      className="relative inline-flex h-8 shrink-0 items-center rounded-md hover:bg-control-hover"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="sr-only">{t.automationReasoning || 'Reasoning'}</span>
      <button
        type="button"
        aria-label={t.automationReasoning || 'Reasoning'}
        aria-expanded={isOpen}
        onClick={(event) => {
          closeScheduleMenu();
          setAnchor(popoverAnchorFromTrigger(event.currentTarget, popoverWidth, { align: 'end' }));
          setOpenMenuId((current) => (current === 'reasoning' ? null : 'reasoning'));
        }}
        className="inline-flex h-8 max-w-28 items-center gap-1.5 rounded-md px-2 text-xs text-text-100 hover:bg-control-hover"
      >
        <Sparkles size={13} className="shrink-0 text-text-500" />
        <span className="truncate">{selectedValue}</span>
        <ChevronDown size={12} className="shrink-0 text-text-500" />
      </button>
      {isOpen && anchor ? (
        <div
          style={{ left: anchor.left, bottom: anchor.bottom, width: popoverWidth }}
          className="fixed z-[60] rounded-lg border border-border bg-panel p-2 text-sm shadow-popover"
        >
          <div className="mb-1 flex items-center gap-1.5 px-1 text-xs font-medium text-text-100">
            <Sparkles size={13} className="text-accent" />
            {t.automationReasoning || 'Reasoning'}
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-control p-0.5">
            {options.map((preset) => {
              const isSelected = activePreset === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    const next = strategyPreferences[preset];
                    setAutomationForm((current: AutomationFormState) => ({
                      ...current,
                      modelIntelligence: next.intelligence,
                      modelSpeed: next.speed,
                      modelThinkingMode: next.thinking,
                    }));
                    setOpenMenuId(null);
                  }}
                  className={`h-7 rounded-md px-2 text-xs transition-colors ${
                    isSelected
                      ? 'bg-panel-elevated text-accent shadow-control'
                      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                  }`}
                >
                  <span className="block truncate">
                    {automationModelStrategyLabel(labels, preset)}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="mt-2 px-1 text-[11px] leading-4 text-text-500">
            {activePreset === 'deep'
              ? labels.deepStrategyDesc
              : activePreset === 'fast'
                ? labels.fastStrategyDesc
                : labels.balancedStrategyDesc}
          </div>
        </div>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// CompactModelControl
// ---------------------------------------------------------------------------

export function CompactModelControl({
  t,
  appSettings,
  modelSource,
  automationForm,
  setAutomationForm,
  openMenuId,
  setOpenMenuId,
  closeScheduleMenu,
  icon: Icon,
}: {
  t: Record<string, string>;
  appSettings: AppSettings;
  modelSource?: AutomationModelSource | null;
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
  openMenuId: ToolbarMenuId | null;
  setOpenMenuId: Dispatch<SetStateAction<ToolbarMenuId | null>>;
  closeScheduleMenu: () => void;
  icon?: ElementType;
}) {
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const composedModelSource = useAutomationModelSource();
  const resolvedModelSource = modelSource === undefined ? composedModelSource : modelSource;
  const isOpen = openMenuId === 'model';
  const popoverWidth = 320;
  const fallbackIdentity =
    resolvedModelSource === null
      ? { provider: '', model: '' }
      : (resolvedModelSource?.current ?? {
          provider: appSettings.modelProvider,
          model: appSettings.modelName,
        });
  const requestedIdentity = {
    provider: automationForm.modelProvider || fallbackIdentity.provider,
    model: automationForm.modelName || fallbackIdentity.model,
  };
  const selectedIdentity = resolvedModelSource
    ? reconcileAutomationModelIdentity(resolvedModelSource, requestedIdentity)
    : requestedIdentity;

  useEffect(() => {
    if (resolvedModelSource === undefined) return;
    setAutomationForm((current) => {
      const currentIdentity = {
        provider: current.modelProvider,
        model: current.modelName,
      };
      const nextIdentity = resolvedModelSource
        ? reconcileAutomationModelIdentity(resolvedModelSource, currentIdentity)
        : { provider: '', model: '' };
      return current.modelProvider === nextIdentity.provider &&
        current.modelName === nextIdentity.model
        ? current
        : {
            ...current,
            modelProvider: nextIdentity.provider,
            modelName: nextIdentity.model,
          };
    });
  }, [resolvedModelSource, setAutomationForm]);

  const options: readonly AutomationModelOption[] =
    resolvedModelSource === null
      ? []
      : (resolvedModelSource?.options ?? [
          {
            ...selectedIdentity,
            name: selectedIdentity.model,
            providerName: selectedIdentity.provider,
          },
        ]);
  const providers = options.reduce<
    Array<{ provider: string; name: string; models: AutomationModelOption[] }>
  >((groups, option) => {
    const existing = groups.find((group) => group.provider === option.provider);
    if (existing) existing.models.push(option);
    else {
      groups.push({
        provider: option.provider,
        name: option.providerName,
        models: [option],
      });
    }
    return groups;
  }, []);
  const selectedValue = automationModelLabel(
    { modelProvider: selectedIdentity.provider, modelName: selectedIdentity.model },
    appSettings,
    resolvedModelSource
  );

  return (
    <span
      title={`${t.automationModel || 'Model'}: ${selectedValue}`}
      className="relative inline-flex h-8 shrink-0 items-center rounded-md hover:bg-control-hover"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="sr-only">{t.automationModel || 'Model'}</span>
      <button
        type="button"
        aria-label={t.automationModel || 'Model'}
        aria-expanded={isOpen}
        disabled={resolvedModelSource === null}
        onClick={(event) => {
          closeScheduleMenu();
          setAnchor(popoverAnchorFromTrigger(event.currentTarget, popoverWidth, { align: 'end' }));
          setOpenMenuId((current) => (current === 'model' ? null : 'model'));
        }}
        className="inline-flex h-8 max-w-40 items-center gap-1.5 rounded-md px-2 text-xs text-text-100 hover:bg-control-hover"
      >
        {Icon ? <Icon size={14} className="shrink-0 text-text-500" /> : null}
        <span className="truncate">{selectedValue}</span>
        <ChevronDown size={12} className="shrink-0 text-text-500" />
      </button>
      {isOpen && anchor ? (
        <div
          style={{ left: anchor.left, bottom: anchor.bottom, width: popoverWidth }}
          className="fixed z-[60] max-h-[360px] overflow-y-auto rounded-lg border border-border bg-panel p-1 text-sm shadow-popover"
        >
          <div className="px-2 py-1.5 text-xs text-text-500">{t.automationModel || 'Model'}</div>
          {providers.map((provider) => {
            return (
              <div key={provider.provider} className="py-1">
                <div className="px-2 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-text-500">
                  {provider.name}
                </div>
                {provider.models.map((model) => {
                  const isSelected =
                    selectedIdentity.provider === model.provider &&
                    selectedIdentity.model === model.model;
                  return (
                    <button
                      key={`${model.provider}\u0000${model.model}`}
                      type="button"
                      data-automation-model-option
                      data-automation-model-identity={`${model.provider}\u0000${model.model}`}
                      onClick={() => {
                        setAutomationForm((current: AutomationFormState) => ({
                          ...current,
                          modelProvider: model.provider,
                          modelName: model.model,
                        }));
                        setOpenMenuId(null);
                      }}
                      className={`flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
                        isSelected
                          ? 'bg-control-active text-text-100'
                          : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate">{model.name}</span>
                        <span className="block truncate text-[11px] text-text-500">
                          {model.model}
                        </span>
                      </span>
                      {isSelected ? (
                        <CheckCircle2 size={14} className="shrink-0 text-success" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// CompactToolbarItem
// ---------------------------------------------------------------------------

export function CompactToolbarItem({
  menuId,
  label,
  value,
  icon: Icon,
  t,
  openMenuId,
  setOpenMenuId,
  closeScheduleMenu,
}: {
  menuId: Exclude<ToolbarMenuId, 'model' | 'reasoning'>;
  label: string;
  value: string;
  icon?: ElementType;
  t: Record<string, string>;
  openMenuId: ToolbarMenuId | null;
  setOpenMenuId: Dispatch<SetStateAction<ToolbarMenuId | null>>;
  closeScheduleMenu: () => void;
}) {
  const isOpen = openMenuId === menuId;
  const options = toolbarMenus[menuId];
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const popoverWidth = 224;

  return (
    <span
      title={`${label}: ${value}`}
      className="relative inline-flex h-8 shrink-0 items-center rounded-md hover:bg-control-hover"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="sr-only">{label}</span>
      <button
        type="button"
        aria-label={label}
        aria-expanded={isOpen}
        onClick={(event) => {
          closeScheduleMenu();
          setAnchor(popoverAnchorFromTrigger(event.currentTarget, popoverWidth));
          setOpenMenuId((current) => (current === menuId ? null : menuId));
        }}
        className="inline-flex h-8 max-w-28 items-center gap-1.5 rounded-md px-2 text-xs text-text-100 hover:bg-control-hover"
      >
        {Icon ? <Icon size={14} className="shrink-0 text-text-500" /> : null}
        <span className="truncate">{value}</span>
        <ChevronDown size={12} className="shrink-0 text-text-500" />
      </button>
      {isOpen && anchor ? (
        <div
          style={{ left: anchor.left, bottom: anchor.bottom, width: popoverWidth }}
          className="fixed z-[60] rounded-lg border border-border bg-panel p-1 text-sm shadow-popover"
        >
          <div className="px-2 py-1.5 text-xs text-text-500">{label}</div>
          {options.map((option) => {
            const optionLabel = option.labelKey
              ? t[option.labelKey] || option.fallback
              : option.fallback;
            return (
              <button
                key={option.id}
                type="button"
                disabled={option.muted}
                onClick={() => setOpenMenuId(null)}
                className={`flex h-8 w-full items-center justify-between rounded-md px-2 text-left text-sm ${
                  option.selected
                    ? 'bg-control-active text-text-100'
                    : option.muted
                      ? 'cursor-default text-text-500 opacity-60'
                      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                }`}
              >
                <span className="truncate">{optionLabel}</span>
                {option.selected ? (
                  <CheckCircle2 size={14} className="shrink-0 text-success" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// CompactScheduleControl
// ---------------------------------------------------------------------------

export function CompactScheduleControl({
  t,
  automationForm,
  isOpen,
  setIsOpen,
  closeToolbarMenu,
  setAutomationForm,
}: {
  t: Record<string, string>;
  automationForm: AutomationFormState;
  isOpen: boolean;
  setIsOpen: Dispatch<SetStateAction<boolean>>;
  closeToolbarMenu: () => void;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
}) {
  const selectedMode = scheduleModeFromForm(automationForm);
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const popoverWidth = 256;
  const selectedLabel =
    t[scheduleModes.find((mode) => mode.id === selectedMode)?.labelKey || ''] ||
    scheduleModes.find((mode) => mode.id === selectedMode)?.fallback ||
    'Custom';

  const selectMode = (mode: ScheduleMode) => {
    if (mode === 'manual') {
      setAutomationForm((current: AutomationFormState) => ({
        ...current,
        schedule: 'manual',
        cronExpression: '',
        rrule: '',
      }));
    } else if (mode === 'scheduled') {
      setAutomationForm((current: AutomationFormState) => ({
        ...current,
        schedule: 'cron',
        rrule: '',
        cronExpression: current.cronExpression || '0 9 * * *',
      }));
    } else {
      setAutomationForm((current: AutomationFormState) => ({
        ...current,
        schedule: 'rrule',
        cronExpression: '',
        rrule:
          mode === 'custom'
            ? current.rrule || 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0'
            : rruleForScheduleMode(mode, {
                time: rruleTimeValue(current.rrule),
                weekday: rruleWeekdayValue(current.rrule),
              }),
      }));
    }
  };

  return (
    <span
      title={t.automationRepeats || 'Repeats'}
      className="relative inline-flex h-8 shrink-0 items-center rounded-md hover:bg-control-hover"
      onClick={(event) => event.stopPropagation()}
    >
      <span className="sr-only">{t.automationRepeats || 'Repeats'}</span>
      <button
        type="button"
        aria-label={t.automationRepeats || 'Repeats'}
        aria-expanded={isOpen}
        onClick={(event) => {
          closeToolbarMenu();
          setAnchor(popoverAnchorFromTrigger(event.currentTarget, popoverWidth));
          setIsOpen((current) => !current);
        }}
        className="inline-flex h-8 max-w-20 items-center gap-1 rounded-md px-2 text-xs text-text-100 hover:bg-control-hover"
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size={12} className="shrink-0 text-text-500" />
      </button>
      {isOpen && anchor ? (
        <div
          style={{ left: anchor.left, bottom: anchor.bottom, width: popoverWidth }}
          className="fixed z-[60] rounded-lg border border-border bg-panel p-2 text-sm shadow-popover"
        >
          <div className="grid gap-1">
            {scheduleModes.map((mode) => {
              const isSelected = selectedMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => selectMode(mode.id)}
                  className={`flex h-8 items-center justify-between rounded-md px-2 text-left text-sm ${
                    isSelected
                      ? 'bg-control-active text-text-100'
                      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
                  }`}
                >
                  <span>{t[mode.labelKey] || mode.fallback}</span>
                  {isSelected ? <CheckCircle2 size={14} className="text-success" /> : null}
                </button>
              );
            })}
          </div>
          <div className="mt-2 border-t border-border-subtle pt-2">
            <CompactScheduleDetailInput
              t={t}
              automationForm={automationForm}
              selectedMode={selectedMode}
              setAutomationForm={setAutomationForm}
            />
          </div>
        </div>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// CompactScheduleDetailInput
// ---------------------------------------------------------------------------

function CompactScheduleDetailInput({
  t,
  automationForm,
  selectedMode,
  setAutomationForm,
}: {
  t: Record<string, string>;
  automationForm: AutomationFormState;
  selectedMode: ScheduleMode;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
}) {
  if (selectedMode === 'manual') return null;

  if (selectedMode === 'hourly') {
    const parts = rruleParts(automationForm.rrule);
    return (
      <>
        <span className="text-xs text-text-500">{t.automationEvery || 'Every'}</span>
        <input
          value={parts.INTERVAL || '1'}
          aria-label={t.automationScheduleIntervalHours || 'Interval hours'}
          inputMode="numeric"
          onChange={(event) =>
            setAutomationForm((current: AutomationFormState) => ({
              ...current,
              schedule: 'rrule',
              rrule: rruleForScheduleMode('hourly', {
                hours: event.target.value.replaceAll(/[^0-9]/g, '') || '1',
              }),
            }))
          }
          className="h-6 w-9 rounded-md border border-border bg-control px-1 text-right text-xs text-text-100 outline-none"
        />
        <span className="text-xs text-text-500">h</span>
      </>
    );
  }

  if (selectedMode === 'daily' || selectedMode === 'weekdays') {
    return (
      <input
        type="time"
        value={rruleTimeValue(automationForm.rrule)}
        aria-label={t.automationScheduleTime || 'Time'}
        onChange={(event) =>
          setAutomationForm((current: AutomationFormState) => ({
            ...current,
            schedule: 'rrule',
            rrule: rruleForScheduleMode(selectedMode, { time: event.target.value }),
          }))
        }
        className="h-6 w-[4.6rem] rounded-md border border-border bg-control px-1 text-xs text-text-100 outline-none"
      />
    );
  }

  if (selectedMode === 'weekly') {
    return (
      <>
        <select
          value={rruleWeekdayValue(automationForm.rrule)}
          aria-label={t.automationScheduleWeekday || 'Day'}
          onChange={(event) =>
            setAutomationForm((current: AutomationFormState) => ({
              ...current,
              schedule: 'rrule',
              rrule: rruleForScheduleMode('weekly', {
                time: rruleTimeValue(current.rrule),
                weekday: event.target.value,
              }),
            }))
          }
          className="h-6 max-w-16 bg-transparent text-xs text-text-100 outline-none"
        >
          {Object.entries(weekdayNames).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <input
          type="time"
          value={rruleTimeValue(automationForm.rrule)}
          aria-label={t.automationScheduleTime || 'Time'}
          onChange={(event) =>
            setAutomationForm((current: AutomationFormState) => ({
              ...current,
              schedule: 'rrule',
              rrule: rruleForScheduleMode('weekly', {
                time: event.target.value,
                weekday: rruleWeekdayValue(current.rrule),
              }),
            }))
          }
          className="h-6 w-[4.6rem] rounded-md border border-border bg-control px-1 text-xs text-text-100 outline-none"
        />
      </>
    );
  }

  if (selectedMode === 'scheduled') {
    return (
      <CompactCronInput
        t={t}
        automationForm={automationForm}
        setAutomationForm={setAutomationForm}
      />
    );
  }

  return (
    <input
      value={automationForm.rrule}
      aria-label={t.automationScheduleCustomLabel || 'Custom RRULE'}
      onChange={(event) =>
        setAutomationForm((current: AutomationFormState) => ({
          ...current,
          schedule: 'rrule',
          rrule: event.target.value,
        }))
      }
      className="h-6 w-28 rounded-md border border-border bg-control px-1.5 font-mono text-xs text-text-100 outline-none"
      placeholder="RRULE:FREQ=MONTHLY;BYMONTHDAY=1"
    />
  );
}

// ---------------------------------------------------------------------------
// Schedule utilities (private to this module, consumed by CompactScheduleControl)
// ---------------------------------------------------------------------------

type ScheduleMode = 'manual' | 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'scheduled' | 'custom';

const weekdayNames: Record<string, string> = {
  SU: 'Sunday',
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
};

const everyDayCodes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const weekdayCodes = ['MO', 'TU', 'WE', 'TH', 'FR'];

const scheduleModes: Array<{ id: ScheduleMode; labelKey: string; fallback: string }> = [
  { id: 'manual', labelKey: 'automationScheduleModeManual', fallback: 'Manual' },
  { id: 'hourly', labelKey: 'automationScheduleModeHourly', fallback: 'Hourly' },
  { id: 'daily', labelKey: 'automationScheduleModeDaily', fallback: 'Daily' },
  { id: 'weekdays', labelKey: 'automationScheduleModeWeekdays', fallback: 'Weekdays' },
  { id: 'weekly', labelKey: 'automationScheduleModeWeekly', fallback: 'Weekly' },
  { id: 'scheduled', labelKey: 'automationScheduleModeScheduled', fallback: 'Scheduled' },
  { id: 'custom', labelKey: 'automationScheduleModeCustom', fallback: 'Custom' },
];

function rruleParts(rrule: string) {
  return Object.fromEntries(
    rrule
      .replace(/^RRULE:/, '')
      .split(';')
      .map((part) => {
        const [key, value = ''] = part.split('=');
        return [key, value];
      })
  );
}

function padTimePart(value: string | number) {
  return String(value).padStart(2, '0');
}

function rruleTimeValue(rrule?: string) {
  if (!rrule) return '09:00';
  const parts = rruleParts(rrule);
  return `${padTimePart(parts.BYHOUR || 9)}:${padTimePart(parts.BYMINUTE || 0)}`;
}

function rruleWeekdayValue(rrule?: string) {
  if (!rrule) return 'FR';
  const parts = rruleParts(rrule);
  return parts.BYDAY?.split(',').filter(Boolean)[0] || 'FR';
}

function sameDays(days: string[], expected: string[]) {
  return days.length === expected.length && expected.every((day) => days.includes(day));
}

function scheduleModeFromForm(form: AutomationFormState): ScheduleMode {
  if (form.schedule === 'manual') return 'manual';
  if (form.schedule === 'cron') return 'scheduled';
  if (form.schedule !== 'rrule') return 'custom';
  const parts = rruleParts(form.rrule);
  const days = parts.BYDAY?.split(',').filter(Boolean) ?? [];

  if (parts.FREQ === 'HOURLY') return 'hourly';
  if (parts.FREQ === 'DAILY') return 'daily';
  if (parts.FREQ === 'WEEKLY' && sameDays(days, everyDayCodes)) return 'daily';
  if (parts.FREQ === 'WEEKLY' && sameDays(days, weekdayCodes)) return 'weekdays';
  if (parts.FREQ === 'WEEKLY' && days.length === 1) return 'weekly';
  return 'custom';
}

function rruleForScheduleMode(
  mode: ScheduleMode,
  options: { hours?: string; time?: string; weekday?: string } = {}
) {
  const time = options.time || '09:00';
  const [hour = '09', minute = '00'] = time.split(':');

  if (mode === 'hourly') {
    return `FREQ=HOURLY;INTERVAL=${options.hours || '1'};BYMINUTE=0;BYDAY=${everyDayCodes.join(',')}`;
  }
  if (mode === 'daily') {
    return `FREQ=WEEKLY;BYDAY=${everyDayCodes.join(',')};BYHOUR=${Number(hour)};BYMINUTE=${Number(minute)}`;
  }
  if (mode === 'weekdays') {
    return `FREQ=WEEKLY;BYDAY=${weekdayCodes.join(',')};BYHOUR=${Number(hour)};BYMINUTE=${Number(minute)}`;
  }
  if (mode === 'weekly') {
    return `FREQ=WEEKLY;BYDAY=${options.weekday || 'FR'};BYHOUR=${Number(hour)};BYMINUTE=${Number(minute)}`;
  }
  return '';
}

// ---------------------------------------------------------------------------
// CompactCronInput — presets + free-form cron field
// ---------------------------------------------------------------------------

const cronPresets: Array<{ id: string; labelKey: string; fallback: string; expression: string }> = [
  {
    id: 'daily-9am',
    labelKey: 'automationCronDaily9am',
    fallback: 'Daily at 9:00 AM',
    expression: '0 9 * * *',
  },
  {
    id: 'weekdays-9am',
    labelKey: 'automationCronWeekdays9am',
    fallback: 'Weekdays at 9:00 AM',
    expression: '0 9 * * 1-5',
  },
  {
    id: 'hourly',
    labelKey: 'automationCronHourly',
    fallback: 'Every hour',
    expression: '0 * * * *',
  },
  {
    id: 'monday-9am',
    labelKey: 'automationCronMonday9am',
    fallback: 'Mondays at 9:00 AM',
    expression: '0 9 * * 1',
  },
  {
    id: 'first-of-month',
    labelKey: 'automationCronFirstOfMonth',
    fallback: '1st of month at 9:00 AM',
    expression: '0 9 1 * *',
  },
  {
    id: 'every-15min',
    labelKey: 'automationCronEvery15min',
    fallback: 'Every 15 minutes',
    expression: '*/15 * * * *',
  },
];

function CompactCronInput({
  t,
  automationForm,
  setAutomationForm,
}: {
  t: Record<string, string>;
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
}) {
  const currentExpr = automationForm.cronExpression || '0 9 * * *';
  const matchedPreset = cronPresets.find((p) => p.expression === currentExpr);

  return (
    <div className="flex flex-col gap-1.5" data-automation-cron-input>
      <select
        value={matchedPreset?.id ?? '__custom__'}
        aria-label={t.automationCronPreset || 'Preset'}
        onChange={(event) => {
          const preset = cronPresets.find((p) => p.id === event.target.value);
          if (preset) {
            setAutomationForm((current: AutomationFormState) => ({
              ...current,
              schedule: 'cron',
              cronExpression: preset.expression,
              rrule: '',
            }));
          }
        }}
        className="h-6 w-full rounded-md border border-border bg-control px-1.5 text-xs text-text-100 outline-none"
      >
        {cronPresets.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {t[preset.labelKey] || preset.fallback}
          </option>
        ))}
        <option value="__custom__">{t.automationCronCustom || 'Custom expression...'}</option>
      </select>
      {!matchedPreset && (
        <input
          value={currentExpr}
          aria-label={t.automationCronExpression || 'Cron expression'}
          placeholder="0 9 * * 1-5"
          onChange={(event) =>
            setAutomationForm((current: AutomationFormState) => ({
              ...current,
              schedule: 'cron',
              cronExpression: event.target.value,
              rrule: '',
            }))
          }
          className="h-6 w-full rounded-md border border-border bg-control px-1.5 font-mono text-xs text-text-100 outline-none placeholder:text-text-500"
        />
      )}
      {matchedPreset && <span className="font-mono text-[11px] text-text-500">{currentExpr}</span>}
    </div>
  );
}
