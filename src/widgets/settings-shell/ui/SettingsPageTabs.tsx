import type { KeyboardEvent } from 'react';
import type { SettingsDestination, SettingsView } from '../model/types';
import type { SettingsPageTab } from '../model/settings-pages';

export function SettingsPageTabs({
  tabs,
  activeView,
  labels,
  onNavigate,
}: {
  tabs: SettingsPageTab[];
  activeView: SettingsView;
  labels: Record<string, string>;
  onNavigate(destination: SettingsDestination): void;
}) {
  if (tabs.length < 2) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    );
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    const next =
      event.key === 'ArrowRight'
        ? (current + 1) % buttons.length
        : event.key === 'ArrowLeft'
          ? (current - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
    buttons[next]?.click();
  };
  return (
    <div
      role="tablist"
      aria-label={labels.settings}
      onKeyDown={onKeyDown}
      className="mb-[var(--settings-section-gap)] flex gap-1 overflow-x-auto border-b border-[var(--oria-border-hairline)] pb-2"
    >
      {tabs.map((tab) => (
        <button
          key={tab.view}
          type="button"
          role="tab"
          id={`settings-tab-${tab.view}`}
          data-settings-tab={tab.view}
          aria-selected={activeView === tab.view}
          aria-controls="settings-tab-panel"
          tabIndex={activeView === tab.view ? 0 : -1}
          onClick={() => onNavigate({ kind: 'internal', view: tab.view })}
          className={`shrink-0 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 ${activeView === tab.view ? 'bg-control-hover text-text-100' : 'text-text-400 hover:bg-control-hover hover:text-text-200'}`}
        >
          {labels[tab.labelKey] ?? tab.labelKey}
        </button>
      ))}
    </div>
  );
}
