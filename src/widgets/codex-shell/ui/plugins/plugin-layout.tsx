/**
 * Layout, structural, and dropdown components for the plugin pages.
 * Extracted from shared.tsx to keep that file under the 600-line target.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Code2,
  Container,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Monitor,
  Plus,
  Search,
  Terminal,
  Upload,
  X,
  Zap,
  Puzzle,
} from 'lucide-react';
import type {
  CodexBrowseFilterOption,
  CodexPluginIconBrand,
  CodexPluginIconView,
  CodexPluginIncludeItemView,
} from './plugin-page-types';
import type { PluginPanelCopy } from './shared';
import {
  getPluginPanelCopy,
  PAGE_BUTTON_CLASSES,
  PRIMARY_BUTTON_CLASSES,
  CODEX_TOP_BUTTON_CLASSES,
  MENU_ITEM_CLASSES,
  ICON_BUTTON_CLASSES,
  pluginCommonLabel,
  pluginActionLabel,
} from './shared';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import { ConnectorBrandIcon } from '../../../../shared/ui/BrandServiceIcons';

// ─── Dismissable Layer Hook ───

export function useDismissableLayer(
  open: boolean,
  onClose: () => void,
  ref: RefObject<HTMLElement | null>
) {
  useEscapeDismissLayer({ enabled: open, onDismiss: onClose, priority: 400 });

  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ref.current?.contains(target)) return;
      onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [onClose, open, ref]);
}

export function useMenuListFocus(
  open: boolean,
  _onClose: () => void,
  ref: RefObject<HTMLElement | null>
) {
  useEffect(() => {
    if (!open) return undefined;
    const menu = ref.current;
    if (!menu) return undefined;
    const focusableItems = () =>
      Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));

    window.requestAnimationFrame(() => {
      focusableItems()[0]?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      const items = focusableItems();
      if (items.length === 0) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(currentIndex + 1) % items.length]?.focus();
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(currentIndex - 1 + items.length) % items.length]?.focus();
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };

    menu.addEventListener('keydown', handleKeyDown);
    return () => menu.removeEventListener('keydown', handleKeyDown);
  }, [open, ref]);
}

// ─── Page Header ───

export function PageHeader({
  title,
  actions,
  onBack,
  onClose,
  labels,
}: {
  title: string;
  actions?: ReactNode;
  onBack?: () => void;
  onClose: () => void;
  labels?: Pick<PluginPanelCopy, 'back' | 'backToChat'>;
}) {
  const copy = labels ?? getPluginPanelCopy();
  return (
    <div
      data-codex-plugin-page-header
      className="draggable flex h-14 shrink-0 items-center justify-between border-b border-border-subtle px-4"
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-label={onBack ? copy.back : copy.backToChat}
          onClick={onBack ?? onClose}
          className={`no-drag ${ICON_BUTTON_CLASSES}`}
        >
          <ArrowLeft size={16} />
        </button>
        <h1 className="truncate text-[15px] font-semibold text-text-100">{title}</h1>
      </div>
      {actions && <div className="no-drag flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

// ─── Browse Tabs (Plugins/Skills) ───

export type BrowseTab = 'plugins' | 'skills';

export function BrowseTabs({
  currentTab,
  onSelectTab,
}: {
  currentTab: BrowseTab;
  onSelectTab: (tab: BrowseTab) => void;
}) {
  return (
    <div
      data-codex-browse-tabs
      className="inline-flex h-9 items-center gap-0.5 rounded-lg border border-border-subtle bg-bg-100 p-0.5 shadow-control"
    >
      {[
        { id: 'plugins' as const, label: 'Plugins' },
        { id: 'skills' as const, label: 'Skills' },
      ].map((tab) => (
        <button
          key={tab.id}
          type="button"
          data-codex-browse-tab={tab.id}
          aria-current={currentTab === tab.id ? 'page' : undefined}
          onClick={() => onSelectTab(tab.id)}
          className={`inline-flex h-7 min-w-[74px] items-center justify-center rounded-md px-2.5 text-[14px] transition-colors ${
            currentTab === tab.id
              ? 'bg-control-active text-text-100 shadow-control'
              : 'text-text-400 hover:bg-control-hover hover:text-text-100'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

// ─── Search Box ───

export function SearchBox({
  value,
  onChange,
  placeholder,
  className = '',
  variant = 'default',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  variant?: 'default' | 'codex';
}) {
  const isCodex = variant === 'codex';
  return (
    <div className={`relative w-full ${isCodex ? '' : 'max-w-[360px]'} ${className}`}>
      <Search
        size={16}
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-text-500 ${
          isCodex ? 'left-3.5' : 'left-3'
        }`}
      />
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className={`w-full border border-border-subtle bg-bg-100 text-text-100 outline-none transition-colors placeholder:text-text-500 focus:border-border-strong ${
          isCodex
            ? 'h-9 rounded-lg pl-10 pr-3.5 text-[14px] shadow-control'
            : 'h-9 rounded-md pl-9 pr-3 text-[14px]'
        }`}
      />
    </div>
  );
}

// ─── Detail Section ───

export function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold uppercase text-text-500">{title}</h2>
      <div className="rounded-lg border border-border-subtle bg-bg-100 p-3.5 shadow-control">
        {children}
      </div>
    </section>
  );
}

export function InfoRows({ rows }: { rows: Array<{ label: string; value: string }> }) {
  return (
    <div className="divide-y divide-border-subtle">
      {rows.map((row) => (
        <div
          key={row.label}
          className="grid gap-1 py-2 text-sm first:pt-0 last:pb-0 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-4"
        >
          <div className="text-text-500">{row.label}</div>
          <div className="min-w-0 truncate text-text-200">{row.value}</div>
        </div>
      ))}
    </div>
  );
}

// ─── Icon Tile ───

export function IconTile({
  tone,
  large = false,
  children,
}: {
  tone: 'neutral' | 'accent';
  large?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-md ${
        large ? 'h-9 w-9' : 'h-8 w-8'
      } ${tone === 'accent' ? 'bg-accent/10 text-accent' : 'bg-control text-text-400'}`}
    >
      {children}
    </div>
  );
}

// ─── Plugin Logo ───

export function PluginLogo({
  icon,
  small = false,
  large = false,
}: {
  icon: CodexPluginIconView;
  small?: boolean;
  large?: boolean;
}) {
  const toneClasses: Record<CodexPluginIconView['tone'], string> = {
    blue: 'border-blue-500/20 bg-blue-500/10 text-blue-600',
    green: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600',
    purple: 'border-violet-500/20 bg-violet-500/10 text-violet-600',
    orange: 'border-amber-500/25 bg-amber-500/10 text-amber-700',
    gray: 'border-border-subtle bg-bg-200 text-text-300',
  };
  const FallbackIcon = icon.brand ? pluginFallbackIcons[icon.brand] : undefined;
  const iconSize = large ? 20 : small ? 16 : 18;

  return (
    <span
      data-codex-plugin-icon={icon.kind}
      data-codex-plugin-icon-brand={icon.brand}
      aria-label={icon.label}
      className={`flex shrink-0 items-center justify-center rounded-md border font-semibold ${
        large ? 'h-10 w-10 text-xs' : small ? 'h-7 w-7 text-[11px]' : 'h-8 w-8 text-xs'
      } ${toneClasses[icon.tone]}`}
    >
      <ConnectorBrandIcon
        id={icon.brand ?? ''}
        size={iconSize}
        fallback={
          FallbackIcon ? <FallbackIcon size={iconSize} aria-hidden="true" /> : icon.initials
        }
      />
    </span>
  );
}

const pluginFallbackIcons: Partial<Record<CodexPluginIconBrand, typeof Monitor>> = {
  'computer-use': Monitor,
  vscode: Code2,
  terminal: Terminal,
  database: Database,
  docker: Container,
  csv: FileSpreadsheet,
  testing: FileText,
  latex: FileText,
};

// ─── Plugin Status Badge ───

export function PluginStatusBadge({
  installed,
  enabled,
  labels,
}: {
  installed: boolean;
  enabled: boolean;
  labels?: Pick<PluginPanelCopy, 'available' | 'enabled' | 'disabled'>;
}) {
  const copy = labels ?? getPluginPanelCopy();
  const status = !installed ? 'available' : enabled ? 'enabled' : 'disabled';
  const label = !installed ? copy.available : enabled ? copy.enabled : copy.disabled;
  const tone = !installed
    ? 'border-blue-500/20 bg-blue-500/10 text-blue-700'
    : enabled
      ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700'
      : 'border-border-subtle bg-control text-text-500';

  return (
    <span
      data-codex-plugin-detail-status={status}
      className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${tone}`}
    >
      {label}
    </span>
  );
}

// ─── Empty Panel ───

export function EmptyPanel({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
}) {
  return (
    <div
      data-codex-empty-state
      className="flex min-h-[170px] flex-col items-center justify-center rounded-lg border border-dashed border-border-subtle bg-bg-100 px-6 py-10 text-center text-text-500"
    >
      {icon}
      <p className="mt-3 text-sm font-medium text-text-300">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-sm leading-5 text-text-500">{description}</p>
      )}
      {action && (
        <button
          type="button"
          data-codex-empty-state-action
          onClick={action.onClick}
          className={`${PAGE_BUTTON_CLASSES} mt-4`}
        >
          <X size={16} />
          <span>{action.label}</span>
        </button>
      )}
    </div>
  );
}

// ─── Create Dropdown ───

export function CreateDropdown({
  onCreatePlugin,
  onCreateSkill,
  onAddLocalPlugin,
  tone = 'primary',
  labels,
}: {
  onCreatePlugin: () => void;
  onCreateSkill?: () => void;
  onAddLocalPlugin?: () => void;
  tone?: 'primary' | 'secondary';
  labels?: {
    create: string;
    createPlugin: string;
    createSkill: string;
    addLocalPlugin?: string;
  };
}) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setIsOpen(false), []);
  useDismissableLayer(isOpen, closeMenu, menuRef);
  useMenuListFocus(isOpen, closeMenu, menuRef);
  const copy = labels ?? {
    create: 'Create',
    createPlugin: 'Create plugin',
    createSkill: 'Create skill',
    addLocalPlugin: 'Add local plugin',
  };
  const buttonClasses =
    tone === 'secondary'
      ? CODEX_TOP_BUTTON_CLASSES
      : `${PAGE_BUTTON_CLASSES} ${PRIMARY_BUTTON_CLASSES}`;

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((value) => !value)}
        className={buttonClasses}
      >
        <span>{copy.create}</span>
        <ChevronDown size={14} />
      </button>
      <div
        data-codex-create-menu
        role="menu"
        className={`absolute right-0 top-11 z-10 min-w-[190px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
          isOpen ? '' : 'hidden'
        }`}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setIsOpen(false);
            onCreatePlugin();
          }}
          className={MENU_ITEM_CLASSES}
        >
          <Puzzle size={15} />
          <span>{copy.createPlugin}</span>
        </button>
        {onCreateSkill && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setIsOpen(false);
              onCreateSkill();
            }}
            className={MENU_ITEM_CLASSES}
          >
            <Zap size={15} />
            <span>{copy.createSkill}</span>
          </button>
        )}
        {onAddLocalPlugin && (
          <>
            <div className="my-1 h-px bg-border-subtle" />
            <button
              type="button"
              role="menuitem"
              data-codex-install-local-plugin
              onClick={() => {
                setIsOpen(false);
                onAddLocalPlugin();
              }}
              className={MENU_ITEM_CLASSES}
            >
              <Upload size={15} />
              <span>{copy.addLocalPlugin ?? 'Add local plugin'}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ─── Browse Marketplace Dropdown ───

export function BrowseMarketplaceDropdown({
  options,
  selectedOption,
  onAddMarketplace,
  variant = 'default',
  labels,
}: {
  options: CodexBrowseFilterOption[];
  selectedOption: CodexBrowseFilterOption;
  onAddMarketplace: () => void;
  variant?: 'default' | 'codex';
  labels?: Pick<PluginPanelCopy, 'addMore'>;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setIsOpen(false), []);
  useDismissableLayer(isOpen, closeMenu, menuRef);
  useMenuListFocus(isOpen, closeMenu, menuRef);
  const isCodex = variant === 'codex';
  const buttonClasses = isCodex
    ? `${CODEX_TOP_BUTTON_CLASSES} max-w-60 justify-start`
    : `${PAGE_BUTTON_CLASSES} max-w-56 justify-start`;

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        data-codex-marketplace-filter
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((value) => !value)}
        className={buttonClasses}
      >
        <span className="truncate">
          {!isCodex && selectedOption.count != null
            ? `${selectedOption.label} ${selectedOption.count}`
            : selectedOption.label}
        </span>
        <ChevronDown size={14} className="shrink-0" />
      </button>
      <div
        data-codex-marketplace-filter-menu
        role="menu"
        className={`absolute right-0 z-10 min-w-[220px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
          isCodex ? 'top-11' : 'top-9'
        } ${isOpen ? '' : 'hidden'}`}
      >
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="menuitem"
            className={MENU_ITEM_CLASSES}
            onClick={closeMenu}
          >
            <Check size={15} className={option.id === selectedOption.id ? '' : 'invisible'} />
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.count != null && <span className="text-xs text-text-500">{option.count}</span>}
          </button>
        ))}
        <div className="my-1 h-px bg-border-subtle" />
        <button
          type="button"
          role="menuitem"
          data-codex-add-marketplace
          onClick={() => {
            setIsOpen(false);
            onAddMarketplace();
          }}
          className={MENU_ITEM_CLASSES}
        >
          <Plus size={15} />
          <span>{labels?.addMore ?? 'Add more'}</span>
        </button>
      </div>
    </div>
  );
}

// ─── Browse Category Dropdown ───

export function BrowseCategoryDropdown({
  options,
  selectedOption,
  onSelect,
  variant = 'default',
  labels,
}: {
  options: CodexBrowseFilterOption[];
  selectedOption: CodexBrowseFilterOption;
  onSelect: (id: string) => void;
  variant?: 'default' | 'codex';
  labels?: Pick<PluginPanelCopy, 'category'> & { chooseCategory?: string };
}) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setIsOpen(false), []);
  useDismissableLayer(isOpen, closeMenu, menuRef);
  useMenuListFocus(isOpen, closeMenu, menuRef);
  const buttonClasses =
    variant === 'codex'
      ? `${CODEX_TOP_BUTTON_CLASSES} max-w-48 justify-start`
      : `${PAGE_BUTTON_CLASSES} max-w-48 justify-start`;

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        data-codex-category-filter
        aria-haspopup="menu"
        aria-label={labels?.chooseCategory ?? 'Choose a category'}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((value) => !value)}
        className={buttonClasses}
      >
        <span className="truncate">{selectedOption.label}</span>
        <ChevronDown size={14} className="shrink-0" />
      </button>
      <div
        data-codex-category-filter-menu
        role="menu"
        className={`absolute right-0 z-10 min-w-[190px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
          variant === 'codex' ? 'top-11' : 'top-9'
        } ${isOpen ? '' : 'hidden'}`}
      >
        <div className="px-2 py-1.5 text-xs font-medium text-text-500">
          {labels?.category ?? 'Category'}
        </div>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="menuitem"
            onClick={() => {
              onSelect(option.id);
              setIsOpen(false);
            }}
            className={MENU_ITEM_CLASSES}
          >
            <Check size={15} className={option.id === selectedOption.id ? '' : 'invisible'} />
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.count != null && <span className="text-xs text-text-500">{option.count}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Plugin Include Sections ───

export function PluginIncludeSections({
  items,
  onOpenItem,
  labels,
}: {
  items: CodexPluginIncludeItemView[];
  onOpenItem: (item: CodexPluginIncludeItemView) => void;
  labels?: PluginPanelCopy;
}) {
  const copy = labels ?? getPluginPanelCopy();
  const sections: Array<{
    id: string;
    title: string;
    kinds: CodexPluginIncludeItemView['kind'][];
  }> = [
    { id: 'apps', title: copy.appsAndExtensions, kinds: ['app', 'browser-extension'] },
    { id: 'skills', title: copy.skills, kinds: ['skill'] },
    { id: 'mcps', title: copy.mcps, kinds: ['mcp'] },
    { id: 'tools', title: copy.tools, kinds: ['tool'] },
    { id: 'commands', title: copy.commands, kinds: ['command'] },
  ];
  const visibleSections = sections
    .map((section) => ({
      ...section,
      items: items.filter((item) => section.kinds.includes(item.kind)),
    }))
    .filter((section) => section.items.length > 0);

  if (visibleSections.length === 0) {
    return <div className="text-sm text-text-500">{copy.noIncludedCapabilities}</div>;
  }

  return (
    <div data-codex-detail-includes className="flex flex-col gap-4">
      {visibleSections.map((section) => (
        <section key={section.id} data-codex-detail-include-section={section.id}>
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase text-text-500">{section.title}</h3>
            <span className="text-xs text-text-500">{section.items.length}</span>
          </div>
          <div className="overflow-hidden rounded-lg border border-border-subtle bg-bg-100">
            {section.items.map((item) => (
              <PluginIncludeRow key={item.id} item={item} labels={copy} onOpenItem={onOpenItem} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function PluginIncludeRow({
  item,
  onOpenItem,
  labels,
}: {
  item: CodexPluginIncludeItemView;
  onOpenItem: (item: CodexPluginIncludeItemView) => void;
  labels?: PluginPanelCopy;
}) {
  const copy = labels ?? getPluginPanelCopy();
  const isActionable = item.actionLabel !== 'Included';
  const statusLabel = pluginCommonLabel(item.statusLabel, copy);
  const actionLabel = pluginActionLabel(item.actionLabel, copy);

  return (
    <div
      data-codex-detail-include-item={item.kind}
      className="flex min-w-0 items-center gap-3 border-b border-border-subtle px-3 py-3 last:border-b-0"
    >
      <PluginLogo icon={item.icon} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <div className="truncate text-sm font-medium text-text-100">{item.title}</div>
          <span className="shrink-0 rounded border border-border-subtle px-1.5 py-0.5 text-[11px] text-text-500">
            {statusLabel}
          </span>
        </div>
        <p className="mt-0.5 truncate text-xs text-text-500">{item.description}</p>
      </div>
      {isActionable ? (
        <button
          type="button"
          data-codex-detail-include-action={item.actionLabel}
          onClick={() => onOpenItem(item)}
          className={PAGE_BUTTON_CLASSES}
        >
          {item.actionLabel === 'Install' ? <Plus size={16} /> : <ExternalLink size={16} />}
          <span>{actionLabel}</span>
        </button>
      ) : (
        <span className="shrink-0 text-xs text-text-500">{actionLabel}</span>
      )}
    </div>
  );
}
