import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ChevronDown, Zap } from 'lucide-react';
import type { AppSettings } from '../../../types';
import { useSidebarStore } from '../model/useSidebarStore';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import type { SidebarActivityItem } from '../model/sidebar-projection';
import type {
  SidebarActivityFilter,
  SidebarSubagentSummary,
  TaskStatus,
} from '../model/sidebar-types';
import { ThreadRow } from './ThreadRow';
import { shellCopy } from './shell.utils';
import { sidebarRail } from './sidebarRail';

interface SidebarActivityResultsProps {
  items: SidebarActivityItem[];
  activeFilter: SidebarActivityFilter;
  currentSessionId: string;
  settings: AppSettings;
  automationByThreadId?: Readonly<Record<string, string>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  onBack: () => void;
  onSelect: (id: string) => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
  onSelectAutomation?: (automationId: string) => void;
  onToggleAutomation?: (automationId: string) => void;
}

export function SidebarActivityResults({
  items,
  activeFilter,
  currentSessionId,
  settings,
  automationByThreadId = {},
  subagentSummaryBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  onBack,
  onSelect,
  onContextMenu,
  onSelectAutomation,
  onToggleAutomation,
}: SidebarActivityResultsProps) {
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false);
  useBrowserViewOcclusion(isFilterMenuOpen);
  const setActivityFilter = useSidebarStore((state) => state.setActivityFilter);
  const closeContextMenu = useSidebarStore((state) => state.closeContextMenu);
  const filterTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];
  const options: Array<{ value: SidebarActivityFilter; label: string }> = [
    { value: 'all', label: t.allActivity },
    { value: 'running', label: t.runningActivity },
    { value: 'needs-attention', label: t.needsAttentionActivity },
  ];
  const activeLabel =
    activeFilter === 'running'
      ? t.runningActivity
      : activeFilter === 'needs-attention'
        ? t.needsAttentionActivity
        : t.allActivity;
  const emptyCopy =
    activeFilter === 'running'
      ? t.noRunningActivity
      : activeFilter === 'needs-attention'
        ? t.noAttentionActivity
        : t.noSidebarActivity;

  useEscapeDismissLayer({
    enabled: isFilterMenuOpen,
    onDismiss: () => {
      setIsFilterMenuOpen(false);
      filterTriggerRef.current?.focus();
    },
    priority: 110,
  });

  useEffect(() => {
    if (!isFilterMenuOpen || typeof document === 'undefined') return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (filterTriggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setIsFilterMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isFilterMenuOpen]);

  const getMenuItems = () =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[data-sidebar-activity-menu-item]') ??
        []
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
    } else if ((event.key === 'Enter' || event.key === ' ') && currentIndex >= 0) {
      event.preventDefault();
      items[currentIndex]?.click();
    }
  };

  useEffect(() => {
    if (!isFilterMenuOpen || typeof window === 'undefined') return;

    const frame = window.requestAnimationFrame(() => {
      const items = getMenuItems();
      const selectedItem = items.find((item) => item.getAttribute('aria-checked') === 'true');
      (selectedItem ?? items[0])?.focus();
    });

    return () => window.cancelAnimationFrame(frame);
  }, [isFilterMenuOpen]);

  const selectFilter = (filter: SidebarActivityFilter) => {
    closeContextMenu();
    setActivityFilter(filter);
    setIsFilterMenuOpen(false);
    filterTriggerRef.current?.focus();
  };

  return (
    <div
      data-sidebar-activity-results
      data-sidebar-activity-active-filter={activeFilter}
      className="min-h-0 flex-1 overflow-y-auto px-2 py-1"
    >
      <div className="sticky top-0 z-floating mb-2 bg-panel/95 pb-1 backdrop-blur">
        <button
          type="button"
          data-sidebar-activity-back
          onClick={onBack}
          className={`${sidebarRail.sectionRow} text-text-300`}
        >
          <span className={sidebarRail.iconSlot}>
            <ArrowLeft size={14} />
          </span>
          <span className="truncate">{t.backToConversations}</span>
        </button>
        <div className="relative px-2 pt-1">
          <button
            ref={filterTriggerRef}
            type="button"
            data-sidebar-activity-filter-trigger
            aria-label={t.activityViewOptions}
            aria-haspopup="menu"
            aria-expanded={isFilterMenuOpen}
            aria-controls={isFilterMenuOpen ? menuId : undefined}
            onClick={() => {
              closeContextMenu();
              setIsFilterMenuOpen((open) => !open);
            }}
            className="flex h-6 items-center gap-1 rounded-[10px] px-1.5 text-[11px] font-medium text-text-500 transition-colors hover:bg-control-hover hover:text-text-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <span className="truncate">{activeLabel}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {isFilterMenuOpen ? (
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              data-sidebar-activity-menu
              aria-label={t.activityViewOptions}
              onKeyDown={handleMenuKeyDown}
              className="no-drag absolute left-2 top-8 z-popover w-48 overflow-hidden rounded-[10px] border border-border-subtle surface-floating p-1 shadow-popover"
            >
              {options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeFilter === option.value}
                  data-sidebar-activity-menu-item
                  data-sidebar-activity-filter={option.value}
                  onClick={() => selectFilter(option.value)}
                  className={`flex h-[30px] w-full items-center rounded-[10px] px-2 text-left text-xs transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:bg-control-hover focus-visible:text-text-100 focus-visible:outline-none ${
                    activeFilter === option.value
                      ? 'bg-control-active text-text-100'
                      : 'text-text-300'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {items.length === 0 ? (
        <p data-sidebar-activity-empty className="px-2 py-6 text-center text-xs text-text-400">
          {emptyCopy}
        </p>
      ) : (
        <div className="space-y-0.5">
          {items.map((activityItem) => {
            if (activityItem.kind === 'session') {
              const { session, status } = activityItem;
              return (
                <ThreadRow
                  key={`session:${session.id}`}
                  session={session}
                  currentSessionId={currentSessionId}
                  taskStatus={status}
                  automationName={automationByThreadId[session.id]}
                  subagentSummary={subagentSummaryBySessionId[session.id]}
                  queuedTurnCount={queuedTurnCountBySessionId[session.id] ?? 0}
                  queuePaused={pausedTurnQueueBySessionId[session.id] ?? false}
                  language={settings.language}
                  actionsLabel={t.threadActions}
                  onSelect={onSelect}
                  onContextMenu={onContextMenu}
                />
              );
            }

            const automation = activityItem.item;
            const automationStatus: TaskStatus =
              automation.status === 'running' ? 'running' : 'failed';
            const toggleAction =
              automation.toggleAction ??
              (automation.status === 'running' ? ('pause' as const) : ('resume' as const));
            const fallbackThreadId = automation.threadId.trim();
            const canSelectAutomation = Boolean(onSelectAutomation || fallbackThreadId);
            const automationContent = (
              <>
                <span className={`block truncate text-text-200 ${sidebarRail.title}`}>
                  {automation.title}
                </span>
                <span
                  data-thread-task-status={automationStatus}
                  className={`block truncate text-[11px] leading-4 ${
                    automationStatus === 'running' ? 'text-accent' : 'text-danger'
                  }`}
                >
                  {automation.description}
                </span>
              </>
            );
            return (
              <div
                key={`automation:${automation.id}`}
                data-sidebar-activity-automation={automation.id}
                className={`${sidebarRail.row} min-h-11 h-auto items-start py-1.5 ${sidebarRail.rowIdle}`}
              >
                <span className={`${sidebarRail.iconSlot} mt-0.5`}>
                  <Zap size={16} aria-hidden="true" />
                </span>
                {canSelectAutomation ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (onSelectAutomation) {
                        onSelectAutomation(automation.id);
                        return;
                      }
                      if (fallbackThreadId) onSelect(fallbackThreadId);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    {automationContent}
                  </button>
                ) : (
                  <div className="min-w-0 flex-1 text-left">{automationContent}</div>
                )}
                {onToggleAutomation ? (
                  <button
                    type="button"
                    onClick={() => onToggleAutomation(automation.id)}
                    aria-label={`${toggleAction === 'pause' ? t.pause : t.resume}: ${automation.title}`}
                    className="mt-0.5 rounded-md px-1.5 py-0.5 text-[10px] text-text-500 transition-colors hover:bg-control-hover hover:text-text-200"
                  >
                    {toggleAction === 'pause' ? t.pause : t.resume}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
