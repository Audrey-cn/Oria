import { Plus, X } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import type { DetailPanelView } from '../../../entities/run';
import { actionButtonClass } from './shell.utils';
import { WorkspaceAddMenu } from './WorkspaceAddMenu';
import type { WorkspaceHomeCue } from './WorkspaceHome';
import { workspaceTabId, workspaceTabPanelId } from './workspaceAccessibility';
import type { WorkspacePlacement, WorkspaceTabState } from './workspace-panel.types';

type WorkspaceTabStripLabelKey =
  | 'addWorkspaceChanges'
  | 'addWorkspaceSideChat'
  | 'addWorkspaceFiles'
  | 'addWorkspaceItem'
  | 'close'
  | 'closeBottomPanel'
  | 'live'
  | 'newWorkspacePreview'
  | 'newWorkspaceTerminal'
  | 'workspaceMenuCreate'
  | 'workspaceMenuOpen'
  | 'preview'
  | 'workspace';

interface WorkspaceTabStripProps {
  placement: WorkspacePlacement;
  activeTabId: string | null;
  visibleTabs: WorkspaceTabState[];
  isAddMenuOpen: boolean;
  isBottomPlacement: boolean;
  isNewTabPageOpen: boolean;
  workspaceCues?: WorkspaceHomeCue[];
  suggestedPreviewUrls?: string[];
  labels: Record<WorkspaceTabStripLabelKey, string>;
  canCloseWorkspaceTabs: boolean;
  onToggleAddMenu: () => void;
  onOpenMenuView: (view: DetailPanelView) => void;
  onCreatePreview: () => void;
  onCreatePreviewUrl: (url: string) => void;
  onCreateTerminal: () => void;
  onOpenSideChat: () => void;
  onOpenCue?: (cue: WorkspaceHomeCue) => void;
  onActivateWorkspaceTab: (tab: WorkspaceTabState) => void;
  onCloseWorkspaceTab: (tab: WorkspaceTabState) => void;
  onToggleWorkspace?: () => void;
}

function shortUrlLabel(value?: string) {
  if (!value) return '';
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^www\./, '');
    const path =
      url.pathname && url.pathname !== '/' ? url.pathname.split('/').filter(Boolean)[0] : '';
    return path ? `${host}/${path}` : host;
  } catch {
    return value
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split(/[?#]/)[0];
  }
}

function terminalSuffix(tab: WorkspaceTabState) {
  const match = tab.id.match(/terminal:([^-:]+)?-?([^:]+)$/);
  return match?.[2]?.slice(0, 4) ?? '';
}

function workspaceTabLabel(tab: WorkspaceTabState) {
  if (tab.kind === 'browser') return shortUrlLabel(tab.title) || tab.label;
  if (tab.kind === 'terminal') {
    const suffix = terminalSuffix(tab);
    return suffix ? `${tab.label} ${suffix}` : tab.label;
  }
  return tab.title || tab.label;
}

export function WorkspaceTabStrip({
  placement,
  activeTabId,
  visibleTabs,
  isAddMenuOpen,
  isBottomPlacement,
  isNewTabPageOpen,
  workspaceCues,
  suggestedPreviewUrls,
  labels,
  canCloseWorkspaceTabs,
  onToggleAddMenu,
  onOpenMenuView,
  onCreatePreview,
  onCreatePreviewUrl,
  onCreateTerminal,
  onOpenSideChat,
  onOpenCue,

  onActivateWorkspaceTab,
  onCloseWorkspaceTab,
  onToggleWorkspace,
}: WorkspaceTabStripProps) {
  const rovingTabIndex = Math.max(
    0,
    !isNewTabPageOpen ? visibleTabs.findIndex((tab) => tab.id === activeTabId) : 0
  );

  const controllerFor = (target: HTMLElement) =>
    target.closest<HTMLElement>('[data-app-shell-tab-strip-controller]');

  const tabTriggerAt = (controller: HTMLElement | null, index: number) =>
    controller?.querySelector<HTMLButtonElement>(`[data-workspace-tab-index="${String(index)}"]`) ??
    null;

  const focusTargetAfterClose = (closingIndex: number) => {
    const activeIndex = isNewTabPageOpen
      ? -1
      : visibleTabs.findIndex((tab) => tab.id === activeTabId);
    if (activeIndex >= 0 && activeIndex !== closingIndex) return activeIndex;
    if (closingIndex < visibleTabs.length - 1) return closingIndex + 1;
    return closingIndex - 1;
  };

  const closeWorkspaceTab = (
    tab: WorkspaceTabState,
    tabIndex: number,
    currentTarget: HTMLElement
  ) => {
    const controller = controllerFor(currentTarget);
    const nextTabIndex = focusTargetAfterClose(tabIndex);
    const focusTarget =
      nextTabIndex >= 0
        ? tabTriggerAt(controller, nextTabIndex)
        : controller?.querySelector<HTMLButtonElement>('[data-workspace-add-button]');
    onCloseWorkspaceTab(tab);
    focusTarget?.focus();
  };

  const handleWorkspaceTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    tab: WorkspaceTabState,
    tabIndex: number,
    canClose: boolean
  ) => {
    if (event.key === 'Delete') {
      if (!canClose) return;
      event.preventDefault();
      event.stopPropagation();
      closeWorkspaceTab(tab, tabIndex, event.currentTarget);
      return;
    }

    let targetIndex: number | null = null;
    if (event.key === 'ArrowRight') targetIndex = (tabIndex + 1) % visibleTabs.length;
    if (event.key === 'ArrowLeft') {
      targetIndex = (tabIndex - 1 + visibleTabs.length) % visibleTabs.length;
    }
    if (event.key === 'Home') targetIndex = 0;
    if (event.key === 'End') targetIndex = visibleTabs.length - 1;
    if (targetIndex === null) return;

    event.preventDefault();
    event.stopPropagation();
    const targetTab = visibleTabs[targetIndex];
    const targetTrigger = tabTriggerAt(controllerFor(event.currentTarget), targetIndex);
    onActivateWorkspaceTab(targetTab);
    targetTrigger?.focus();
  };

  const renderWorkspaceTab = (tab: WorkspaceTabState, tabIndex: number) => {
    const Icon = tab.icon;
    const selected = !isNewTabPageOpen && tab.id === activeTabId;
    const canClose = Boolean(canCloseWorkspaceTabs && tab.isOpen && !tab.isLive);
    const label = workspaceTabLabel(tab);
    const title = tab.title && tab.title !== label ? `${label} - ${tab.title}` : label;
    return (
      <div
        key={tab.id}
        data-codex-shell-tab={tab.view}
        data-codex-shell-tab-id={tab.id}
        className={`group relative my-auto flex h-7 min-w-[90px] max-w-[160px] shrink-0 items-center overflow-hidden rounded-md border text-xs transition-colors ${
          selected
            ? 'border-border bg-control-active text-text-100'
            : 'border-transparent text-text-500 hover:bg-control-hover hover:text-text-200'
        }`}
      >
        <button
          type="button"
          onClick={() => onActivateWorkspaceTab(tab)}
          onKeyDown={(event) => handleWorkspaceTabKeyDown(event, tab, tabIndex, canClose)}
          id={workspaceTabId(placement, tab.id)}
          role="tab"
          aria-selected={selected}
          aria-controls={workspaceTabPanelId(placement, tab.id)}
          aria-label={title}
          tabIndex={tabIndex === rovingTabIndex ? 0 : -1}
          data-workspace-tab-index={tabIndex}
          data-codex-shell-tab={tab.view}
          data-codex-shell-tab-id={tab.id}
          className={`no-drag flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 ${canClose ? 'pr-1' : ''}`}
        >
          <Icon size={16} strokeWidth={1.75} className="shrink-0" />
          <span className="min-w-0 truncate">{label}</span>
          {tab.count ? (
            <span className="ml-0.5 rounded-full bg-accent-brand px-1 text-[9px] leading-[13px] text-accent-fg">
              {Math.min(tab.count, 9)}
            </span>
          ) : null}
          {tab.isLive && !tab.count ? (
            <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-accent-brand" title={labels.live} />
          ) : null}
        </button>
        {canClose && (
          <button
            type="button"
            aria-label={labels.close}
            title={labels.close}
            onClick={(event) => {
              event.stopPropagation();
              closeWorkspaceTab(tab, tabIndex, event.currentTarget);
            }}
            data-workspace-tab-close={tab.id}
            className={`no-drag mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-400 transition-opacity hover:bg-control-hover hover:text-text-100 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 ${selected ? 'opacity-100' : 'opacity-0'}`}
          >
            <X size={10} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className={`relative isolate z-sticky flex shrink-0 items-center gap-1 pl-2 [contain:layout_paint] ${isBottomPlacement ? 'h-10 pr-2' : 'draggable h-toolbar pr-[48px]'}`}
      style={{ boxShadow: 'inset 0 -1px hsl(var(--border-subtle) / 0.08)' }}
      data-app-shell-tab-strip-controller={placement}
    >
      <button
        type="button"
        onClick={onToggleAddMenu}
        className={`no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${actionButtonClass(isAddMenuOpen)}`}
        title={labels.addWorkspaceItem}
        aria-label={labels.addWorkspaceItem}
        data-workspace-add-button
      >
        <Plus size={16} />
      </button>
      <WorkspaceAddMenu
        isOpen={isAddMenuOpen}
        isBottomPlacement={isBottomPlacement}
        workspaceCues={workspaceCues}
        suggestedPreviewUrls={suggestedPreviewUrls}
        labels={labels}
        onOpenView={onOpenMenuView}
        onCreatePreview={onCreatePreview}
        onCreatePreviewUrl={onCreatePreviewUrl}
        onCreateTerminal={onCreateTerminal}
        onOpenSideChat={onOpenSideChat}
        onOpenCue={onOpenCue}
      />
      <div
        className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden scroll-smooth motion-reduce:scroll-auto"
        role="tablist"
        aria-label={labels.workspace}
      >
        {visibleTabs.length > 0 ? (
          visibleTabs.map((tab, index) => renderWorkspaceTab(tab, index))
        ) : (
          <div
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-xs text-text-500"
            data-workspace-tab-placeholder
          >
            <span className="truncate">{labels.workspace}</span>
          </div>
        )}
      </div>
      {isBottomPlacement && onToggleWorkspace ? (
        <button
          type="button"
          aria-label={labels.closeBottomPanel}
          title={labels.closeBottomPanel}
          onClick={onToggleWorkspace}
          className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${actionButtonClass(false)}`}
          data-workspace-close-button
        >
          <X size={16} />
        </button>
      ) : null}
    </div>
  );
}
