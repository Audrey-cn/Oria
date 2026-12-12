import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import {
  Archive,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  FileText,
  FolderOpen,
  ListChecks,
  MoreHorizontal,
  Plus,
} from 'lucide-react';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { useSidebarStore } from '../model/useSidebarStore';
import { CHATS_DEFAULT_MAX_ITEMS, SHOW_MORE_INCREMENT } from '../model/sidebar-constants';
import { ThreadRow } from './ThreadRow';
import { shellCopy } from './shell.utils';
import { sidebarRail } from './sidebarRail';
import type { ChatSession } from '../../../entities/session';
import type { AppSettings } from '../../../types';
import type { SidebarSubagentSummary, TaskStatus } from '../model/sidebar-types';
import type { ConversationSelectionProps } from '../model/conversation-management';
import type { SidebarConversationItem } from '../model/sidebar-projection';
import { ProfileHandoffWorkflowGroup } from './ProfileHandoffWorkflowGroup';

const MENU_WIDTH = 192;
const SUBMENU_WIDTH = 192;
const MENU_MARGIN = 8;

interface FloatingMenuPosition {
  left: number;
  top: number;
  submenuSide: 'left' | 'right';
}

interface ChatsSectionProps extends ConversationSelectionProps {
  title?: string;
  showWhenEmpty?: boolean;
  onNewRecent?: () => void;
  sessions: ChatSession[];
  items?: SidebarConversationItem[];
  currentSessionId: string;
  settings: AppSettings;
  automationByThreadId?: Record<string, string>;
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  isUnreadBySessionId?: Readonly<Record<string, boolean>>;
  onSelect: (id: string) => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
  canDragSession?: (session: ChatSession) => boolean;
  onSessionDragStart?: (event: React.DragEvent<HTMLDivElement>, session: ChatSession) => void;
  onSessionDragEnd?: () => void;
  canDropToRecent?: boolean;
  isRecentDropTarget?: boolean;
  onRecentDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
  onRecentDragLeave?: (event: React.DragEvent<HTMLDivElement>) => void;
  onRecentDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
  onArchiveAllSessions?: () => void;
  onManageConversations?: () => void;
  onRenameWorkflow?: (workflowId: string, title: string) => void;
  onArchiveWorkflow?: (workflowId: string) => void;
}

export function ChatsSection({
  title,
  showWhenEmpty = false,
  onNewRecent,
  sessions,
  items,
  currentSessionId,
  settings,
  automationByThreadId,
  taskStatusBySessionId = {},
  subagentSummaryBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  isUnreadBySessionId = {},
  isManagingConversations = false,
  selectedSessionIds,
  onToggleConversationSelection,
  onSelect,
  onContextMenu,
  canDragSession,
  onSessionDragStart,
  onSessionDragEnd,
  canDropToRecent = false,
  isRecentDropTarget = false,
  onRecentDragOver,
  onRecentDragLeave,
  onRecentDrop,
  onArchiveAllSessions,
  onManageConversations,
  onRenameWorkflow,
  onArchiveWorkflow,
}: ChatsSectionProps) {
  const collapsedSections = useSidebarStore((s) => s.collapsedSections);
  const toggleSectionCollapsed = useSidebarStore((s) => s.toggleSectionCollapsed);
  const organizeMode = useSidebarStore((s) => s.organizeMode);
  const setOrganizeMode = useSidebarStore((s) => s.setOrganizeMode);
  const threadSortKey = useSidebarStore((s) => s.threadSortKey);
  const setThreadSortKey = useSidebarStore((s) => s.setThreadSortKey);
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];
  const sectionTitle = title ?? (settings.language === 'zh' ? '最近' : 'Recent');
  const isCollapsed = collapsedSections.chats ?? false;
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<'organize' | 'sort' | null>(null);
  const [menuPosition, setMenuPosition] = useState<FloatingMenuPosition | null>(null);
  const [confirmArchiveAll, setConfirmArchiveAll] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const conversationItems: SidebarConversationItem[] =
    items ?? sessions.map((session) => ({ kind: 'session' as const, session }));

  useBrowserViewOcclusion(
    isMenuOpen &&
      Boolean(menuPosition) &&
      (conversationItems.length > 0 ||
        isCollapsed ||
        Boolean(onManageConversations) ||
        Boolean(showWhenEmpty) ||
        Boolean(onNewRecent))
  );

  const [expandedCount, setExpandedCount] = useState(CHATS_DEFAULT_MAX_ITEMS);
  const hasMore = conversationItems.length > expandedCount;
  const visibleItems = useMemo(
    () => conversationItems.slice(0, expandedCount),
    [conversationItems, expandedCount]
  );

  const updateMenuPosition = useCallback(() => {
    const rect = menuButtonRef.current?.getBoundingClientRect();
    if (!rect || typeof window === 'undefined') return;
    const left = Math.min(
      Math.max(MENU_MARGIN, rect.right - MENU_WIDTH),
      window.innerWidth - MENU_WIDTH - MENU_MARGIN
    );
    const top = Math.min(
      Math.max(MENU_MARGIN, rect.bottom + 4),
      window.innerHeight - (onManageConversations ? 150 : 118)
    );
    const submenuFitsRight =
      left + MENU_WIDTH + SUBMENU_WIDTH - 4 <= window.innerWidth - MENU_MARGIN;
    setMenuPosition({
      left,
      top,
      submenuSide: submenuFitsRight ? 'right' : 'left',
    });
  }, [onManageConversations]);

  const closeMenu = useCallback(() => {
    setIsMenuOpen(false);
    setActiveSubmenu(null);
    setMenuPosition(null);
  }, []);

  useEscapeDismissLayer({ enabled: isMenuOpen, onDismiss: closeMenu, priority: 100 });

  const toggleMenu = useCallback(() => {
    if (isMenuOpen) {
      closeMenu();
      return;
    }
    updateMenuPosition();
    setIsMenuOpen(true);
  }, [closeMenu, isMenuOpen, updateMenuPosition]);

  useLayoutEffect(() => {
    if (!isMenuOpen) return;
    updateMenuPosition();
    const handleUpdate = () => updateMenuPosition();
    window.addEventListener('resize', handleUpdate);
    window.addEventListener('scroll', handleUpdate, true);
    return () => {
      window.removeEventListener('resize', handleUpdate);
      window.removeEventListener('scroll', handleUpdate, true);
    };
  }, [isMenuOpen, updateMenuPosition]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuButtonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      closeMenu();
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [closeMenu, isMenuOpen]);

  if (
    conversationItems.length === 0 &&
    !isCollapsed &&
    !onManageConversations &&
    !showWhenEmpty &&
    !onNewRecent
  )
    return null;

  return (
    <div className="mb-1">
      <div
        data-sidebar-section-row
        data-sidebar-section="chats"
        data-sidebar-recent-drop-target={isRecentDropTarget ? 'true' : 'false'}
        onDragOver={canDropToRecent ? onRecentDragOver : undefined}
        onDragLeave={canDropToRecent ? onRecentDragLeave : undefined}
        onDrop={canDropToRecent ? onRecentDrop : undefined}
        className={`${sidebarRail.sectionHeading} ${
          isRecentDropTarget ? 'bg-accent/10 text-text-200 ring-1 ring-inset ring-accent/60' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => toggleSectionCollapsed('chats')}
          className="flex min-w-0 flex-1 items-center text-left transition-colors hover:text-text-200"
        >
          <span className="truncate">{sectionTitle}</span>
        </button>
        <div
          className={`${sidebarRail.sectionActionGroup} transition-opacity duration-200 ease-out ${
            isMenuOpen
              ? 'opacity-100'
              : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
          }`}
        >
          {onNewRecent && (
            <button
              type="button"
              onClick={onNewRecent}
              className={`${sidebarRail.sectionActionButton} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent`}
              aria-label={t.newThread}
              title={t.newThread}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          )}
          <button
            ref={menuButtonRef}
            type="button"
            onClick={toggleMenu}
            className={`${sidebarRail.sectionActionButton} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
              isMenuOpen ? 'text-text-100' : 'text-text-500 hover:text-text-100'
            }`}
            aria-label={t.threadActions}
            title={t.threadActions}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
        {isMenuOpen &&
          menuPosition &&
          createPortal(
            <div
              ref={menuRef}
              data-sidebar-group-menu="chats"
              className="fixed z-menu w-48 overflow-visible rounded-[10px] border border-border-subtle surface-floating p-1 shadow-popover"
              style={{ left: menuPosition.left, top: menuPosition.top }}
              onMouseLeave={() => setActiveSubmenu(null)}
            >
              {onManageConversations && (
                <button
                  type="button"
                  data-conversation-management-start
                  onClick={() => {
                    closeMenu();
                    onManageConversations();
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                >
                  <ListChecks size={14} />
                  <span className="min-w-0 flex-1 truncate">{t.manageConversations}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!onArchiveAllSessions || sessions.length === 0) return;
                  closeMenu();
                  setConfirmArchiveAll(true);
                }}
                disabled={!onArchiveAllSessions || sessions.length === 0}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-text-300"
              >
                <Archive size={14} />
                <span className="min-w-0 flex-1 truncate">{t.archiveAllChats}</span>
              </button>
              <div className="mx-1 my-1 border-t border-border-subtle" />
              <button
                type="button"
                onMouseEnter={() => setActiveSubmenu('organize')}
                onFocus={() => setActiveSubmenu('organize')}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <FolderOpen size={14} />
                <span className="min-w-0 flex-1 truncate">{t.organizeSidebar}</span>
                <ChevronRight size={16} className="text-text-500" />
              </button>
              <button
                type="button"
                onMouseEnter={() => setActiveSubmenu('sort')}
                onFocus={() => setActiveSubmenu('sort')}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <Clock3 size={14} />
                <span className="min-w-0 flex-1 truncate">{t.sortBy}</span>
                <ChevronRight size={16} className="text-text-500" />
              </button>
              {activeSubmenu && (
                <div
                  data-sidebar-group-submenu={activeSubmenu}
                  className={`absolute z-submenu w-48 rounded-[10px] border border-border-subtle surface-floating p-1 shadow-popover ${
                    activeSubmenu === 'organize'
                      ? onManageConversations
                        ? 'top-[74px]'
                        : 'top-[42px]'
                      : onManageConversations
                        ? 'top-[106px]'
                        : 'top-[74px]'
                  }`}
                  style={
                    menuPosition.submenuSide === 'right'
                      ? { left: MENU_WIDTH - 4 }
                      : { right: MENU_WIDTH - 4 }
                  }
                >
                  {activeSubmenu === 'organize' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setOrganizeMode('projects');
                          closeMenu();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                      >
                        {organizeMode === 'projects' ? (
                          <Check size={14} />
                        ) : (
                          <FolderOpen size={14} />
                        )}
                        <span className="min-w-0 flex-1 truncate">{t.byProject}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOrganizeMode('all-chats');
                          closeMenu();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                      >
                        {organizeMode === 'all-chats' ? <Check size={14} /> : <Clock3 size={14} />}
                        <span className="min-w-0 flex-1 truncate">{t.chronologicalList}</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setThreadSortKey('updated_at');
                          closeMenu();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                      >
                        {threadSortKey === 'updated_at' ? (
                          <Check size={14} />
                        ) : (
                          <Clock3 size={14} />
                        )}
                        <span className="min-w-0 flex-1 truncate">{t.updated}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setThreadSortKey('created_at');
                          closeMenu();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                      >
                        {threadSortKey === 'created_at' ? (
                          <Check size={14} />
                        ) : (
                          <CalendarDays size={14} />
                        )}
                        <span className="min-w-0 flex-1 truncate">{t.created}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setThreadSortKey('title');
                          closeMenu();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                      >
                        {threadSortKey === 'title' ? <Check size={14} /> : <FileText size={14} />}
                        <span className="min-w-0 flex-1 truncate">{t.titleSort}</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>,
            document.body
          )}
      </div>
      {!isCollapsed && (
        <div>
          {conversationItems.length === 0 && showWhenEmpty ? (
            <div className="flex h-8 items-center rounded-md px-2 text-sm text-text-400">
              {t.noThreads}
            </div>
          ) : (
            <>
              {visibleItems.map((item) =>
                item.kind === 'workflow' ? (
                  <ProfileHandoffWorkflowGroup
                    key={item.group.workflow.workflowId}
                    group={item.group}
                    currentSessionId={currentSessionId}
                    language={settings.language}
                    taskStatusBySessionId={taskStatusBySessionId}
                    subagentSummaryBySessionId={subagentSummaryBySessionId}
                    queuedTurnCountBySessionId={queuedTurnCountBySessionId}
                    pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
                    isManagingConversations={isManagingConversations}
                    selectedSessionIds={selectedSessionIds}
                    onToggleConversationSelection={onToggleConversationSelection}
                    onSelect={onSelect}
                    onContextMenu={onContextMenu}
                    onRenameWorkflow={onRenameWorkflow}
                    onArchiveWorkflow={onArchiveWorkflow}
                  />
                ) : (
                  <ThreadRow
                    key={item.session.id}
                    session={item.session}
                    currentSessionId={currentSessionId}
                    taskStatus={taskStatusBySessionId[item.session.id] ?? 'idle'}
                    subagentSummary={subagentSummaryBySessionId[item.session.id]}
                    queuedTurnCount={queuedTurnCountBySessionId[item.session.id] ?? 0}
                    queuePaused={pausedTurnQueueBySessionId[item.session.id] ?? false}
                    isUnread={isUnreadBySessionId[item.session.id] ?? false}
                    automationName={automationByThreadId?.[item.session.id]}
                    language={settings.language}
                    actionsLabel={t.threadActions}
                    selectionLabel={t.selectConversation}
                    isManaging={isManagingConversations}
                    isSelected={selectedSessionIds?.has(item.session.id)}
                    draggable={canDragSession?.(item.session) ?? false}
                    onSelect={onSelect}
                    onToggleSelection={onToggleConversationSelection}
                    onContextMenu={onContextMenu}
                    onDragStart={onSessionDragStart}
                    onDragEnd={onSessionDragEnd}
                  />
                )
              )}
              {hasMore && (
                <button
                  type="button"
                  data-sidebar-chats-show-more
                  className="flex h-8 w-full items-center rounded-md px-2 text-left text-xs font-medium text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  onClick={() =>
                    setExpandedCount((prev) =>
                      Math.min(prev + SHOW_MORE_INCREMENT, conversationItems.length)
                    )
                  }
                >
                  {t.showMore}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {confirmArchiveAll && (
        <ConfirmDialog
          message={t.confirmArchiveAllChats}
          confirmLabel={t.archiveAllChats}
          onConfirm={() => {
            onArchiveAllSessions?.();
            setConfirmArchiveAll(false);
          }}
          onCancel={() => setConfirmArchiveAll(false)}
        />
      )}
    </div>
  );
}
