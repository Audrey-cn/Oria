import {
  buildPromptCacheProof,
  readPromptCacheProofUsage,
} from '../../../../electron/shared/cache-telemetry';
import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import {
  ChevronDown,
  ChevronRight,
  Download,
  GitFork,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  Target,
  PauseCircle,
  PlayCircle,
  CircleCheck,
  Trash2,
  Shield,
} from 'lucide-react';
import { Popover } from '../../../shared/ui/Popover';
import { i18n, tLang } from '../../../shared/i18n';

import { InboxNotification } from '../../../shared/ui';
import { useInbox } from '../../../shared/hooks';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import type { AppSettings } from '../../../types';
import type { ChatMessage, ProjectItem } from '../../../entities/session';
import type { DetailPanelView } from '../../../entities/run';
import {
  selectThreadGoal,
  useThreadRuntimeSnapshot,
  type ThreadGoalUIState,
} from '../../../entities/thread-runtime';
import {
  FULL_PRODUCT_SHELL_CAPABILITIES,
  type ProductShellCapabilities,
} from '../../../shared/types/product-shell-capabilities';
import { actionButtonClass, shellCopy } from './shell.utils';
import { type SummaryPanelDisplayMode } from '../model/summary-panel-state';
import type {
  ThreadHeaderActionDef,
  ThreadHeaderMenuGroupDef,
  ThreadHeaderMenuItem,
} from '../model/thread-header-registry';
import { MenuSubmenuFlyout } from './MenuSubmenuFlyout';
import { GatewayStatusDot } from './GatewayStatusDot';
import { KBD_INLINE_CLASSES } from '../../../shared/ui';

const SIDEBAR_ANIMATION_MS = 260;
const SIDEBAR_ANIMATION_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

/** Codex：mac 窗口行左 pad = max(safe-header-left, .5rem) ≈ 98px（红绿灯让位，批2 值级；
 *  勘误 2026-08-24 §3.2/3.3 沿用：侧栏顶部条带与主列头行共用此常量）。 */
export const FLOATING_HEADER_LEFTPAD = 98;

function platformShortcutLabel(macLabel: string, otherLabel: string): string {
  const isMac = typeof navigator !== 'undefined' && /Mac|iP(ad|hone|od)/.test(navigator.platform);
  return isMac ? macLabel : otherLabel;
}

type ActivityStatus = 'idle' | 'running' | 'waiting' | 'complete' | 'error';

const completedGoalLabel = { zh: '已完成', en: 'Completed' };
const goalStatusLabels = {
  active: { zh: '进行中', en: 'Active' },
  paused: { zh: '已暂停', en: 'Paused' },
  blocked: { zh: '已阻塞', en: 'Blocked' },
  usageLimited: { zh: '用量受限', en: 'Usage Limited' },
  budgetLimited: { zh: '预算受限', en: 'Budget Limited' },
  complete: completedGoalLabel,
  completed: completedGoalLabel,
  done: completedGoalLabel,
  failed: { zh: '失败', en: 'Failed' },
} satisfies Record<
  ThreadGoalUIState['status'] | 'completed' | 'done' | 'failed',
  Record<'zh' | 'en', string>
>;
const unknownGoalStatusLabel = { zh: '未知状态', en: 'Unknown Status' };

export function shouldShowHeaderInbox({
  unresolvedCount,
}: {
  unresolvedCount: number;
  unreadCount: number;
}) {
  return unresolvedCount > 0;
}

export function resolveHeaderControlVisibility({
  capabilities,
  onToggleProgress,
  onToggleWorkspace,
}: {
  capabilities: ProductShellCapabilities['header'];
  onToggleProgress?: () => void;
  onToggleWorkspace?: () => void;
}) {
  return {
    progress: capabilities.progress && Boolean(onToggleProgress),
    workspace: capabilities.workspace && Boolean(onToggleWorkspace),
    goal: capabilities.goal,
  };
}

interface CodexHeaderProps {
  title: string;
  language: AppSettings['language'];
  selectedProject?: ProjectItem;
  activityCount: number;
  activeBackgroundCount?: number;
  runningProcessCount?: number;
  onOpenRunningProcesses?: () => void;
  activityStatus: ActivityStatus;
  isWorkspaceOpen: boolean;
  isProgressOpen: boolean;
  summaryDisplayMode?: SummaryPanelDisplayMode;
  activeView: DetailPanelView | null;
  runtimeBadge?: string;
  isSidebarOpen: boolean;
  strictMode?: boolean;
  threadId: string;
  threadUpdatedAt?: Date;
  isPinned?: boolean;
  messages?: ChatMessage[];
  capabilities?: ProductShellCapabilities['header'];
  taskProgress?: {
    steps: Array<{ id: string; title: string; status: string }>;
    completedCount: number;
    totalCount: number;
    status: string;
  };
  progressButtonRef?: React.RefObject<HTMLButtonElement | null>;
  /** Registry-provided header actions; when non-empty the header takes the
   *  Codex-aligned branch (inline end actions + slotted right action) instead
   *  of the hardcoded capability buttons and the fixed action stack. */
  headerActions?: ThreadHeaderActionDef[];
  /** 头行右槽 tab 条（勘误 2026-08-25：Codex 面板 tab 行在工具行带内）。
   *  渲染条件与右槽占位宽条件一致（inFlow + floatingWindowHeader + 右栏挂载 + 展开）。 */
  rightSurfaceTabs?: React.ReactNode;
  /** Session-specific overview trigger; its overlay never participates in layout. */
  sessionOverview?: React.ReactNode;
  onReturnToBot?: () => void;
  /** Registry-provided title menu groups; when non-empty the title menu takes
   *  the Codex-aligned branching (group separators, accelerators, danger)
   *  instead of the hardcoded menu item callbacks. */
  titleMenuGroups?: ThreadHeaderMenuGroupDef[];
  /** mac 窗口行形态：头行 in-flow 挂载于主列顶部，与侧栏共用 chrome 表面；
   *  左 pad 随侧栏状态 98/8 切换（红绿灯让位）。 */
  floatingWindowHeader?: boolean;
  /** 线程所属项目（≠ 侧栏选中项；Codex 项目图标槽数据源）。 */
  /** 兼容旧调用方；新聊天统一由侧栏入口发起。 */
  onNewChat?: () => void;
  onToggleSidebar: () => void;
  onToggleProgress?: () => void;
  onToggleWorkspace?: () => void;
  onPin?: () => void;
  onRename?: () => void;
  onArchive?: () => void;
  onCopyTitle?: () => void;
  onCopyThreadId?: () => void;
  onCopyContent?: () => void;
  onMove?: () => void;
  onAddAutomation?: () => void;
  onOpenInNewWindow?: () => void;
  onExportThread?: () => void;
  onFork?: (fromMessageId?: string) => void;
  onDeleteThread?: () => void;
  onNavigateBack?: () => void;
  onNavigateForward?: () => void;
  /** in-flow 窗口行（mac）：右槽保留右栏宽度（bundle T6a slot 复制）→ 中心段
   *  （align:end 摘要等）随主区收展缩进，右槽按钮保持贴窗口最右。 */
  inFlow?: boolean;
  /** 右栏已挂载（曾打开）；与 rightWorkspaceWidth 共同决定右槽占位。 */
  rightSurfaceMounted?: boolean;
  /** 右栏内容区宽度（= 右槽占位宽）。 */
  rightWorkspaceWidth?: number;
  /** mac 窗口行全宽态（Codex $6a widthMode='full'）：tab 行移至头行左格，主头段
   *  （标题/更多/中心段）整体消失。 */
  leftSurfaceTabs?: React.ReactNode;
  /** 右侧面板全宽展开态（Codex 对角按钮 y0a pressed）。 */
  isRightPanelFullWidth?: boolean;
  /** 右槽占位宽度过渡（与右栏收展动画同参）。 */
  headerTransitionMs?: number;
  headerTransitionEasing?: string;
}

export function CodexHeader({
  title,
  language,
  runningProcessCount = 0,
  onOpenRunningProcesses,
  isWorkspaceOpen,
  isSidebarOpen,
  strictMode = false,
  threadId,
  isPinned = false,
  messages = [],
  capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.header,
  onToggleSidebar,
  onToggleProgress,
  onToggleWorkspace,
  onPin,
  onRename,
  onExportThread,
  onFork,
  onDeleteThread,
  onNavigateForward,
  headerActions,
  rightSurfaceTabs,
  sessionOverview,
  onReturnToBot,
  titleMenuGroups,
  floatingWindowHeader = false,
  inFlow = false,
  rightSurfaceMounted = false,
  rightWorkspaceWidth = 0,
  leftSurfaceTabs,
  isRightPanelFullWidth = false,
  headerTransitionMs = 0,
  headerTransitionEasing = 'ease',
}: CodexHeaderProps) {
  const [isTitleMenuOpen, setIsTitleMenuOpen] = useState(false);
  const [isCopySubmenuOpen, setIsCopySubmenuOpen] = useState(false);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [submenuAnchor, setSubmenuAnchor] = useState<DOMRect | null>(null);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const titleMenuRef = useRef<HTMLDivElement>(null);
  const submenuFlyoutRef = useRef<HTMLDivElement>(null);
  const submenuCloseTimer = useRef<number | null>(null);
  const titleMenuId = useId();
  const submenuFlyoutId = useId();
  const hasTitleMenuGroups = Boolean(titleMenuGroups?.length);
  const canOpenTitleMenu = Boolean(threadId) && messages.length > 0;
  const cacheSnapshot = useMemo(() => {
    const message = [...messages].reverse().find((item) => item.role === 'assistant');
    if (!message) return null;
    return buildPromptCacheProof(readPromptCacheProofUsage(message) ?? {});
  }, [messages]);
  const locale = language === 'zh' ? 'zh' : 'en';
  const t = shellCopy[locale];
  const headerControls = resolveHeaderControlVisibility({
    capabilities,
    onToggleProgress,
    onToggleWorkspace,
  });
  const hasHeaderActions = Boolean(headerActions?.length);
  const sortedHeaderActions = useMemo(
    () =>
      [...(headerActions ?? [])].sort(
        (left, right) => left.order - right.order || left.actionId.localeCompare(right.actionId)
      ),
    [headerActions]
  );
  // 槽位分派（bundle A5a/uYn slotPosition 当量）：无 slotPosition（默认）→ 中心段 end
  // （随主区收展，用户 2026-08-25 裁示：环境信息钮缩进跟随中间内容）；'right' → 右槽（贴窗口最右）。
  const centerHeaderActions = useMemo(
    () => sortedHeaderActions.filter((action) => !action.slotPosition && action.enabled !== false),
    [sortedHeaderActions]
  );
  const rightHeaderActions = useMemo(
    () => sortedHeaderActions.filter((action) => action.slotPosition === 'right'),
    [sortedHeaderActions]
  );
  const isMac = useMemo(() => /Mac|i(Pad|Phone)/.test(navigator.platform), []);
  const rightPanelLabel = isWorkspaceOpen ? t.closeRightPanel : t.openRightPanel;
  const [deleteConfirming, setDeleteConfirming] = useState(false);
  const [forkConfirming, setForkConfirming] = useState(false);
  // The title menu itself is covered by shared Popover; confirmations and
  // detached submenu flyouts retain their own lifetime independently.
  useBrowserViewOcclusion(
    canOpenTitleMenu &&
      (deleteConfirming || forkConfirming || Boolean(openSubmenuId && submenuAnchor))
  );
  const [forkMode, setForkMode] = useState<'all' | 'from-message'>('all');
  const [forkFromMessageId, setForkFromMessageId] = useState<string>('');
  const goal = selectThreadGoal(useThreadRuntimeSnapshot(threadId, headerControls.goal));
  const inbox = useInbox();
  const unresolvedInboxCount = inbox.items.filter((item) => item.status !== 'done').length;
  const showHeaderInbox = shouldShowHeaderInbox({
    unresolvedCount: unresolvedInboxCount,
    unreadCount: inbox.unreadCount,
  });

  const handleGoalStatus = async (status: 'active' | 'paused' | 'complete') => {
    const api = window.electronAPI?.agent as unknown as
      | {
          setGoal?: (
            id: string,
            patch: { status: 'active' | 'paused' | 'complete' }
          ) => Promise<unknown>;
        }
      | undefined;
    if (!api?.setGoal || !threadId) return;
    await api.setGoal(threadId, { status });
  };

  const handleGoalClear = async () => {
    const api = window.electronAPI?.agent as unknown as
      | {
          clearGoal?: (id: string) => Promise<{ cleared: boolean }>;
        }
      | undefined;
    if (!api?.clearGoal || !threadId) return;
    await api.clearGoal(threadId);
    setIsTitleMenuOpen(false);
  };

  const handleCloseMenu = useCallback(() => {
    setIsTitleMenuOpen(false);
    setIsCopySubmenuOpen(false);
    setOpenSubmenuId(null);
    setSubmenuAnchor(null);
    setDeleteConfirming(false);
    setForkConfirming(false);
    if (submenuCloseTimer.current !== null) {
      window.clearTimeout(submenuCloseTimer.current);
      submenuCloseTimer.current = null;
    }
  }, []);

  useEffect(() => {
    handleCloseMenu();
  }, [canOpenTitleMenu, threadId, handleCloseMenu]);

  const scheduleSubmenuClose = () => {
    if (submenuCloseTimer.current !== null) window.clearTimeout(submenuCloseTimer.current);
    submenuCloseTimer.current = window.setTimeout(() => {
      setOpenSubmenuId(null);
      setSubmenuAnchor(null);
    }, 120);
  };

  const cancelSubmenuClose = () => {
    if (submenuCloseTimer.current !== null) {
      window.clearTimeout(submenuCloseTimer.current);
      submenuCloseTimer.current = null;
    }
  };

  useEffect(
    () => () => {
      if (submenuCloseTimer.current !== null) window.clearTimeout(submenuCloseTimer.current);
    },
    []
  );

  useEscapeDismissLayer({
    enabled: canOpenTitleMenu && isTitleMenuOpen,
    onDismiss: () => {
      handleCloseMenu();
      titleButtonRef.current?.focus();
    },
    priority: 10000,
  });

  const getTitleMenuItems = () =>
    Array.from(
      titleMenuRef.current?.querySelectorAll<HTMLButtonElement>('[data-title-menu-item]') ?? []
    )
      .concat(
        Array.from(
          submenuFlyoutRef.current?.querySelectorAll<HTMLButtonElement>('[data-title-menu-item]') ??
            []
        )
      )
      .filter((item) => !item.disabled);

  const openSubmenuById = (id: string) =>
    (titleMenuGroups ?? []).flatMap((group) => group.items).find((item) => item.id === id);

  const focusTitleMenuItem = (nextIndex: number) => {
    const items = getTitleMenuItems();
    if (items.length === 0) return;

    const normalizedIndex = (nextIndex + items.length) % items.length;
    items[normalizedIndex]?.focus();
  };

  const handleTitleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = getTitleMenuItems();
    const currentIndex = items.findIndex((item) => item === document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusTitleMenuItem(currentIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusTitleMenuItem(currentIndex - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusTitleMenuItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusTitleMenuItem(items.length - 1);
    } else if (event.key === 'ArrowRight') {
      const activeEl = document.activeElement;
      if (activeEl?.getAttribute('data-title-submenu-trigger') === 'true') {
        const itemId = activeEl.getAttribute('data-thread-header-menu-item');
        const submenuItem = itemId ? openSubmenuById(itemId) : null;
        if (submenuItem?.submenu?.length) {
          event.preventDefault();
          submenuFocusRequested.current = true;
          setSubmenuAnchor(activeEl.getBoundingClientRect());
          setOpenSubmenuId(submenuItem.id);
        }
      } else if (activeEl?.getAttribute('data-title-copy-trigger') === 'true') {
        event.preventDefault();
        setIsCopySubmenuOpen(true);
      }
    } else if (event.key === 'ArrowLeft') {
      if (openSubmenuId) {
        event.preventDefault();
        titleMenuRef.current
          ?.querySelector<HTMLButtonElement>(`[data-thread-header-menu-item="${openSubmenuId}"]`)
          ?.focus();
        setOpenSubmenuId(null);
        setSubmenuAnchor(null);
      } else if (isCopySubmenuOpen) {
        event.preventDefault();
        setIsCopySubmenuOpen(false);
      }
    }
  };

  const renderTitleMenuItem = (item: ThreadHeaderMenuItem) => {
    if (item.enabled === false) return null;
    const hasSubmenu = Boolean(item.submenu?.length);
    const isOpen = openSubmenuId === item.id;
    return (
      <div key={item.id} className="relative">
        <button
          type="button"
          role="menuitem"
          aria-haspopup={hasSubmenu ? 'menu' : undefined}
          aria-expanded={hasSubmenu ? isOpen : undefined}
          data-title-menu-item
          data-thread-header-menu-item={item.id}
          data-title-submenu-trigger={hasSubmenu ? 'true' : undefined}
          className={`group flex w-full items-center gap-2 rounded-[10px] px-2 py-[5px] text-sm transition-colors focus-visible:outline-none ${
            item.danger
              ? 'text-danger hover:bg-danger/10'
              : isOpen
                ? 'bg-control-active text-text-100'
                : 'text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:bg-control-hover focus-visible:text-text-100'
          }`}
          onMouseEnter={(event) => {
            if (!hasSubmenu) return;
            cancelSubmenuClose();
            const rect = event?.currentTarget?.getBoundingClientRect?.() ?? null;
            if (rect) setSubmenuAnchor(rect);
            setOpenSubmenuId(item.id);
          }}
          onMouseLeave={() => {
            if (hasSubmenu) scheduleSubmenuClose();
          }}
          onClick={(event) => {
            if (hasSubmenu) {
              if (isOpen) {
                setOpenSubmenuId(null);
                setSubmenuAnchor(null);
              } else {
                const rect = event?.currentTarget?.getBoundingClientRect?.() ?? null;
                if (rect) setSubmenuAnchor(rect);
                setOpenSubmenuId(item.id);
              }
              return;
            }
            item.onSelect?.();
            handleCloseMenu();
          }}
        >
          <span className="flex h-[15px] w-[15px] shrink-0 items-center justify-center opacity-75 group-hover:opacity-100">
            {item.icon}
          </span>
          <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
          {item.accelerator ? (
            <kbd className={`ml-auto shrink-0 ${KBD_INLINE_CLASSES} text-text-500`}>
              {item.accelerator}
            </kbd>
          ) : null}
          {hasSubmenu ? (
            <ChevronRight size={16} className="ms-auto shrink-0 text-text-500 opacity-50" />
          ) : null}
        </button>
      </div>
    );
  };

  const submenuFocusRequested = useRef(false);

  useEffect(() => {
    if (!isTitleMenuOpen) return;

    const timeout = window.setTimeout(() => {
      getTitleMenuItems()[0]?.focus();
    }, 120);

    return () => window.clearTimeout(timeout);
  }, [isTitleMenuOpen]);

  useEffect(() => {
    if (!openSubmenuId || !hasTitleMenuGroups) return;
    if (!submenuFocusRequested.current) return;
    submenuFocusRequested.current = false;
    const first =
      submenuFlyoutRef.current?.querySelector<HTMLButtonElement>('[data-title-menu-item]');
    first?.focus();
  }, [openSubmenuId, hasTitleMenuGroups]);

  const fixedActionStack = (
    <div
      className="no-drag fixed right-2 top-[calc((48px-32px)/2)] z-header-controls flex items-center"
      data-shell-fixed-action-stack
    >
      <button
        type="button"
        aria-label={rightPanelLabel}
        title={rightPanelLabel}
        onClick={onToggleWorkspace}
        data-shell-fixed-right-panel-toggle
        data-shell-toggle-right-panel
        data-workspace-close-button={isWorkspaceOpen ? 'true' : undefined}
        className={`flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(isWorkspaceOpen)}`}
      >
        <PanelRight size={16} />
      </button>
    </div>
  );

  const hasExpandedWorkspaceHeader =
    inFlow && floatingWindowHeader && rightSurfaceMounted && isWorkspaceOpen;
  const isSplitWorkspaceHeader = hasExpandedWorkspaceHeader && !isRightPanelFullWidth;
  const conversationHeaderControls = (
    <>
      {strictMode && (
        <span className="hidden h-7 shrink-0 items-center rounded-md border border-border bg-control px-2 text-[11px] text-warning sm:inline-flex">
          <Shield size={12} className="mr-1" />
          {t.strictLabel}
        </span>
      )}
      {showHeaderInbox && (
        <InboxNotification
          items={inbox.items}
          unreadCount={inbox.unreadCount}
          onDismiss={inbox.dismissItem}
          onAction={(id) => {
            const item = inbox.items.find((i) => i.id === id);
            if (item?.actionUrl && window.electronAPI?.openExternalUrl) {
              void window.electronAPI.openExternalUrl(item.actionUrl);
            }
          }}
          onClearAll={inbox.clearAll}
          onMarkAsRead={inbox.markAsRead}
          onAdvanceStatus={inbox.advanceStatus}
          language={language === 'zh' ? 'zh' : 'en'}
        />
      )}
      {runningProcessCount > 0 && onOpenRunningProcesses ? (
        <button
          type="button"
          data-running-process-pill
          onClick={onOpenRunningProcesses}
          className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-control px-2 text-[11px] text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
        >
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
          {language === 'zh' ? `${runningProcessCount} 个运行中` : `${runningProcessCount} running`}
        </button>
      ) : null}
      {onReturnToBot && (
        <button
          type="button"
          data-workbench-return-to-bot
          onClick={onReturnToBot}
          className="no-drag inline-flex h-6 shrink-0 items-center rounded-full bg-control px-2 text-[11px] text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          {language === 'zh' ? '返回 Bot' : 'Back to Bot'}
        </button>
      )}
      {sessionOverview}
    </>
  );

  return (
    <>
      <header
        data-shell-header
        className={`draggable grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-center ${
          isSplitWorkspaceHeader
            ? ''
            : floatingWindowHeader
              ? 'gap-x-1.5 pl-0 pr-2'
              : 'gap-x-1.5 px-2 pr-3'
        }`}
      >
        <div
          className="flex min-w-0 items-center gap-0.5"
          style={{
            paddingLeft: floatingWindowHeader
              ? isRightPanelFullWidth
                ? isSidebarOpen
                  ? '0px'
                  : `${FLOATING_HEADER_LEFTPAD}px`
                : isSidebarOpen
                  ? '8px'
                  : `${FLOATING_HEADER_LEFTPAD}px`
              : isMac
                ? isSidebarOpen
                  ? '8px'
                  : '76px'
                : undefined,
            transition: `padding-left ${SIDEBAR_ANIMATION_MS}ms ${SIDEBAR_ANIMATION_EASING}`,
          }}
        >
          {/* Keep the main chat title out of the full-width workspace header. */}
          {isRightPanelFullWidth ? (
            <>
              {leftSurfaceTabs}
              {hasExpandedWorkspaceHeader && (
                <div className="ms-auto flex shrink-0 items-center gap-1">
                  <GatewayStatusDot language={language} />
                  {conversationHeaderControls}
                </div>
              )}
            </>
          ) : (
            <>
              {/* The expanded sidebar owns its collapse button. */}
              {!isSidebarOpen ? (
                <button
                  type="button"
                  aria-label={t.showSidebar}
                  title={`${t.toggleSidebar} · ${platformShortcutLabel('⌘B', 'Ctrl+B')}`}
                  onClick={onToggleSidebar}
                  data-shell-toggle-sidebar
                  className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(false)}`}
                >
                  <PanelLeft size={16} />
                </button>
              ) : null}
              {onNavigateForward ? (
                <button
                  type="button"
                  aria-label={tLang(language, 'codex.command.navigateForward')}
                  title={`${tLang(language, 'codex.command.navigateForward')} · ${platformShortcutLabel('⌘]', 'Ctrl+]')}`}
                  onClick={onNavigateForward}
                  data-shell-navigate-forward
                  className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(false)}`}
                >
                  <ChevronRight size={16} />
                </button>
              ) : null}
              {canOpenTitleMenu ? (
                <button
                  ref={titleButtonRef}
                  type="button"
                  aria-label={hasTitleMenuGroups ? undefined : t.titleMenu}
                  title={
                    hasTitleMenuGroups && !isTitleMenuOpen
                      ? tLang(language, 'shell.threadHeader.moreActions')
                      : undefined
                  }
                  aria-controls={isTitleMenuOpen ? titleMenuId : undefined}
                  aria-expanded={isTitleMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setIsTitleMenuOpen((value) => !value)}
                  className="no-drag group flex min-w-0 items-center rounded-[10px] px-2 py-1 text-left transition-colors hover:bg-control-hover"
                  data-shell-header-actions-trigger={hasTitleMenuGroups || undefined}
                >
                  <span data-shell-header-title className="min-w-0">
                    <span
                      className={`flex ${hasTitleMenuGroups ? 'max-w-[320px]' : 'max-w-[520px]'} items-center gap-1 truncate text-[15px] font-medium leading-5 text-text-100`}
                    >
                      <span className="truncate">{title}</span>
                      {!hasTitleMenuGroups && (
                        <ChevronDown
                          size={14}
                          className="shrink-0 text-text-500 group-hover:text-text-300"
                        />
                      )}
                    </span>
                  </span>
                </button>
              ) : (
                <div data-shell-header-title className="min-w-0 px-2 py-1">
                  <span className="block max-w-[320px] truncate text-[15px] font-medium leading-5 text-text-100">
                    {title}
                  </span>
                </div>
              )}
              {cacheSnapshot && (cacheSnapshot.cacheHitPercent ?? 0) > 0 && (
                <span
                  data-testid="workbench-header-cache-pill"
                  className="shrink-0 rounded-full border border-border-subtle px-2 py-0.5 text-[10px] tabular-nums text-text-400"
                  title={[
                    language === 'zh'
                      ? `缓存 token：${cacheSnapshot.cachedTokens}`
                      : `Cached tokens: ${cacheSnapshot.cachedTokens}`,
                    cacheSnapshot.rpeSavedTokens === null
                      ? null
                      : language === 'zh'
                        ? `RPE 节省 token：${cacheSnapshot.rpeSavedTokens}`
                        : `Saved tokens (RPE): ${cacheSnapshot.rpeSavedTokens}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  {language === 'zh' ? '缓存' : 'Cache'} {cacheSnapshot.cacheHitPercent}%
                </span>
              )}
              {centerHeaderActions.length || isSplitWorkspaceHeader ? (
                <div
                  data-thread-header-center-actions
                  className={`ms-auto flex shrink-0 items-center gap-1 ${isWorkspaceOpen ? 'pr-[6px]' : ''}`}
                >
                  <GatewayStatusDot language={language} />
                  {centerHeaderActions.map((action) => (
                    <span
                      key={action.actionId}
                      data-thread-header-action={action.actionId}
                      data-thread-header-slot="center"
                      className="flex items-center"
                    >
                      {action.render()}
                    </span>
                  ))}
                  {isSplitWorkspaceHeader && conversationHeaderControls}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div
          className={`flex min-w-0 items-center justify-end gap-1 self-stretch ${
            !floatingWindowHeader &&
            headerControls.workspace &&
            !isWorkspaceOpen &&
            !hasHeaderActions
              ? 'pr-[40px]'
              : ''
          } ${isSplitWorkspaceHeader ? 'pl-[6px] pr-[6px]' : ''}`}
          style={
            isSplitWorkspaceHeader
              ? {
                  width: rightWorkspaceWidth,
                  transition: `width ${headerTransitionMs}ms ${headerTransitionEasing}`,
                }
              : undefined
          }
        >
          {/* Match the split canvas column and its 6px side margins. */}
          {rightSurfaceTabs && isSplitWorkspaceHeader ? (
            <div
              data-right-surface-tabs-wrapper
              className="min-w-0 flex-1 overflow-x-auto hide-scrollbar"
            >
              {rightSurfaceTabs}
            </div>
          ) : null}
          <div data-right-header-actions className="flex shrink-0 items-center gap-1">
            {!hasExpandedWorkspaceHeader &&
            (isRightPanelFullWidth || centerHeaderActions.length === 0) ? (
              <GatewayStatusDot language={language} />
            ) : null}
            {!hasExpandedWorkspaceHeader && conversationHeaderControls}
            {hasHeaderActions
              ? rightHeaderActions
                  .filter((action) => action.enabled !== false)
                  .map((action) => (
                    <span
                      key={action.actionId}
                      data-thread-header-action={action.actionId}
                      data-thread-header-slot={action.slotPosition}
                      className="flex items-center"
                    >
                      {action.render()}
                    </span>
                  ))
              : null}
            {/* 窗口行形态：workspace 开关内联于右簇（头行在主列顶部，随主列收展）；
              非 floating 仍走 fixedActionStack portal（原行为）。
              2026-08-25 修复：hasHeaderActions 存在时跳过——headerActions 已含 toggle，
              避免两个同 data-shell-toggle-right-panel 按钮同时渲染。 */}
            {!hasHeaderActions && floatingWindowHeader && headerControls.workspace ? (
              <button
                type="button"
                aria-label={rightPanelLabel}
                title={rightPanelLabel}
                onClick={onToggleWorkspace}
                data-shell-fixed-right-panel-toggle
                data-shell-toggle-right-panel
                data-workspace-close-button={isWorkspaceOpen ? 'true' : undefined}
                className={`flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(isWorkspaceOpen)}`}
              >
                <PanelRight size={16} />
              </button>
            ) : null}
          </div>
        </div>

        <Popover
          isOpen={canOpenTitleMenu && isTitleMenuOpen}
          anchorRef={titleButtonRef}
          onClose={handleCloseMenu}
          className={`overflow-hidden ${
            hasTitleMenuGroups ? 'min-w-[220px]' : 'w-[260px]'
          } border border-border-subtle`}
          align="right"
          showCloseButton={false}
          surfaceRadius={hasTitleMenuGroups ? 10 : undefined}
          ignoreOutsideSelector={`[id="${submenuFlyoutId}"]`}
        >
          <div
            ref={titleMenuRef}
            id={titleMenuId}
            role="menu"
            aria-label={t.titleMenu}
            onKeyDown={handleTitleMenuKeyDown}
            className="select-none px-1 py-1"
          >
            {titleMenuGroups?.length ? (
              titleMenuGroups.map((group, index) => (
                <div key={group.id} data-thread-header-menu-group={group.id}>
                  {index > 0 ? <div className="mx-1 my-1 border-t border-border/60" /> : null}
                  {group.items.map((item) => renderTitleMenuItem(item))}
                </div>
              ))
            ) : (
              <>
                {headerControls.goal && goal && (
                  <div className="mb-1 border-b border-border-subtle px-2 py-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-text-300">
                      <Target size={14} />
                      {t.goalLabel}
                      <span className="ml-auto text-[10px] text-text-500">
                        {Object.hasOwn(goalStatusLabels, goal.status)
                          ? goalStatusLabels[goal.status][locale]
                          : unknownGoalStatusLabel[locale]}
                      </span>
                    </div>
                    <>
                      <div className="mt-1 line-clamp-2 text-xs text-text-500">
                        {goal.objective}
                      </div>
                      <div className="mt-2 flex items-center gap-1">
                        {goal.status === 'paused' ? (
                          <button
                            type="button"
                            className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-text-300 hover:bg-control-hover"
                            onClick={() => void handleGoalStatus('active')}
                          >
                            <PlayCircle size={12} /> {t.resume}
                          </button>
                        ) : goal.status === 'active' ? (
                          <button
                            type="button"
                            className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-text-300 hover:bg-control-hover"
                            onClick={() => void handleGoalStatus('paused')}
                          >
                            <PauseCircle size={12} /> {t.pause}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-text-300 hover:bg-control-hover"
                          onClick={() => void handleGoalStatus('complete')}
                        >
                          <CircleCheck size={12} /> {t.completeGoal}
                        </button>
                        <button
                          type="button"
                          title={t.clearGoal}
                          className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-danger"
                          onClick={() => void handleGoalClear()}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </>
                  </div>
                )}
                {onPin && (
                  <button
                    type="button"
                    role="menuitem"
                    data-title-menu-item
                    data-title-pin-action
                    data-title-pinned={isPinned ? 'true' : 'false'}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                    onClick={() => {
                      onPin();
                      setIsTitleMenuOpen(false);
                    }}
                  >
                    <Pin size={15} className={isPinned ? 'text-accent' : ''} />
                    {isPinned ? t.unpin : t.pin}
                    <kbd className={`ml-auto shrink-0 ${KBD_INLINE_CLASSES} text-text-500`}>
                      ⌘⇧P
                    </kbd>
                  </button>
                )}

                {onRename && (
                  <button
                    type="button"
                    role="menuitem"
                    data-title-menu-item
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                    onClick={() => {
                      onRename();
                      setIsTitleMenuOpen(false);
                    }}
                  >
                    <Pencil size={15} />
                    {t.rename}
                  </button>
                )}

                {onExportThread && (
                  <button
                    type="button"
                    role="menuitem"
                    data-title-menu-item
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                    onClick={() => {
                      onExportThread();
                      setIsTitleMenuOpen(false);
                    }}
                  >
                    <Download size={15} />
                    {t.exportThread}
                  </button>
                )}

                {onFork && (
                  <>
                    {!forkConfirming && (
                      <button
                        type="button"
                        role="menuitem"
                        data-title-menu-item
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                        onClick={() => {
                          setForkConfirming(true);
                          setForkMode('all');
                          setForkFromMessageId('');
                        }}
                      >
                        <GitFork size={15} />
                        {t.forkThread}
                      </button>
                    )}
                    {forkConfirming && (
                      <div className="px-2 py-1.5">
                        <div className="mb-2 text-xs leading-5 text-text-400">
                          {i18n.t('shell.header.forkConfirm')}
                        </div>
                        <div className="mb-2 flex flex-col gap-1">
                          <label className="flex items-center gap-1.5 text-xs text-text-300">
                            <input
                              type="radio"
                              name="fork-mode"
                              checked={forkMode === 'all'}
                              onChange={() => setForkMode('all')}
                              className="accent-accent"
                            />
                            {t.forkAllMessages}
                          </label>
                          <label className="flex items-center gap-1.5 text-xs text-text-300">
                            <input
                              type="radio"
                              name="fork-mode"
                              checked={forkMode === 'from-message'}
                              onChange={() => {
                                setForkMode('from-message');
                                if (!forkFromMessageId && messages.length > 0) {
                                  setForkFromMessageId(messages[messages.length - 1].id);
                                }
                              }}
                              className="accent-accent"
                            />
                            {t.forkFromMessage}
                          </label>
                        </div>
                        {forkMode === 'from-message' && messages.length > 0 && (
                          <select
                            className="mb-2 max-h-28 w-full overflow-y-auto rounded-md border border-border-subtle bg-surface-0 px-2 py-1 text-xs text-text-200"
                            value={forkFromMessageId || messages[messages.length - 1].id}
                            onChange={(e) => setForkFromMessageId(e.target.value)}
                            size={Math.min(messages.length, 5)}
                          >
                            {messages.map((msg, idx) => (
                              <option key={msg.id} value={msg.id}>
                                [{msg.role}] {msg.content.slice(0, 50)}
                                {msg.content.length > 50 ? '…' : ''}
                                {` (${idx + 1}/${messages.length})`}
                              </option>
                            ))}
                          </select>
                        )}
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            autoFocus
                            role="menuitem"
                            data-title-menu-item
                            onClick={() => {
                              const fromId =
                                forkMode === 'from-message' ? forkFromMessageId : undefined;
                              onFork(fromId || undefined);
                              setIsTitleMenuOpen(false);
                              setForkConfirming(false);
                            }}
                            className="flex h-7 items-center rounded-md bg-accent px-3 text-xs text-accent-fg transition-colors hover:bg-accent/90"
                          >
                            {t.forkConfirmButton}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            data-title-menu-item
                            onClick={() => setForkConfirming(false)}
                            className="flex h-7 items-center rounded-md bg-control px-3 text-xs text-text-400 transition-colors hover:bg-control-hover"
                          >
                            {t.cancelAction}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {(onFork || onDeleteThread) && <div className="mx-1 my-1 h-px bg-border-subtle" />}
                {onDeleteThread && (
                  <button
                    type="button"
                    role="menuitem"
                    data-title-menu-item
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-danger transition-colors hover:bg-danger/10"
                    onClick={() => setDeleteConfirming(true)}
                  >
                    <svg
                      className="h-[15px] w-[15px] shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                    {t.delete}
                  </button>
                )}
                {onDeleteThread && deleteConfirming && (
                  <div className="px-2 py-1.5">
                    <div className="mb-2 text-xs leading-5 text-text-400">
                      {i18n.t('shell.header.deleteConfirm')}
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        autoFocus
                        role="menuitem"
                        data-title-menu-item
                        onClick={() => {
                          onDeleteThread();
                          setIsTitleMenuOpen(false);
                          setDeleteConfirming(false);
                        }}
                        className="flex h-7 items-center rounded-md bg-danger px-3 text-xs text-white transition-colors hover:bg-danger/90"
                      >
                        {t.delete}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        data-title-menu-item
                        onClick={() => setDeleteConfirming(false)}
                        className="flex h-7 items-center rounded-md bg-control px-3 text-xs text-text-400 transition-colors hover:bg-control-hover"
                      >
                        {t.cancelAction}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {hasTitleMenuGroups && openSubmenuId ? (
            <MenuSubmenuFlyout
              key={openSubmenuId}
              flyoutId={submenuFlyoutId}
              ariaLabel={t.titleMenu}
              items={openSubmenuById(openSubmenuId)?.submenu ?? []}
              anchor={submenuAnchor}
              flyoutRef={submenuFlyoutRef}
              onItemSelect={(item) => {
                item.onSelect?.();
                handleCloseMenu();
              }}
              onPointerEnter={cancelSubmenuClose}
              onPointerLeave={scheduleSubmenuClose}
            />
          ) : null}
        </Popover>
      </header>
      {typeof document !== 'undefined' && !hasHeaderActions && !floatingWindowHeader
        ? createPortal(headerControls.workspace ? fixedActionStack : null, document.body)
        : null}
    </>
  );
}
