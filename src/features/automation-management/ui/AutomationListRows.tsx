import type { Dispatch, SetStateAction } from 'react';
import { MoreHorizontal, Pause, Pencil, Play, Trash2 } from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { AutomationItem, AutomationModelSource } from '../model';
import {
  automationIcon,
  automationStateLabel,
  scheduleLabel,
  relativeRunDate,
} from '../data/scheduleUtils';
import { automationModelLabel, automationStrategyLabel } from './CompactToolbarControls';
import { AutomationFact } from './AutomationPrimitives';

interface AutomationListRowsProps {
  t: Record<string, string>;
  appSettings: AppSettings;
  modelSource?: AutomationModelSource | null;
  items: AutomationItem[];
  isPausedSection?: boolean;
  selectedAutomation: AutomationItem | null;
  healthStatuses: Record<string, 'healthy' | 'stale' | 'dead'>;
  rowMenuId: string | null;
  setRowMenuId: Dispatch<SetStateAction<string | null>>;
  selectAutomation: (item: AutomationItem) => void;
  editAutomation: (item: AutomationItem) => void;
  runAutomation: (id: string) => Promise<void>;
  removeAutomation: (id: string) => Promise<void>;
  setAutomationEnabled: (id: string, enabled: boolean) => Promise<void>;
}

export function AutomationListRows({
  t,
  appSettings,
  modelSource,
  items,
  isPausedSection = false,
  selectedAutomation,
  healthStatuses,
  rowMenuId,
  setRowMenuId,
  selectAutomation,
  editAutomation,
  runAutomation,
  removeAutomation,
  setAutomationEnabled,
}: AutomationListRowsProps) {
  if (items.length === 0) return null;

  return (
    <section className="space-y-1.5">
      <div className="px-1 text-sm font-medium text-text-500">
        {isPausedSection
          ? t.inboxAutomationsPaused || t.automationStatusPaused || 'Paused'
          : t.inboxAutomationsCurrent || 'Current'}
      </div>
      <div className="space-y-1" role="list">
        {items.map((item) => {
          const Icon = automationIcon(item);
          const selected = selectedAutomation?.id === item.id;
          const health = healthStatuses[item.id];
          const isMenuOpen = rowMenuId === item.id;
          const rowRightText = item.enabled
            ? scheduleLabel(t, item)
            : t.automationStatusPaused || 'Paused';
          const itemHistory = (item.runHistory ?? []).slice(0, 4);

          return (
            <div key={item.id} role="listitem" className="rounded-lg">
              <div
                tabIndex={0}
                onClick={() => selectAutomation(item)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    selectAutomation(item);
                  }
                }}
                className={`group flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                  selected ? 'bg-control-hover text-text-100' : 'text-text-300 hover:bg-control'
                }`}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center text-text-500">
                  <Icon size={15} className={item.status === 'running' ? 'animate-spin' : ''} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base text-text-100">{item.name}</span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-2 text-sm text-text-500">
                    <span className="truncate">{t.automationLocal || 'Local'}</span>
                    <span className="shrink-0">{automationStrategyLabel(t, item)}</span>
                    {health ? (
                      <span className="shrink-0">
                        {health === 'healthy'
                          ? t.healthHealthy || 'Healthy'
                          : health === 'stale'
                            ? t.healthStale || 'Stale'
                            : t.healthDead || 'Dead'}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="relative flex min-w-[104px] shrink-0 justify-end text-sm text-text-500">
                  <span
                    className={`whitespace-nowrap ${isMenuOpen ? 'opacity-0' : 'group-hover:opacity-0'}`}
                  >
                    {rowRightText}
                  </span>
                  <span
                    className={`absolute inset-y-0 right-0 flex items-center gap-2 ${
                      isMenuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      title={t.automationRunNow}
                      aria-label={t.automationRunNow}
                      onClick={(event) => {
                        event.stopPropagation();
                        void runAutomation(item.id);
                      }}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100"
                    >
                      <Play size={14} />
                    </button>
                    <button
                      type="button"
                      title={t.inboxAutomationsMoreOptions || 'More options'}
                      aria-label={t.inboxAutomationsMoreOptions || 'More options'}
                      onClick={(event) => {
                        event.stopPropagation();
                        setRowMenuId((current) => (current === item.id ? null : item.id));
                      }}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100"
                    >
                      <MoreHorizontal size={14} />
                    </button>
                    {isMenuOpen ? (
                      <div
                        className="absolute right-0 top-7 z-menu w-40 rounded-lg border border-border bg-panel p-1 shadow-popover"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setRowMenuId(null);
                            editAutomation(item);
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          <Pencil size={14} />
                          {t.automationEdit}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRowMenuId(null);
                            void setAutomationEnabled(item.id, !item.enabled);
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          {item.enabled ? <Pause size={14} /> : <Play size={14} />}
                          {item.enabled
                            ? t.pauseAutomation || 'Pause'
                            : t.resumeAutomation || 'Resume'}
                        </button>
                        <div className="my-1 h-px bg-border-subtle" />
                        <button
                          type="button"
                          onClick={() => {
                            setRowMenuId(null);
                            void removeAutomation(item.id);
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-danger hover:bg-control-hover"
                        >
                          <Trash2 size={14} />
                          {t.pluginRemove}
                        </button>
                      </div>
                    ) : null}
                  </span>
                </span>
              </div>
              {selected ? (
                <div className="mx-8 mb-2 mt-1 rounded-lg border border-border-subtle bg-panel px-3 py-3 shadow-control">
                  <p className="line-clamp-3 text-base leading-5 text-text-400">
                    {item.agentPrompt || item.description || item.command}
                  </p>
                  <div className="mt-3 grid gap-x-4 gap-y-2 text-sm text-text-500 min-[820px]:grid-cols-3">
                    <AutomationFact
                      label={t.automationStatus || 'Status'}
                      value={automationStateLabel(t, item)}
                    />
                    <AutomationFact
                      label={t.automationRepeats || 'Repeats'}
                      value={scheduleLabel(t, item)}
                    />
                    <AutomationFact
                      label={t.automationModel || 'Model'}
                      value={automationModelLabel(item, appSettings, modelSource)}
                    />
                    <AutomationFact
                      label={t.automationReasoning || 'Reasoning'}
                      value={automationStrategyLabel(t, item)}
                    />
                    <AutomationFact
                      label={t.automationNextRun || 'Next run'}
                      value={relativeRunDate(t, item.nextRunAt) || rowRightText}
                    />
                    <AutomationFact
                      label={t.automationLastRun || 'Last run'}
                      value={
                        relativeRunDate(t, item.lastRunAt) || t.automationNoHistory || 'No runs yet'
                      }
                    />
                  </div>
                  <div className="mt-3 border-t border-border-subtle pt-2">
                    <div className="mb-1 text-sm font-medium text-text-500">
                      {t.automationPreviousRuns || 'Previous runs'}
                    </div>
                    {itemHistory.length > 0 ? (
                      <div className="space-y-1">
                        {itemHistory.map((run) => (
                          <div
                            key={run.id}
                            className="flex h-7 items-center gap-2 rounded-md px-1 text-sm text-text-500"
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                run.status === 'success'
                                  ? 'bg-success'
                                  : run.status === 'error'
                                    ? 'bg-danger'
                                    : 'bg-text-500'
                              }`}
                            />
                            <span className="min-w-0 flex-1 truncate text-text-300">
                              {run.error || run.output || item.name}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {relativeRunDate(t, run.startedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-sm text-text-500">{t.automationNoHistory}</div>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
