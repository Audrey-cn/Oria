import { OriaMemoryStarmapIcon, OriaModelsLatticeIcon } from '../../../shared/ui/OriaShellIcons';
import {
  Bell,
  Clock3,
  FolderKanban,
  LockKeyhole,
  MessagesSquare,
  Package,
  Shield,
  Smartphone,
  Terminal,
  Workflow,
  Wrench,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { KeyboardEvent } from 'react';

import { settingsPageFor } from '../model/settings-pages';
import type { SettingsDestination, SettingsNavGroup } from '../model/types';
import {
  CodexAgentIcon,
  CodexBackArrowIcon,
  CodexBrowserUseIcon,
  CodexComputerUseIcon,
  CodexGitSettingsIcon,
  CodexAppearanceIcon,
  CodexDataControlsIcon,
  CodexGeneralSettingsIcon,
  CodexKeyboardShortcutsIcon,
  CodexLocalEnvironmentsIcon,
  CodexMcpSettingsIcon,
  CodexPluginsSettingsIcon,
  CodexUsageIcon,
  CodexVoiceIcon,
  CodexWorktreesIcon,
} from './CodexSettingsSectionIcons';

// 语义映射视图用 Codex 逐字转录图标（契约 §5）；NC 特有视图保留 lucide 回退。
const CODEX_NAV_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  general: CodexGeneralSettingsIcon,
  appearance: CodexAppearanceIcon,
  agents: CodexAgentIcon,
  shortcuts: CodexKeyboardShortcutsIcon,
  'skills-plugins': CodexPluginsSettingsIcon,
  mcp: CodexMcpSettingsIcon,
  browser: CodexBrowserUseIcon,
  'computer-use': CodexComputerUseIcon,
  git: CodexGitSettingsIcon,
  worktrees: CodexWorktreesIcon,
  usage: CodexUsageIcon,
  voice: CodexVoiceIcon,
  environments: CodexLocalEnvironmentsIcon,
  'archived-chats': CodexDataControlsIcon,
};

// NC 特有视图（Codex 无对应域）。
const SETTINGS_NAV_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  'pocket-server': Smartphone,
  notifications: Bell,
  models: OriaModelsLatticeIcon,
  'engines-routing': Workflow,
  engines: Workflow,
  routing: Workflow,
  permissions: LockKeyhole,
  'memory-context': OriaMemoryStarmapIcon,
  'data-privacy': Shield,
  automations: Clock3,
  'projects-workspaces': FolderKanban,
  'terminal-execution': Terminal,
  'agent-channels': MessagesSquare,
  artifacts: Package,
  maintenance: Wrench,
};

/** 导航/搜索结果共用的视图图标解析（Codex 优先，NC 特有回退 lucide）。 */
export function settingsNavIconFor(view: string): ComponentType<{ className?: string }> {
  return CODEX_NAV_ICONS[view] ?? SETTINGS_NAV_ICONS[view] ?? CodexGeneralSettingsIcon;
}

interface SettingsNavigationProps {
  groups: SettingsNavGroup[];
  active: SettingsDestination;
  labels: { settings: string };
  onNavigate(destination: SettingsDestination): void;
}

export function sameDestination(left: SettingsDestination, right: SettingsDestination): boolean {
  if (left.kind === 'internal' && right.kind === 'internal') return left.view === right.view;
  if (left.kind === 'capability' && right.kind === 'capability') return left.page === right.page;
  return false;
}

export function settingsNavItemClassName(active: boolean): string {
  return `relative flex min-h-[34px] w-full cursor-pointer items-center gap-2.5 rounded-[10px] border border-transparent px-3 py-1.5 text-left text-sm font-medium transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-reduce:transition-none ${
    active
      ? 'bg-control-hover text-text-100 dark:bg-white/[0.045]'
      : 'text-text-300 hover:bg-control-hover hover:text-text-100'
  }`;
}

export const settingsNavIconSlotClassName = 'flex w-[18px] shrink-0 items-center justify-center';

export const settingsReturnActionClassName =
  'flex items-center gap-2.5 rounded-[10px] text-text-300 transition-colors hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-reduce:transition-none';

export function SettingsBackButton({ label, onBack }: { label: string; onBack(): void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onBack}
      data-settings-back-button
      className={`no-drag mb-2 min-h-[34px] w-full border border-transparent px-3 text-left text-[13px] font-medium ${settingsReturnActionClassName}`}
    >
      <span className={settingsNavIconSlotClassName}>
        <CodexBackArrowIcon aria-hidden="true" className="icon-xs shrink-0" />
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

export function SettingsNavigation({
  groups,
  active,
  labels,
  onNavigate,
}: SettingsNavigationProps) {
  const items = groups.flatMap((group) => group.items);
  const activeId =
    active.kind === 'internal'
      ? settingsPageFor(active.view)
      : items.find((item) => sameDestination(active, item.destination))?.id;
  const focusableId =
    activeId !== 'about' && items.some((item) => item.id === activeId) ? activeId : items[0]?.id;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-settings-nav-item]')
    ).filter((button) => !button.disabled);
    const currentIndex = buttons.indexOf(event.target as HTMLButtonElement);
    if (currentIndex < 0) return;

    const targetIndex =
      event.key === 'ArrowDown'
        ? (currentIndex + 1) % buttons.length
        : event.key === 'ArrowUp'
          ? (currentIndex - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : undefined;
    if (targetIndex === undefined) return;
    event.preventDefault();
    buttons.forEach((button, index) => {
      button.tabIndex = index === targetIndex ? 0 : -1;
    });
    buttons[targetIndex]?.focus();
  };

  return (
    <nav
      aria-label={labels.settings}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 select-none flex-col gap-5"
    >
      {groups.map((group) => (
        <section key={group.id} data-settings-nav-group={group.id} className="flex flex-col">
          <h2
            data-settings-nav-group-label={group.id}
            className={`min-w-0 select-none px-3 text-[10px] font-semibold uppercase leading-4 tracking-[0.06em] text-text-500`}
          >
            {group.label}
          </h2>
          <div className="flex flex-col gap-1 pt-2">
            {group.items.map((item) => {
              const isActive =
                active.kind === 'internal'
                  ? settingsPageFor(active.view) === item.id
                  : sameDestination(active, item.destination);
              const CodexIcon = CODEX_NAV_ICONS[item.id];
              const LucideIcon = SETTINGS_NAV_ICONS[item.id];
              const Icon = CodexIcon ?? LucideIcon ?? CodexGeneralSettingsIcon;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-settings-nav-item={item.id === 'about' ? undefined : item.id}
                  data-settings-utility-item={item.id === 'about' ? 'about' : undefined}
                  aria-current={isActive ? 'page' : undefined}
                  tabIndex={item.id === 'about' || item.id === focusableId ? 0 : -1}
                  onClick={() => onNavigate(item.destination)}
                  className={
                    settingsNavItemClassName(isActive) +
                    (item.id === 'about' ? ' mt-1 text-xs' : '')
                  }
                >
                  <span className={settingsNavIconSlotClassName}>
                    {/* Codex icon-sm = 18px，随行文字主色（激活 text-codex-icon-active ≈ 主色）。 */}
                    <Icon aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
                  </span>
                  <span className="min-w-0 truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </nav>
  );
}
