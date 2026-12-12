import { createPortal } from 'react-dom';
import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// workspace tab 条镜像（B2-2）：结构照 Oria legacy WorkspaceTabStrip.tsx:137-229，
// 工具函数直接复用 workspaceAccessibility；Codex 侧无源码形态。
import {
  ClipboardList,
  Clock3,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  Globe,
  ListChecks,
  ListTree,
  MessageSquare,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Server,
  TerminalSquare,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { workspaceTabId, workspaceTabPanelId } from '../../../widgets/codex-shell';
import { actionButtonClass } from '../../../widgets/codex-shell';
import {
  sidePanelNewTabCopy,
  type OriaCoreSidePanelAddItem,
  type OriaCoreSidePanelAddKind,
} from './NewTabPage';
import {
  oriaCoreDefaultTabTitle,
  oriaCoreWorkspaceLauncherKind,
  ORIA_CORE_FILE_PREVIEW_TAB_ID,
  type OriaCoreWorkspaceTab,
  type OriaCoreWorkspaceTabKind,
} from '../model/oria-core-workspace-topology';

const tabCopy = {
  zh: {
    'new-tab': oriaCoreDefaultTabTitle('new-tab', 'zh'),
    files: '文件',
    changes: '变更',
    filePreview: '预览',
    terminal: '终端',
    ssh: oriaCoreDefaultTabTitle('ssh', 'zh'),
    preview: '新标签页', // R1 逐字：thread.sidePanel.emptyBrowserTab（空态默认；有载显 tab.title）
    plan: '计划',
    subagents: '子智能体',
    digest: '摘要', // R1：thread.sidePanel.newTab.digest.title（K4）
    'side-chat': '侧边聊天',
    context: '上下文',
    timeline: '时间线',
    close: '关闭标签页',
    closeNamed: (title: string) => `关闭${title}标签页`, // R1：codex.tabs.closeNamed `关闭{title}标签页`
    renameAria: '标签页标题', // R1：codex.tabs.renameTitleAriaLabel
    strip: '工作区标签',
    addTab: '打开侧边面板标签页', // R1 逐字：thread.sidePanel.openTab（zh 包）
    // G5 右键菜单（2026-08-27 补批，R1 逐字：codex.tabs.contextMenu.*，zh 包逐字）
    contextMenu: {
      close: '关闭',
      pin: '固定标签页',
      unpin: '取消固定',
      closeOtherTabs: '关闭其他标签页',
      closeTabsToTheRight: '关闭右侧标签页',
      reload: '重新加载',
      openExternalBrowser: '在外部浏览器中打开',
    },
  },
  en: {
    'new-tab': oriaCoreDefaultTabTitle('new-tab'),
    files: 'Files',
    changes: 'Changes',
    filePreview: 'Preview',
    terminal: 'Terminal',
    ssh: oriaCoreDefaultTabTitle('ssh'),
    preview: 'New tab', // R1 逐字：thread.sidePanel.emptyBrowserTab defaultMessage
    plan: 'Plan',
    subagents: 'Subagents',
    // R1 en 原文 = "Digest"（defaultMessage 未在 assets 中——描述符在懒加载 chunk；
    // 证据：ja 片假名 ダイジェスト / da 逐字 Digest / bg·uk·kk·ml·pa 转写）。
    digest: 'Digest',
    'side-chat': 'Side chat',
    context: 'Context',
    timeline: 'Timeline',
    close: 'Close tab',
    closeNamed: (title: string) => `Close ${title} tab`, // R1：codex.tabs.closeNamed defaultMessage
    renameAria: 'Tab title', // R1：codex.tabs.renameTitleAriaLabel defaultMessage
    strip: 'Workspace tabs',
    addTab: 'Open side panel tab', // R1 逐字：thread.sidePanel.openTab（en defaultMessage）
    // G5 右键菜单（2026-08-27 补批，R1 逐字：codex.tabs.contextMenu.* defaultMessage）
    contextMenu: {
      close: 'Close',
      pin: 'Pin',
      unpin: 'Unpin',
      closeOtherTabs: 'Close other tabs',
      closeTabsToTheRight: 'Close tabs to the right',
      reload: 'Reload',
      openExternalBrowser: 'Open in external browser',
    },
  },
} as const;

/** The four pre-tab-engine views, kept for one parallel period on strip triggers. */
const LEGACY_VIEW_KINDS: readonly OriaCoreWorkspaceTabKind[] = [
  'files',
  'changes',
  'terminal',
  'preview',
];

// V9 关闭滑动：Codex H$a 协议常量（bundle，R2 逐字）——
// transition-[transform,width] duration-[180ms] ease-[cubic-bezier(0.23,1,0.32,1)]
// motion-reduce:transition-none；距离补偿公式见 `_1a`（组件内 layout effect 注释）。
const CLOSE_SLIDE_DURATION_MS = 180; // H$a.durationMs
const CLOSE_SLIDE_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)'; // H$a.className

/**
 * tab 图标集与 + 菜单动作图标同源（batch-3：Codex tab 与菜单动作同图标集，用户报告
 * 审查=列表类 / 终端 / 浏览器=地球 / 文件=文件夹；侧边聊天无 tab 形态仅菜单项）。
 */
const tabIcons: Record<OriaCoreWorkspaceTabKind, typeof FileText> = {
  'new-tab': Plus,
  files: Folder,
  changes: ListChecks,
  terminal: TerminalSquare,
  ssh: Server,
  preview: Globe,
  plan: ClipboardList,
  'side-chat': MessageSquare,
  context: ListTree,
  timeline: Clock3,
};

type TabReorder = (fromTabId: string, toTabId: string) => void;
type TabPinToggle = (tabId: string) => void;
export type OriaCoreWorkspaceTabClose = ((tabId: string) => void) & {
  // Both shell placements already forward this callback.
  tabManager?: { reorderTabs: TabReorder; togglePinTab: TabPinToggle; openNewTab?: () => void };
};

export interface OriaCoreWorkspaceTabStripProps {
  /** 面板内形态（默认）| 头行右槽形态（mac 展开态，勘误 2026-08-25：Codex 面板
   *  tab 行在工具行带内，与 Top Bar 齐平——不是第二行）。 */
  variant?: 'panel' | 'window';
  sessionId?: string | null;
  language: 'zh' | 'en';
  tabs: readonly OriaCoreWorkspaceTab[];
  changedFileCount?: number;
  dirtyFileTabIds?: ReadonlySet<string>;
  activeTabId: string | null;
  onActivateTab(tabId: string): void;
  onCloseTab: OriaCoreWorkspaceTabClose;
  onReorderTabs?: TabReorder;
  onTogglePinTab?: TabPinToggle;
  /**
   * Codex 双击重命名（R1：codex.tabs.renameTitleAriaLabel / closeNamed 插值）。
   * 可选能力——父级未接线时双击不进入编辑（铁律：不假绑定）。
   */
  onRenameTab?(tabId: string, title: string): void;
  /**
   * Codex「+」可见性映射（ta：`target==='right' && tabs.length===0 → null`）：
   * 0 侧 tab = 隐藏（方案 B 空态）。缺省 false（未启用该能力时无 +）。
   */
  showAddButton?: boolean;
  onOpenNewTab?: () => void;
  addItems?: readonly OriaCoreSidePanelAddItem[];
  onAddItem?(item: OriaCoreSidePanelAddItem): void;
  /** 「+」菜单推荐 artifacts（Codex Si 推荐节；NC 会话 artifact 列表见契约 §4.1）。 */
  addSuggested?: readonly { id: string; title: string; url?: string }[];
  onOpenSuggested?(id: string): void;
  onNavigateUrl?(url: string): void;
  /** 「+」菜单选中态（当前面板 kind；batch-3 用户报告 = 深色高亮底 → bg-control）。 */
  addSelectedKind?: OriaCoreSidePanelAddKind;
  /** 菜单为受控态（父级 OriaCoreDesktopWorkspace 持有开合状态与外部点击监听）。 */
  addMenuOpen?: boolean;
  onToggleAddMenu?(): void;
  /** Browser tab right-click: reload the browser view. */
  onReloadTab?(tabId: string): void;
  /** Browser tab right-click: open URL in external browser. */
  onOpenExternalTab?(tabId: string): void;
  /**
   * G5 右键菜单（2026-08-27 补批，codex.tabs.contextMenu.*）：批量关闭。
   * 可选能力——父级未接线时对应菜单项不渲染（铁律：不假绑定）。
   * shell 层负责跳过 side-chat（不经确认门批量关闭禁止）。
   */
  onCloseOtherTabs?(tabId: string): void;
  onCloseTabsToRight?(tabId: string): void;
}

/**
 * 「+」菜单开合状态（受控于 strip 的父级：OriaCoreDesktopWorkspace 面板内形态 /
 * OriaCoreChatShell 头行形态各持一份——mac 只渲染头行一份）。
 * 关闭理由：外部 press（非 + 按钮/菜单内）+ Escape。
 */
export function useOriaCoreWorkspaceAddMenu() {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  useEffect(() => {
    if (!addMenuOpen) return undefined;
    const closeOnOutsidePress = (event: globalThis.MouseEvent) => {
      const target = event.target as Element | null;
      if (
        target?.closest('[data-oria-core-workspace-add-tab], [data-oria-core-workspace-add-menu]')
      ) {
        return;
      }
      setAddMenuOpen(false);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setAddMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsidePress);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsidePress);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [addMenuOpen]);
  const closeAddMenu = useCallback(() => setAddMenuOpen(false), []);
  const toggleAddMenu = useCallback(() => setAddMenuOpen((open) => !open), []);
  return { addMenuOpen, closeAddMenu, toggleAddMenu };
}

/** Add menu positioned relative to the triggering button in viewport coordinates. */
export function OriaCoreSidePanelAddMenu({
  language,
  items,
  suggested,
  emptyMessage,
  selectedKind,
  anchor,
  onSelect,
  onOpenSuggested,
  onNavigateUrl,
}: {
  language: 'zh' | 'en';
  items: readonly OriaCoreSidePanelAddItem[];
  suggested: readonly { id: string; title: string; url?: string }[];
  emptyMessage: string;
  /** 当前面板 kind（Codex 无 selected 接线，按用户报告 = 深色高亮底 → bg-control，契约 §7.5.1）。 */
  selectedKind?: OriaCoreSidePanelAddKind;
  /** 「+」按钮实测 rect（{top: 按钮底+4, right: innerWidth − 按钮右}）。 */
  anchor?: { top: number; right: number } | null;
  onSelect(item: OriaCoreSidePanelAddItem): void;
  onOpenSuggested(id: string): void;
  onNavigateUrl?(url: string): void;
}) {
  useBrowserViewOcclusion(true);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const timeout = window.setTimeout(() => {
      const first = menu.querySelector<HTMLButtonElement>('[role="menuitem"]');
      first?.focus();
    }, 60);
    return () => window.clearTimeout(timeout);
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const menuItems = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    );
    const currentIndex = menuItems.findIndex((item) => item === document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIndex = (currentIndex + 1) % menuItems.length;
      menuItems[nextIndex]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const nextIndex = (currentIndex - 1 + menuItems.length) % menuItems.length;
      menuItems[nextIndex]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      menuItems[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      menuItems[menuItems.length - 1]?.focus();
    }
  };
  // 条目类 = B.Menu 原语 yI（契约 §7.2，逐字）：itemBase `outline-hidden rounded-lg
  // px-[8px] py-[5px] text-sm` + itemInteractive `group hover:bg-primary-ghost-hover
  // focus:bg-primary-ghost-hover cursor-interaction` → NC `px-2 py-[5px] rounded-lg
  // text-[13px] hover:bg-control-hover focus-visible:bg-control-hover cursor-pointer`。
  // 字号（契约 §7.8 字号体系校正）：Codex electron text-sm = 13px（CSS 证明），NC 无 13px
  // token → 任意值精确；leading 同取 Codex calc(1.25/.875)=18.57px（决定行高 28.57px）。
  const itemClass =
    'group flex w-full items-center gap-1.5 rounded-lg px-2 py-[5px] text-left text-[13px] leading-[18.57px] transition-colors hover:bg-control-hover focus-visible:bg-control-hover focus-visible:outline-none';
  // 图标 yI.icon：`shrink-0 opacity-75 group-focus:opacity-100 group-hover:opacity-100`
  const iconClass =
    'flex h-4 w-4 shrink-0 items-center justify-center opacity-75 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100';
  const containerClass = anchor
    ? 'no-drag fixed z-50 m-px min-w-[280px] select-none rounded-xl border border-border-subtle surface-floating p-1 shadow-menu'
    : 'no-drag absolute right-[80px] top-[50px] z-50 m-px min-w-[280px] select-none rounded-xl border border-border-subtle surface-floating p-1 shadow-menu';
  if (items.length === 0 && suggested.length === 0) {
    return (
      <div
        ref={menuRef}
        className={containerClass}
        {...(anchor ? { style: { top: anchor.top, right: anchor.right } } : undefined)}
        role="menu"
        data-oria-core-workspace-add-menu
        onKeyDown={handleKeyDown}
      >
        <div className="p-2 text-xs leading-5 text-text-400">{emptyMessage}</div>
      </div>
    );
  }
  return (
    <div
      ref={menuRef}
      className={containerClass}
      {...(anchor ? { style: { top: anchor.top, right: anchor.right } } : undefined)}
      role="menu"
      data-oria-core-workspace-add-menu
      onKeyDown={handleKeyDown}
    >
      {items.map((item) => {
        const Icon = item.icon;
        const selected = item.kind === selectedKind;
        return (
          <button
            key={item.kind}
            type="button"
            role="menuitem"
            data-oria-core-workspace-add-item={item.kind}
            data-oria-core-workspace-add-selected={selected || undefined}
            className={`${itemClass} ${selected ? 'bg-control text-text-100' : 'text-text-200'}`}
            onClick={() => onSelect(item)}
          >
            <span className={iconClass}>
              <Icon size={15} />
            </span>
            <span className="flex-1 whitespace-nowrap text-left">{item.title}</span>
            {/* 快捷键 = B.Item 纯文本 span（非 kbd，契约 §7.2）：`ms-2 shrink-0 text-xs
                text-codex-description` → NC text-text-400；字号（§7.8）：Codex electron
                text-xs = 12px = NC text-sm 值同 → 复用 token（NC text-xs 是 11px，不可用） */}
            {item.shortcut ? (
              <span className="ms-auto shrink-0 whitespace-nowrap ps-2 text-right text-sm text-text-400">
                {item.shortcut}
              </span>
            ) : null}
          </button>
        );
      })}
      {suggested.length > 0 ? (
        <>
          <div className="my-1 border-t border-border-subtle" />
          {/* SectionLabel（FEi）：`px-[8px] py-1 text-sm text-codex-description` →
              NC text-text-500；batch-1 的小号大写样式移除（Codex 非大写）；字号按 §7.8
              Codex electron text-sm = 13px → 任意值精确（leading 同取 18.57px） */}
          <div className="px-2 py-1 text-[13px] leading-[18.57px] text-text-500">
            {sidePanelNewTabCopy[language].suggestedHeading}
          </div>
          {suggested.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              data-oria-core-workspace-add-suggested={entry.id}
              className={`${itemClass} text-text-200`}
              onClick={() =>
                entry.url && onNavigateUrl ? onNavigateUrl(entry.url) : onOpenSuggested(entry.id)
              }
            >
              <span className={iconClass}>
                <FileText size={13} />
              </span>
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
            </button>
          ))}
        </>
      ) : null}
    </div>
  );
}

/**
 * Chat-first tab strip for the Oria Core workspace header. Keyboard behaviour
 * mirrors the Codex strip: roving tabindex, wrap-around arrows, Home/End,
 * and Delete on a closable tab (focus moves to the tab that takes its place).
 */
export function OriaCoreWorkspaceTabStrip({
  variant = 'panel',
  sessionId,
  language,
  tabs,
  changedFileCount = 0,
  dirtyFileTabIds,
  activeTabId,
  onActivateTab,
  onCloseTab,
  onReorderTabs = onCloseTab.tabManager?.reorderTabs,
  onTogglePinTab = onCloseTab.tabManager?.togglePinTab,
  onRenameTab,
  showAddButton = false,
  onOpenNewTab = onCloseTab.tabManager?.openNewTab,
  addItems = [],
  onAddItem = () => undefined,
  addSuggested = [],
  onOpenSuggested = () => undefined,
  onNavigateUrl,
  addSelectedKind,
  addMenuOpen: legacyAddMenuOpen = false,
  onToggleAddMenu = () => undefined,
  onReloadTab,
  onOpenExternalTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
}: OriaCoreWorkspaceTabStripProps) {
  const t = tabCopy[language];
  const addMenuOpen = !onOpenNewTab && legacyAddMenuOpen;
  const [browserMetadata, setBrowserMetadata] = useState<Record<string, BrowserViewPageMetaEvent>>(
    {}
  );
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const browserScope =
    sessionId && activeTabId && oriaCoreWorkspaceLauncherKind(activeTab) === 'browser'
      ? `oria-core-preview:${sessionId}:${activeTabId}`
      : null;
  useEffect(() => {
    if (!browserScope) return;
    const api = window.electronAPI?.browserView;
    let current = true;
    let receivedPageMeta = false;
    const update = (meta: BrowserViewPageMetaEvent) => {
      if (current && meta.scopeId === browserScope) {
        receivedPageMeta = true;
        setBrowserMetadata((previous) => ({ ...previous, [browserScope]: meta }));
      }
    };
    const unsubscribe = api?.onPageMeta?.(update);
    // A kept-alive tab can already have committed before this strip mounts.
    void api
      ?.getNavigationState?.({ scopeId: browserScope })
      .then((result) => {
        if (!receivedPageMeta && result.ok && result.state) {
          const { url, title, faviconUrl, isLoading } = result.state;
          update({ scopeId: browserScope, url, title: title ?? '', faviconUrl, isLoading });
        }
      })
      .catch(() => {});
    return () => {
      current = false;
      unsubscribe?.();
    };
  }, [browserScope]);
  // Anchor the portaled menu to the button for both strip variants.
  const addTabButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ top: number; right: number } | null>(null);
  const handleToggleAddMenu = () => {
    if (!addMenuOpen && addTabButtonRef.current) {
      const rect = addTabButtonRef.current.getBoundingClientRect();
      setMenuAnchor({
        top: rect.bottom + 4,
        right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - 288)),
      });
    }
    onToggleAddMenu();
  };
  const rovingTabIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeTabId)
  );
  // Codex 双击重命名（onDoubleClick → inline input；Enter/blur 提交，Escape 取消）。
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const draggedTab = useRef<{ id: string; sessionId: typeof sessionId } | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ id: string; side: 'left' | 'right' } | null>(
    null
  );
  const clearDrag = () => {
    draggedTab.current = null;
    setDropIndicator(null);
  };
  const dropSourceIndex = (tab: OriaCoreWorkspaceTab) => {
    const source = draggedTab.current;
    if (!onReorderTabs || !source || source.sessionId !== sessionId || source.id === tab.id) {
      return -1;
    }
    return tabs.findIndex(
      (candidate) => candidate.id === source.id && Boolean(candidate.pinned) === Boolean(tab.pinned)
    );
  };
  // Browser tab right-click context menu（G5 补批后：全 tab 通用；kind 决定 preview 专属项）
  const [browserCtxMenu, setBrowserCtxMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    tabId: string;
    kind: OriaCoreWorkspaceTab['kind'];
    isBrowser: boolean;
  } | null>(null);
  const contextTab = tabs.find((tab) => tab.id === browserCtxMenu?.tabId);
  useBrowserViewOcclusion(Boolean(browserCtxMenu?.visible && contextTab));
  const dismissBrowserCtxMenu = useCallback(() => setBrowserCtxMenu(null), []);

  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const [ctxMenuPosition, setCtxMenuPosition] = useState<{ left: number; top: number } | null>(
    null
  );

  useLayoutEffect(() => {
    if (!browserCtxMenu?.visible || !ctxMenuRef.current) return;
    const menu = ctxMenuRef.current;
    const rect = menu.getBoundingClientRect();
    const x = browserCtxMenu.x;
    const y = browserCtxMenu.y;

    // Clamp within viewport
    const clampedLeft = Math.min(x, window.innerWidth - rect.width - 8);
    const clampedTop = Math.min(y, window.innerHeight - rect.height - 8);

    setCtxMenuPosition({ left: Math.max(8, clampedLeft), top: Math.max(8, clampedTop) });
  }, [browserCtxMenu]);
  // 窄 tab 阈值 = Codex `@max-[4rem]/app-shell-tab`（64px 容器查询）。Codex 用容器查询
  // 判定；NC 无法沿用——chip 的 `container-type:inline-size` 会把内容宽度贡献清零（CSS
  // containment：inline-size 轴的内容不参与内在尺寸），Codex 靠 JS 定宽引擎显式 width
  // 才不受影响。NC 内容定宽 → 实测宽度 + data 属性（等价判定，铁律：不假绑定）。
  const NARROW_TAB_MAX_WIDTH = 64;
  const tabRowRef = useRef<HTMLDivElement | null>(null);
  // Agent-driven activation does not focus the trigger. Keep the selected chip
  // in the strip when the panel reopens or resizes, without moving chat focus.
  useLayoutEffect(() => {
    const row = tabRowRef.current;
    const strip = row?.parentElement;
    if (!row || !strip || !activeTabId) return;
    const revealSelected = () => {
      if (!strip.clientWidth) return;
      const chip = row.querySelector<HTMLElement>('[aria-selected="true"]')?.parentElement;
      if (!chip) return;
      // Use layout coordinates, unaffected by tab-close slide transforms.
      const left = chip.offsetLeft;
      const right = left + Math.min(chip.offsetWidth, strip.clientWidth);
      if (left < strip.scrollLeft) {
        strip.scrollTo({ left, behavior: 'instant' });
      } else if (right > strip.scrollLeft + strip.clientWidth) {
        strip.scrollTo({ left: right - strip.clientWidth, behavior: 'instant' });
      }
    };
    revealSelected();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(revealSelected);
    observer.observe(strip);
    observer.observe(row);
    return () => observer.disconnect();
  }, [activeTabId, rovingTabIndex, variant]);

  const [narrowTabIds, setNarrowTabIds] = useState<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const row = tabRowRef.current;
    if (!row) return;
    const narrow = new Set<string>();
    for (const el of row.querySelectorAll<HTMLElement>('[data-oria-core-workspace-tab-item]')) {
      const id = el.dataset.tabId;
      if (id && el.getBoundingClientRect().width <= NARROW_TAB_MAX_WIDTH) narrow.add(id);
    }
    setNarrowTabIds(narrow);
  }, [tabs, renamingTabId]);

  // V9 关闭滑动几何快照：closeTab（删除渲染前）采集，删除渲染后由下 effect 消费。
  const pendingCloseRef = useRef<{
    closedId: string;
    closedLeft: number;
    closedWidth: number;
    oldGeom: ReadonlyMap<string, { left: number; width: number }>;
  } | null>(null);
  const slideCleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (slideCleanupTimerRef.current) clearTimeout(slideCleanupTimerRef.current);
    },
    []
  );

  // V9 FLIP：删除渲染提交后，幸存 chip 先跳回关闭前位置（transform = 旧位移），
  // 强制 reflow 提交「from」态，再按 H$a._1a 公式逐个触发滑回原位。
  // offsetLeft 为布局坐标（不受 transform 影响）→ 前后几何均用它采集。
  // prefers-reduced-motion = Codex `motion-reduce:transition-none`。轻量版差异：
  // 关闭 chip 即刻卸载（无 width 锁定/出场动画，契约 §0）；快速连点时旧 run 被覆盖
  // （start 态跳回后重滑，Codex 宽度锁定协议可吸收——记录为简化差异）。
  useLayoutEffect(() => {
    const pending = pendingCloseRef.current;
    if (!pending) return;
    if (slideCleanupTimerRef.current) clearTimeout(slideCleanupTimerRef.current);
    pendingCloseRef.current = null;
    const row = tabRowRef.current;
    if (!row) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const { closedLeft, closedWidth, oldGeom } = pending;
    const movers: { el: HTMLElement; delta: number; delayMs: number; durationMs: number }[] = [];
    for (const el of row.querySelectorAll<HTMLElement>('[data-oria-core-workspace-tab-item]')) {
      const id = el.dataset.tabId;
      const old = id ? oldGeom.get(id) : undefined;
      if (!id || !old) continue;
      const delta = old.left - el.offsetLeft;
      if (delta === 0) continue;
      // H$a._1a（R2 逐字）：r=方向（动tab在闭tab哪侧）、o=动边近侧坐标、
      // s=跨度（闭tab远边到动tab近边）、c=缝隙（动边越过闭边多少）。
      const r = old.left > closedLeft ? 'end' : 'start';
      const o = r === 'start' ? old.left + old.width : old.left;
      const s = Math.max(1, Math.abs((r === 'start' ? closedLeft + closedWidth : closedLeft) - o));
      const c =
        r === 'start' ? Math.max(0, closedLeft - o) : Math.max(0, o - (closedLeft + closedWidth));
      movers.push({
        el,
        delta,
        delayMs: (CLOSE_SLIDE_DURATION_MS * c) / s,
        durationMs: Math.max(1, (CLOSE_SLIDE_DURATION_MS * closedWidth) / s),
      });
    }
    if (movers.length === 0) return;
    for (const { el, delta } of movers) {
      el.style.transition = 'none';
      el.style.transform = `translateX(${delta}px)`;
    }
    void row.offsetWidth; // 强制 reflow，提交「from」样式
    for (const { el, delayMs, durationMs } of movers) {
      el.style.transition = `transform ${durationMs}ms ${CLOSE_SLIDE_EASE} ${delayMs}ms`;
      el.style.transform = 'translateX(0px)';
    }
    // 每动者 delay+duration 恒 = 180ms（c+s = 跨度 s 定义），统一 +40ms 余量清理。
    slideCleanupTimerRef.current = setTimeout(() => {
      for (const { el } of movers) {
        el.style.transform = '';
        el.style.transition = '';
      }
    }, CLOSE_SLIDE_DURATION_MS + 40);
  }, [tabs]);

  const controllerFor = (target: HTMLElement) =>
    target.closest<HTMLElement>('[data-oria-core-workspace-tab-strip-controller]');

  const tabTriggerAt = (controller: HTMLElement | null, index: number) =>
    controller?.querySelector<HTMLButtonElement>(
      `[data-oria-core-workspace-tab-index="${String(index)}"]`
    ) ?? null;

  const focusTargetAfterClose = (closingIndex: number) => {
    const activeIndex = tabs.findIndex((tab) => tab.id === activeTabId);
    if (activeIndex >= 0 && activeIndex !== closingIndex) return activeIndex;
    if (closingIndex < tabs.length - 1) return closingIndex + 1;
    return closingIndex - 1;
  };

  const closeTab = (tab: OriaCoreWorkspaceTab, tabIndex: number, currentTarget: HTMLElement) => {
    // V9 关前采样：删除渲染前的 chip 几何（offsetLeft 布局坐标，transform 无关）。
    const chip = currentTarget.closest<HTMLElement>('[data-oria-core-workspace-tab-item]');
    const row = tabRowRef.current;
    if (chip && row) {
      const oldGeom = new Map<string, { left: number; width: number }>();
      for (const el of row.querySelectorAll<HTMLElement>('[data-oria-core-workspace-tab-item]')) {
        const id = el.dataset.tabId;
        if (id) oldGeom.set(id, { left: el.offsetLeft, width: el.offsetWidth });
      }
      pendingCloseRef.current = {
        closedId: tab.id,
        closedLeft: chip.offsetLeft,
        closedWidth: chip.offsetWidth,
        oldGeom,
      };
    }
    const controller = controllerFor(currentTarget);
    const nextTabIndex = focusTargetAfterClose(tabIndex);
    onCloseTab(tab.id);
    tabTriggerAt(controller, nextTabIndex)?.focus();
  };

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    tab: OriaCoreWorkspaceTab,
    tabIndex: number,
    canClose: boolean
  ) => {
    if (event.key === 'Delete') {
      if (!canClose) return;
      event.preventDefault();
      event.stopPropagation();
      closeTab(tab, tabIndex, event.currentTarget);
      return;
    }

    let targetIndex: number | null = null;
    if (event.key === 'ArrowRight') targetIndex = (tabIndex + 1) % tabs.length;
    if (event.key === 'ArrowLeft') {
      targetIndex = (tabIndex - 1 + tabs.length) % tabs.length;
    }
    if (event.key === 'Home') targetIndex = 0;
    if (event.key === 'End') targetIndex = tabs.length - 1;
    if (targetIndex === null) return;

    event.preventDefault();
    event.stopPropagation();
    onActivateTab(tabs[targetIndex].id);
    tabTriggerAt(controllerFor(event.currentTarget), targetIndex)?.focus();
  };

  const renderTab = (tab: OriaCoreWorkspaceTab, tabIndex: number): ReactNode => {
    const Icon = oriaCoreWorkspaceLauncherKind(tab) === 'preview' ? Eye : tabIcons[tab.kind];
    const selected = tab.id === activeTabId;
    const canClose = tab.closable && !tab.pinned;
    const dirty = dirtyFileTabIds?.has(tab.id) === true;
    const isRenaming = renamingTabId === tab.id;
    const isLegacyView = LEGACY_VIEW_KINDS.includes(tab.kind);
    const isNarrow = narrowTabIds.has(tab.id);
    const tabUrl = (tab.props as { url?: string } | undefined)?.url;
    const meta = browserMetadata[`oria-core-preview:${sessionId}:${tab.id}`];
    const currentPage = meta && tabUrl === meta.url ? meta : undefined;
    // The embedded page may use HTTP, but the renderer CSP disallows HTTP images.
    const favicon = currentPage?.faviconUrl;
    const canDisplayFavicon = favicon && /^(https:\/\/|data:image\/)/i.test(favicon);
    const pageTitle =
      currentPage &&
      (tab.title === tabUrl || (URL.canParse(tab.title) && new URL(tab.title).href === tabUrl))
        ? currentPage.title
        : undefined;
    const label =
      tab.id === ORIA_CORE_FILE_PREVIEW_TAB_ID && tab.title === 'Preview'
        ? t.filePreview
        : pageTitle ||
          (tab.title && tab.title !== oriaCoreDefaultTabTitle(tab.kind) ? tab.title : t[tab.kind]);
    const tabId = workspaceTabId('right', tab.id);
    const commitRename = (value: string) => {
      const next = value.trim();
      if (next && next !== tab.title) onRenameTab?.(tab.id, next);
      setRenamingTabId(null);
    };
    return (
      <div
        key={tab.id}
        data-oria-core-workspace-tab-item={tab.id}
        data-tab-id={tab.id}
        data-pinned={tab.pinned || undefined}
        draggable={Boolean(onReorderTabs) && !isRenaming}
        className={`group/tab no-drag relative isolate flex h-7 min-w-[90px] max-w-[160px] shrink-0 select-none items-center overflow-hidden rounded-[7px] bg-surface [contain:layout_paint] ${isNarrow ? 'data-narrow-tab' : ''}`}
        onDragStart={(event) => {
          if (!onReorderTabs || isRenaming) {
            event.preventDefault();
            return;
          }
          draggedTab.current = { id: tab.id, sessionId };
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-oria-workspace-tab', tab.id);
          dismissBrowserCtxMenu();
        }}
        onDragOver={(event) => {
          if (!draggedTab.current) return;
          const sourceIndex = dropSourceIndex(tab);
          if (sourceIndex < 0) {
            setDropIndicator(null);
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const side = sourceIndex < tabIndex ? 'right' : 'left';
          setDropIndicator((current) =>
            current?.id === tab.id && current.side === side ? current : { id: tab.id, side }
          );
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          setDropIndicator((current) => (current?.id === tab.id ? null : current));
        }}
        onDrop={(event) => {
          const sourceIndex = dropSourceIndex(tab);
          clearDrag();
          if (sourceIndex < 0) return;
          event.preventDefault();
          onReorderTabs?.(tabs[sourceIndex].id, tab.id);
        }}
        onDragEnd={clearDrag}
        onAuxClick={(event) => {
          // Codex 中键关闭协议（R2：button===1 → middle-button input）。
          if (event.button === 1 && canClose) {
            event.preventDefault();
            closeTab(tab, tabIndex, event.currentTarget);
          }
        }}
        onDoubleClick={(event) => {
          if (!onRenameTab) return;
          event.preventDefault();
          setRenamingTabId(tab.id);
        }}
        onContextMenu={(event) => {
          // G5（2026-08-27 补批）：全 tab 右键菜单（codex.tabs.contextMenu.*）；
          // preview 额外 reload/external 项（条件渲染）。
          event.preventDefault();
          event.stopPropagation();
          setBrowserCtxMenu({
            visible: true,
            x: event.clientX,
            y: event.clientY,
            tabId: tab.id,
            kind: tab.kind,
            isBrowser: oriaCoreWorkspaceLauncherKind(tab) === 'browser',
          });
        }}
      >
        {dropIndicator?.id === tab.id ? (
          <span
            aria-hidden
            data-oria-core-workspace-tab-drop-indicator={dropIndicator.side}
            className={`pointer-events-none absolute inset-y-1 z-20 w-0.5 rounded-full bg-text-100 ${dropIndicator.side === 'left' ? 'left-0.5' : 'right-0.5'}`}
          />
        ) : null}
        {/* Codex 选中/悬停 pill（R2：--app-shell-tab-background = text 5% mix surface
            ≡ NC --control-bg 5% fg → bg-control）：absolute inset-0 z-0 rounded-[7px]。 */}
        <div
          aria-hidden
          className={`pointer-events-none absolute inset-0 z-0 rounded-[7px] ${
            selected
              ? 'bg-control-active'
              : 'group-hover/tab:bg-control group-focus-within/tab:bg-control'
          }`}
        />
        <button
          type="button"
          onClick={() => onActivateTab(tab.id)}
          onKeyDown={(event) => handleTabKeyDown(event, tab, tabIndex, canClose)}
          id={tabId}
          role="tab"
          aria-selected={selected}
          {...(isLegacyView
            ? {
                'data-oria-core-workspace-view': tab.kind,
                'aria-pressed': selected,
              }
            : {})}
          aria-controls={workspaceTabPanelId('right', tab.id)}
          aria-label={label}
          aria-description={
            dirty ? (language === 'zh' ? '未保存的更改' : 'Unsaved changes') : undefined
          }
          tabIndex={tabIndex === rovingTabIndex ? 0 : -1}
          data-oria-core-workspace-tab-index={tabIndex}
          data-oria-core-workspace-tab={tab.id}
          data-oria-core-workspace-tab-kind={tab.kind}
          className={`no-drag relative z-10 flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[7px] px-2 ${canClose ? 'pr-1' : ''} ${selected ? 'text-text-100' : 'text-text-400'}`}
        >
          <span
            className={`flex min-w-0 items-center overflow-hidden group-hover/tab:shrink group-focus-within/tab:shrink ${
              isNarrow ? 'invisible' : ''
            }`}
          >
            {canDisplayFavicon ? (
              <img src={favicon} alt="" draggable={false} className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <Icon size={14} strokeWidth={1.75} />
            )}
          </span>
          {isRenaming ? (
            <input
              data-oria-core-workspace-tab-rename
              aria-label={t.renameAria}
              defaultValue={tab.title ?? ''}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setRenamingTabId(null);
                  event.preventDefault();
                  event.stopPropagation();
                } else if (event.key === 'Enter') {
                  commitRename(event.currentTarget.value);
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
              onBlur={(event) => commitRename(event.currentTarget.value)}
              className="h-4 w-32 min-w-0 border-none bg-transparent p-0 text-xs text-text-100 outline-none"
            />
          ) : (
            <span className="min-w-0 flex-auto truncate">{label}</span>
          )}
          {tab.pinned ? <Pin size={11} className="shrink-0 text-text-400" aria-hidden /> : null}
          {tab.pinned && dirty ? (
            <span
              aria-hidden
              data-oria-core-workspace-tab-dirty={tab.id}
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-text-400"
            />
          ) : null}
          {tab.kind === 'changes' && changedFileCount > 0 ? (
            <span
              data-oria-core-changes-badge
              aria-label={
                language === 'zh'
                  ? `${changedFileCount} 个文件已变更`
                  : `${changedFileCount} changed files`
              }
              className="shrink-0 rounded bg-control-active px-1 text-[10px] tabular-nums text-text-300"
            >
              {changedFileCount > 99 ? '99+' : changedFileCount}
            </span>
          ) : null}
        </button>
        {dirty && !tab.pinned ? (
          <span
            aria-hidden
            data-oria-core-workspace-tab-dirty={tab.id}
            className="pointer-events-none absolute right-2.5 z-10 h-1.5 w-1.5 rounded-full bg-text-400 transition-opacity group-hover/tab:opacity-0 group-focus-within/tab:opacity-0"
          />
        ) : null}
        {canClose ? (
          <button
            type="button"
            aria-label={t.closeNamed(label)}
            title={t.close}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (event.ctrlKey) return;
              closeTab(tab, tabIndex, event.currentTarget);
            }}
            data-oria-core-workspace-tab-close={tab.id}
            className={`no-drag relative z-10 mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-400 transition-opacity hover:bg-control-hover hover:text-text-100 focus-visible:opacity-100 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 ${selected && !dirty ? 'opacity-100' : 'opacity-0'}`}
          >
            <X size={10} />
          </button>
        ) : null}
      </div>
    );
  };

  const renderTablist = (): ReactNode => (
    <div
      className="relative isolate z-10 hide-scrollbar flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden scroll-smooth motion-reduce:scroll-auto [contain:layout_paint]"
      role="tablist"
      aria-label={t.strip}
      data-oria-core-workspace-tab-strip
    >
      <div ref={tabRowRef} className="relative flex h-full w-max shrink-0 items-center gap-1">
        {tabs.map((tab, index) => renderTab(tab, index))}
      </div>
      {showAddButton ? (
        <button
          ref={addTabButtonRef}
          type="button"
          aria-label={t.addTab}
          aria-haspopup={onOpenNewTab ? undefined : 'menu'}
          aria-expanded={onOpenNewTab ? undefined : addMenuOpen}
          title={addMenuOpen ? undefined : t.addTab}
          data-oria-core-workspace-add-tab
          data-testid="add-workspace-tab"
          onClick={onOpenNewTab ?? handleToggleAddMenu}
          className={`no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${actionButtonClass(addMenuOpen)}`}
        >
          <Plus size={16} />
        </button>
      ) : null}
    </div>
  );

  return (
    <>
      {variant === 'panel' ? (
        <div
          className="draggable isolate flex h-toolbar shrink-0 items-center border-b border-border-subtle pl-2 pr-[48px] [contain:layout_paint]"
          style={{ boxShadow: 'inset 0 -1px hsl(var(--border-subtle) / 0.08)' }}
          data-oria-core-workspace-tab-strip-controller="right"
        >
          {renderTablist()}
        </div>
      ) : (
        <div
          className="isolate relative flex h-toolbar min-w-0 flex-1 items-center [contain:layout_paint]"
          data-oria-core-workspace-tab-strip-controller="right"
        >
          {renderTablist()}
        </div>
      )}
      {addMenuOpen && menuAnchor
        ? createPortal(
            <OriaCoreSidePanelAddMenu
              language={language}
              items={addItems}
              suggested={addSuggested}
              emptyMessage={sidePanelNewTabCopy[language].empty}
              selectedKind={addSelectedKind}
              anchor={menuAnchor}
              onSelect={onAddItem}
              onOpenSuggested={onOpenSuggested}
              onNavigateUrl={onNavigateUrl}
            />,
            document.body
          )
        : null}
      {/* Tab right-click context menu（G5 补批：codex.tabs.contextMenu.* R1 五键） */}
      {browserCtxMenu?.visible && contextTab ? (
        <>
          <div className="fixed inset-0 z-40" onClick={dismissBrowserCtxMenu} />
          <div
            ref={ctxMenuRef}
            className="fixed z-50 w-48 rounded-md border border-border-subtle bg-panel/95 p-1 shadow-menu backdrop-blur-sm"
            style={ctxMenuPosition ?? { left: browserCtxMenu.x, top: browserCtxMenu.y }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') dismissBrowserCtxMenu();
            }}
            data-oria-core-tab-context-menu
          >
            {contextTab.closable && !contextTab.pinned ? (
              <button
                type="button"
                data-oria-core-tab-ctx-close
                onClick={() => {
                  dismissBrowserCtxMenu();
                  onCloseTab(browserCtxMenu.tabId);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                {t.contextMenu.close}
              </button>
            ) : null}
            {onTogglePinTab ? (
              <button
                type="button"
                data-oria-core-tab-ctx-pin
                onClick={() => {
                  dismissBrowserCtxMenu();
                  onTogglePinTab(browserCtxMenu.tabId);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                {contextTab.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                {contextTab.pinned ? t.contextMenu.unpin : t.contextMenu.pin}
              </button>
            ) : null}
            {onCloseOtherTabs ? (
              <button
                type="button"
                data-oria-core-tab-ctx-close-others
                onClick={() => {
                  dismissBrowserCtxMenu();
                  onCloseOtherTabs(browserCtxMenu.tabId);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                {t.contextMenu.closeOtherTabs}
              </button>
            ) : null}
            {onCloseTabsToRight ? (
              <button
                type="button"
                data-oria-core-tab-ctx-close-right
                onClick={() => {
                  dismissBrowserCtxMenu();
                  onCloseTabsToRight(browserCtxMenu.tabId);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                {t.contextMenu.closeTabsToTheRight}
              </button>
            ) : null}
            {browserCtxMenu.isBrowser && onReloadTab ? (
              <button
                type="button"
                data-oria-core-tab-ctx-reload
                onClick={() => {
                  dismissBrowserCtxMenu();
                  onReloadTab(browserCtxMenu.tabId);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                <RefreshCw size={14} />
                {t.contextMenu.reload}
              </button>
            ) : null}
            {browserCtxMenu.isBrowser && onOpenExternalTab ? (
              <button
                type="button"
                data-oria-core-tab-ctx-external
                onClick={() => {
                  dismissBrowserCtxMenu();
                  onOpenExternalTab(browserCtxMenu.tabId);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
              >
                <ExternalLink size={14} />
                {t.contextMenu.openExternalBrowser}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}
