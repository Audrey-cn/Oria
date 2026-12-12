import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { PanelLeft, Search } from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { useSidebarStore } from '../model/useSidebarStore';
import { SidebarHeader } from './SidebarHeader';
import {
  SidebarContent,
  type SidebarProjectListState,
  type SidebarSessionSelectionOptions,
} from './SidebarContent';
import { SidebarFooter } from './SidebarFooter';
import { ThreadContextMenu } from './ThreadContextMenu';
import { ProjectContextMenu } from './ProjectContextMenu';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import { InlineEdit } from '../../../shared/ui/InlineEdit';
import { useEdgeResize } from '../model/useEdgeResize';
import { actionButtonClass, shellCopy } from './shell.utils';
import { FLOATING_HEADER_LEFTPAD } from './CodexHeader';
import { copyText } from '../../../shared/utils';
import type { AppSettings } from '../../../types';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
  SidebarProjectRestoreTarget,
} from '../../../entities/session';
import type { AutomationItem, SidebarSubagentSummary, TaskStatus } from '../model/sidebar-types';
import type { SidebarConnectionGroup } from '../model/sidebar-projection';
import {
  FULL_PRODUCT_SHELL_CAPABILITIES,
  type ProductShellCapabilities,
} from '../../../shared/types/product-shell-capabilities';
import {
  canAssignSessionToProject,
  canAssignSessionToRecent,
  canReassignSessionWorkspace,
  SESSION_PROJECT_DRAG_TYPE,
} from '../model/session-project-move';

function getIsMac() {
  if (typeof navigator === 'undefined') return false;
  return (
    /Mac|iPod|iPhone|iPad/.test(navigator.platform) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

const SidebarModeContext = createContext<ReactNode>(undefined);

/** Forward the shell mode through frame helpers that do not own sidebar controls. */
export function CodexSidebarModeProvider({
  modeToggle,
  children,
}: {
  modeToggle?: ReactNode;
  children: ReactNode;
}) {
  return <SidebarModeContext.Provider value={modeToggle}>{children}</SidebarModeContext.Provider>;
}

export function projectRemovalConfirmationCopy(language: 'zh' | 'en'): string {
  return language === 'zh'
    ? '仅从项目列表中移除此项目？文件、对话、Git worktrees 和分支都会保留。'
    : 'Remove this project from the project list? files, conversations, Git worktrees, and branches will be retained.';
}

export function resolveSidebarResizeKeySize(
  key: string,
  currentSize: number,
  minSize: number,
  maxSize: number
): number | undefined {
  const clamped = (size: number) => Math.min(maxSize, Math.max(minSize, size));
  if (key === 'ArrowLeft') return clamped(currentSize - 8);
  if (key === 'ArrowRight') return clamped(currentSize + 8);
  if (key === 'Home') return minSize;
  if (key === 'End') return maxSize;
  return undefined;
}

/** Resolve a project from the sidebar projects list by matching against all
 *  known session.projectId formats: raw id, oriaCoreProjectId, or the composite
 *  view ID produced by oriaCoreProjectViewId (oria-core-project:<profile>:<rawId>). */
function resolveContextProject(
  projects: readonly ProjectItem[],
  sessionProjectId: string | null | undefined
): ProjectItem | undefined {
  if (!sessionProjectId) return undefined;
  return projects.find((p) => {
    if (p.id === sessionProjectId) return true;
    if (p.oriaCoreProjectId === sessionProjectId) return true;
    const raw = p.oriaCoreProjectId ?? p.id;
    const composite = `oria-core-project:${p.profile ?? 'launch'}:${encodeURIComponent(raw)}`;
    return composite === sessionProjectId;
  });
}

interface CodexSidebarProps {
  sessions: ChatSession[];
  profileHandoffWorkflows?: readonly ConversationProfileHandoffWorkflow[];
  projects: ProjectItem[];
  projectListState?: SidebarProjectListState;
  selectedProjectId?: string;
  currentSessionId: string;
  settings: AppSettings;
  automations?: AutomationItem[];
  connectionGroups?: readonly SidebarConnectionGroup[];
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  isUnreadBySessionId?: Readonly<Record<string, boolean>>;
  capabilities?: ProductShellCapabilities['sidebar'];
  confirmDelete?: boolean;
  onSelect: (id: string, options?: SidebarSessionSelectionOptions) => void;
  onNew: () => void;
  onNewRecent?: () => void;
  onDelete?: (id: string) => void;
  onArchiveSessions?: (sessionIds: string[]) => Promise<{ failedIds: string[] } | void>;
  onArchive?: (id: string) => void;
  onRenameSession?: (id: string, title: string) => void;
  onPinSession?: (id: string) => void;
  onMarkUnread?: (id: string) => void;
  onShare?: (id: string) => void;
  onDuplicateThread?: (id: string) => void;
  onOpenInNewWindow?: (id: string) => void;
  onCopySessionId?: (id: string) => void;
  onCopyWorkingDirectory?: (id: string) => void;
  onOpenThreadHistory?: (id: string) => void;
  onCopyAsMarkdown?: (id: string) => void;
  onCopyDeeplink?: (id: string) => void;
  onAddAutomation?: (threadId: string) => void;
  onEditAutomation?: (automationId: string) => void;
  onCreateAutomation?: () => void;
  onToggleAutomation?: (automationId: string) => void;
  onDeleteAutomation?: (automationId: string) => void;
  onOpenSettings: () => void;
  onOpenAppearanceSettings?: () => void;
  onOpenHelp?: () => void;
  onOpenShortcuts?: () => void;
  onOpenArchivedSessions?: () => void;
  onOpenAutomations?: () => void;
  onOpenPlugins?: () => void;
  onArchiveAllSessions?: () => void;
  onCreateProject: (target?: SidebarProjectRestoreTarget) => void;
  onCreateProjectSession?: (project: ProjectItem) => void;
  onCreateManagedWorktreeTask?: (project: ProjectItem) => void;
  isCreatingManagedWorktree?: (projectId: string) => boolean;
  onSelectProject: (project: ProjectItem) => void;
  onOpenProjectFiles?: (project: ProjectItem) => void;
  onOpenProjectTerminal?: (project: ProjectItem) => void;
  onDeleteProject?: (project: ProjectItem) => void;
  onRenameProject?: (project: ProjectItem, name: string) => void;
  onSelectAutomation?: (automationId: string) => void;
  onRenameProfileHandoffWorkflow?: (workflowId: string, title: string) => void;
  onArchiveProfileHandoffWorkflow?: (workflowId: string) => void;
  onReassignSessionWorkspace?: (
    session: ChatSession,
    project: ProjectItem | null
  ) => Promise<boolean | void>;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  closeThreshold?: number;
  onWidthChange?: (width: number) => void;
  onRequestClose?: () => void;
  /** 窗口行形态（B8 批2，勘误 2026-08-24 §3 更正）：窗口行=透明拖拽条，
   *  侧栏表面直达 y=0 —— 顶部 46px 条带内放折叠按钮（98px 让位红绿灯），
   *  内容从 y=46 开始。 */
  floatingWindowHeader?: boolean;
  /** 折叠/展开按钮（floatingWindowHeader 时渲染在侧栏顶部条带；缺省则不渲染）。 */
  onToggleSidebar?: () => void;
  modeToggle?: ReactNode;
}

export function CodexSidebar({
  sessions,
  profileHandoffWorkflows,
  projects,
  projectListState,
  selectedProjectId,
  currentSessionId,
  settings,
  automations,
  connectionGroups,
  taskStatusBySessionId,
  subagentSummaryBySessionId,
  queuedTurnCountBySessionId,
  pausedTurnQueueBySessionId,
  isUnreadBySessionId,
  capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.sidebar,
  confirmDelete = false,
  onSelect,
  onNew,
  onNewRecent,
  onDelete,
  onArchiveSessions,
  onArchive,
  onRenameSession,
  onPinSession,
  onMarkUnread,
  onShare,
  onDuplicateThread: _onDuplicateThread,
  onOpenInNewWindow,
  onCopySessionId: _onCopySessionId,
  onCopyWorkingDirectory,
  onOpenThreadHistory,
  onCopyAsMarkdown,
  onCopyDeeplink,
  onAddAutomation: _onAddAutomation,
  onEditAutomation: _onEditAutomation,
  onToggleAutomation,
  onOpenSettings,
  onOpenAppearanceSettings,
  onOpenHelp,
  onOpenShortcuts,
  onOpenArchivedSessions,
  onOpenAutomations,
  onOpenPlugins,
  onArchiveAllSessions,
  onCreateProject,
  onCreateProjectSession,
  onCreateManagedWorktreeTask,
  isCreatingManagedWorktree,
  onSelectProject,
  onOpenProjectFiles,
  onOpenProjectTerminal,
  onDeleteProject,
  onRenameProject,
  onSelectAutomation,
  onRenameProfileHandoffWorkflow,
  onArchiveProfileHandoffWorkflow,
  onReassignSessionWorkspace,
  width = 276,
  minWidth = 220,
  maxWidth = 420,
  closeThreshold,
  onWidthChange,
  onRequestClose,
  floatingWindowHeader = false,
  onToggleSidebar,
  modeToggle,
}: CodexSidebarProps) {
  const inheritedModeToggle = useContext(SidebarModeContext);
  const sidebarModeToggle = modeToggle ?? inheritedModeToggle;
  const [isMac, setIsMac] = useState(false);
  const [pendingDeleteSessionId, setPendingDeleteSessionId] = useState<string | null>(null);
  const [pendingRemoveProject, setPendingRemoveProject] = useState<ProjectItem | null>(null);
  const [pendingRenameProject, setPendingRenameProject] = useState<{
    project: ProjectItem;
    position: { x: number; y: number };
  } | null>(null);
  const [draggedSessionId, setDraggedSessionId] = useState<string | null>(null);
  const [sessionDropProjectId, setSessionDropProjectId] = useState<string | null>(null);
  const [isRecentDropTarget, setIsRecentDropTarget] = useState(false);
  const [movingSessionIds, setMovingSessionIds] = useState<ReadonlySet<string>>(() => new Set());
  const movingSessionIdsRef = useRef(new Set<string>());

  useEffect(() => {
    setIsMac(getIsMac());
  }, []);

  const contextMenu = useSidebarStore((s) => s.contextMenu);
  const closeContextMenu = useSidebarStore((s) => s.closeContextMenu);
  const openContextMenu = useSidebarStore((s) => s.openContextMenu);
  const chatSearchOpen = useSidebarStore((s) => s.chatSearchOpen);
  const setChatSearchOpen = useSidebarStore((s) => s.setChatSearchOpen);
  // The shell owns the shortcut; the sidebar always opens and focuses its modal.
  const handleOpenChatSearch = useCallback(() => {
    closeContextMenu();
    setChatSearchOpen(true);
    const input = document.querySelector<HTMLInputElement>(
      '[data-chat-search-palette] input[role="combobox"]'
    );
    input?.focus();
    input?.select();
  }, [closeContextMenu, setChatSearchOpen]);
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];
  const { panelRef, resizeHandleRef, isResizing, handleResizeStart, handleResizeReset } =
    useEdgeResize({
      edge: 'right',
      currentSize: width,
      // Codex C4a defaultSize:275（双击 reset 目标，契约 2026-08-24 §3.3；
      // 常量在 ChatShell.utils，此处字面量避免 codex-shell↔chat-shell 环）
      defaultSize: 275,
      minSize: minWidth,
      maxSize: maxWidth,
      closeThreshold,
      onSizeChange: onWidthChange,
      onRequestClose,
    });

  const handleSelect = useCallback(
    (id: string, options?: SidebarSessionSelectionOptions) => {
      closeContextMenu();
      onSelect(id, options);
    },
    [closeContextMenu, onSelect]
  );

  const handleContextMenu = useCallback(
    (event: React.MouseEvent, sessionId: string) => {
      event.preventDefault();
      const anchor = event.type === 'click' ? event.currentTarget.getBoundingClientRect() : null;
      openContextMenu({
        type: 'thread',
        targetId: sessionId,
        x: anchor?.left ?? event.clientX,
        y: anchor?.bottom ?? event.clientY,
      });
    },
    [openContextMenu]
  );

  const handleProjectContextMenu = useCallback(
    (event: React.MouseEvent, projectId: string) => {
      event.preventDefault();
      openContextMenu({ type: 'project', targetId: projectId, x: event.clientX, y: event.clientY });
    },
    [openContextMenu]
  );

  const canDragSession = useCallback(
    (session: ChatSession) =>
      Boolean(
        onReassignSessionWorkspace &&
        canReassignSessionWorkspace(session, taskStatusBySessionId?.[session.id] ?? 'idle')
      ),
    [onReassignSessionWorkspace, taskStatusBySessionId]
  );

  const requestSessionWorkspaceReassignment = useCallback(
    async (sessionId: string, projectId: string | null) => {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      const project = projectId ? projects.find((candidate) => candidate.id === projectId) : null;
      if (
        !session ||
        !canDragSession(session) ||
        !onReassignSessionWorkspace ||
        (projectId
          ? !project || !canAssignSessionToProject(session, project)
          : !canAssignSessionToRecent(session)) ||
        movingSessionIdsRef.current.has(sessionId)
      ) {
        return;
      }

      movingSessionIdsRef.current.add(sessionId);
      setMovingSessionIds(new Set(movingSessionIdsRef.current));
      try {
        await onReassignSessionWorkspace(session, project ?? null);
      } finally {
        movingSessionIdsRef.current.delete(sessionId);
        setMovingSessionIds(new Set(movingSessionIdsRef.current));
      }
    },
    [canDragSession, onReassignSessionWorkspace, projects, sessions]
  );

  const handleSessionDragStart = useCallback(
    (event: React.DragEvent<HTMLDivElement>, session: ChatSession) => {
      if (!canDragSession(session)) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(SESSION_PROJECT_DRAG_TYPE, session.id);
      setDraggedSessionId(session.id);
    },
    [canDragSession]
  );

  const clearSessionDrag = useCallback(() => {
    setDraggedSessionId(null);
    setSessionDropProjectId(null);
    setIsRecentDropTarget(false);
  }, []);

  const canDropOnProject = useCallback(
    (project: ProjectItem) => {
      const session = sessions.find((candidate) => candidate.id === draggedSessionId);
      return Boolean(session && canAssignSessionToProject(session, project));
    },
    [draggedSessionId, sessions]
  );

  const handleProjectDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => {
      if (!draggedSessionId || !canDropOnProject(project)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setSessionDropProjectId(project.id);
    },
    [canDropOnProject, draggedSessionId]
  );

  const handleProjectDragLeave = useCallback(
    (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => {
      const nextTarget = event.relatedTarget;
      if (
        typeof Node !== 'undefined' &&
        nextTarget instanceof Node &&
        event.currentTarget?.contains(nextTarget)
      )
        return;
      setSessionDropProjectId((current) => (current === project.id ? null : current));
    },
    []
  );

  const handleProjectDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => {
      event.preventDefault();
      const sessionId =
        event.dataTransfer.getData(SESSION_PROJECT_DRAG_TYPE).trim() || draggedSessionId;
      clearSessionDrag();
      if (sessionId) void requestSessionWorkspaceReassignment(sessionId, project.id);
    },
    [clearSessionDrag, draggedSessionId, requestSessionWorkspaceReassignment]
  );

  const handleRecentDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const session = sessions.find((candidate) => candidate.id === draggedSessionId);
      if (!session || !canAssignSessionToRecent(session)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setIsRecentDropTarget(true);
    },
    [draggedSessionId, sessions]
  );

  const handleRecentDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget;
    if (
      typeof Node !== 'undefined' &&
      nextTarget instanceof Node &&
      event.currentTarget?.contains(nextTarget)
    )
      return;
    setIsRecentDropTarget(false);
  }, []);

  const handleRecentDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      const sessionId =
        event.dataTransfer.getData(SESSION_PROJECT_DRAG_TYPE).trim() || draggedSessionId;
      clearSessionDrag();
      if (sessionId) void requestSessionWorkspaceReassignment(sessionId, null);
    },
    [clearSessionDrag, draggedSessionId, requestSessionWorkspaceReassignment]
  );
  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const nextSize = resolveSidebarResizeKeySize(event.key, width, minWidth, maxWidth);
      if (nextSize === undefined) return;
      event.preventDefault();
      onWidthChange?.(nextSize);
    },
    [maxWidth, minWidth, onWidthChange, width]
  );

  const contextMenuSession =
    contextMenu?.type === 'thread' ? sessions.find((s) => s.id === contextMenu.targetId) : null;
  const contextMenuProject =
    contextMenu?.type === 'project'
      ? projects.find((project) => project.id === contextMenu.targetId)
      : null;
  const _contextMenuAutomation =
    contextMenuSession &&
    automations?.find((automation) => automation.threadId === contextMenuSession.id);
  // 已安排 dot = boolean unread signal (contract §5: Codex `hasUnreadActivity
  // = unreadRunCounts.total>0`, not a count). Widget-layer AutomationItem
  // status union is running|paused|error, and the Oria Core cron sidebar
  // projector emits only running|error — attention == error (contract §2.2 R2
  // semantics; needs-review lives at the Oria Core model layer, not projected).
  const automationsUnreadActivity = useMemo(
    () => (automations ?? []).some((a) => a.status === 'error'),
    [automations]
  );

  return (
    <aside
      ref={panelRef}
      data-shell-sidebar
      className={`relative flex h-full shrink-0 flex-col surface-panel px-2 ${isResizing ? 'select-none' : ''}`}
      style={{
        width,
        minWidth: width,
        maxWidth: width,
        flex: `0 0 ${width}px`,
      }}
    >
      <div
        ref={resizeHandleRef}
        data-shell-sidebar-resize-handle
        role="separator"
        aria-label={t.resizePanel}
        aria-orientation="vertical"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        className="no-drag group absolute -right-2 top-0 z-resize-handle flex h-full w-4 touch-none cursor-col-resize items-center justify-center"
        title={t.resizePanel}
        onPointerDown={handleResizeStart}
        onDoubleClick={handleResizeReset}
        onKeyDown={handleResizeKeyDown}
      >
        <span
          className={`h-full w-[2px] rounded-full transition-colors ${
            isResizing
              ? 'bg-accent/45 opacity-100'
              : 'bg-transparent opacity-0 group-hover:bg-accent/35 group-hover:opacity-100'
          }`}
        />
      </div>
      {isResizing && (
        <div
          aria-hidden
          className="absolute inset-0 z-resize-shield cursor-col-resize bg-transparent"
          data-shell-sidebar-resize-shield
        />
      )}
      {/* Escape the frame's 8px padding so shared topbar insets reach the outer edge. */}
      <div
        data-shell-sidebar-topbar
        className="shell-sidebar-topbar draggable -mx-2 shrink-0"
        style={{
          paddingLeft: floatingWindowHeader ? FLOATING_HEADER_LEFTPAD : 8,
        }}
      >
        <button
          type="button"
          data-sidebar-search-trigger
          aria-label={t.searchButton}
          aria-expanded={chatSearchOpen}
          aria-haspopup="dialog"
          title={`${t.searchButton} · ${isMac ? '⌘K' : 'Ctrl+K'}`}
          onClick={handleOpenChatSearch}
          className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(chatSearchOpen)}`}
        >
          <Search size={16} />
        </button>
        {onToggleSidebar ? (
          <button
            type="button"
            aria-label={t.hideSidebar}
            title={`${t.toggleSidebar} · ${isMac ? '⌘B' : 'Ctrl+B'}`}
            onClick={onToggleSidebar}
            data-shell-toggle-sidebar
            data-sidebar-toggle
            className={`no-drag flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(false)}`}
          >
            <PanelLeft size={16} />
          </button>
        ) : null}
      </div>
      {/* Interactive navigation rows opt out of the window drag region. */}
      <div data-shell-sidebar-header className="draggable shrink-0">
        <SidebarHeader
          settings={settings}
          automationsUnreadActivity={automationsUnreadActivity}
          onNew={onNew}
          onOpenAutomations={onOpenAutomations}
          onOpenPlugins={onOpenPlugins}
        />
      </div>
      <SidebarContent
        sessions={sessions}
        profileHandoffWorkflows={profileHandoffWorkflows}
        projects={projects}
        projectListState={projectListState}
        selectedProjectId={selectedProjectId}
        currentSessionId={currentSessionId}
        settings={settings}
        automations={automations}
        connectionGroups={connectionGroups}
        taskStatusBySessionId={taskStatusBySessionId}
        subagentSummaryBySessionId={subagentSummaryBySessionId}
        queuedTurnCountBySessionId={queuedTurnCountBySessionId}
        pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
        isUnreadBySessionId={isUnreadBySessionId}
        onSelect={handleSelect}
        onNew={onNew}
        onNewRecent={onNewRecent}
        onContextMenu={handleContextMenu}
        onProjectContextMenu={handleProjectContextMenu}
        onSelectProject={onSelectProject}
        onCreateProjectSession={onCreateProjectSession}
        onCreateProject={onCreateProject}
        onArchiveAllSessions={onArchiveAllSessions}
        onArchiveSessions={onArchiveSessions}
        onSelectAutomation={onSelectAutomation}
        onToggleAutomation={onToggleAutomation}
        onRenameProfileHandoffWorkflow={onRenameProfileHandoffWorkflow}
        onArchiveProfileHandoffWorkflow={onArchiveProfileHandoffWorkflow}
        canDragSession={canDragSession}
        canDropOnProject={canDropOnProject}
        draggedSessionId={draggedSessionId}
        sessionDropProjectId={sessionDropProjectId}
        isRecentDropTarget={isRecentDropTarget}
        onSessionDragStart={handleSessionDragStart}
        onSessionDragEnd={clearSessionDrag}
        onProjectDragOver={handleProjectDragOver}
        onProjectDragLeave={handleProjectDragLeave}
        onProjectDrop={handleProjectDrop}
        onRecentDragOver={handleRecentDragOver}
        onRecentDragLeave={handleRecentDragLeave}
        onRecentDrop={handleRecentDrop}
      />
      <SidebarFooter
        settings={settings}
        modeToggle={sidebarModeToggle}
        onOpenSettings={onOpenSettings}
        onOpenAppearanceSettings={onOpenAppearanceSettings}
        onOpenHelp={capabilities.help ? onOpenHelp : undefined}
        onOpenShortcuts={onOpenShortcuts}
        onOpenArchivedSessions={onOpenArchivedSessions}
      />

      {contextMenu?.type === 'thread' && contextMenuSession && (
        <ThreadContextMenu
          session={contextMenuSession}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          t={t}
          onClose={closeContextMenu}
          onPin={onPinSession}
          onRename={
            capabilities.sessionRename && onRenameSession
              ? (id, title) => onRenameSession(id, title)
              : undefined
          }
          onArchive={onArchive}
          onDelete={
            (capabilities.sessionDelete || Boolean(contextMenuSession.worktreeBindingId)) &&
            onDelete
              ? confirmDelete && !contextMenuSession.worktreeBindingId
                ? (id) => setPendingDeleteSessionId(id)
                : (id) => onDelete(id)
              : undefined
          }
          onMarkUnread={onMarkUnread}
          onShare={onShare}
          onCopyWorkingDirectory={onCopyWorkingDirectory}
          onCopyAsMarkdown={onCopyAsMarkdown}
          onCopyDeeplink={onCopyDeeplink}
          onOpenInNewWindow={onOpenInNewWindow}
          historyAction={
            onOpenThreadHistory
              ? {
                  label: tLang(settings.language, 'oriaCore.historyBrowser.title'),
                  onSelect: () => onOpenThreadHistory(contextMenuSession.id),
                }
              : undefined
          }
          moveProjects={
            canDragSession(contextMenuSession)
              ? projects.filter((project) => canAssignSessionToProject(contextMenuSession, project))
              : []
          }
          canMoveToRecent={
            canDragSession(contextMenuSession) && canAssignSessionToRecent(contextMenuSession)
          }
          reassigningWorkspace={movingSessionIds.has(contextMenuSession.id)}
          onReassignWorkspace={
            onReassignSessionWorkspace
              ? (sessionId, projectId) =>
                  void requestSessionWorkspaceReassignment(sessionId, projectId)
              : undefined
          }
          showOpenWith={Boolean(contextMenuSession.projectId)}
          onOpenInFinder={
            onOpenProjectFiles && contextMenuSession.projectId
              ? () => {
                  const project = resolveContextProject(projects, contextMenuSession.projectId);
                  if (project) onOpenProjectFiles(project);
                }
              : undefined
          }
          onOpenInTerminal={
            onOpenProjectTerminal && contextMenuSession.projectId
              ? () => {
                  const project = resolveContextProject(projects, contextMenuSession.projectId);
                  if (project) onOpenProjectTerminal(project);
                }
              : undefined
          }
        />
      )}
      {contextMenu?.type === 'project' && contextMenuProject && (
        <ProjectContextMenu
          project={contextMenuProject}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          t={t}
          onClose={closeContextMenu}
          onNewThread={onCreateProjectSession}
          onNewWorktreeTask={onCreateManagedWorktreeTask}
          isCreatingWorktree={isCreatingManagedWorktree?.(contextMenuProject.id) ?? false}
          onOpenFiles={onOpenProjectFiles}
          onOpenTerminal={onOpenProjectTerminal}
          onCopyPath={(project) => {
            void copyText(project.rootPath);
          }}
          onCopyName={(project) => {
            void copyText(project.name);
          }}
          onRename={
            onRenameProject
              ? (project) => {
                  setPendingRenameProject({
                    project,
                    position: { x: contextMenu.x, y: contextMenu.y },
                  });
                }
              : undefined
          }
          onRemove={
            capabilities.projectDelete && onDeleteProject
              ? (project) => {
                  closeContextMenu();
                  setPendingRemoveProject(project);
                }
              : undefined
          }
        />
      )}
      {pendingRenameProject && onRenameProject && (
        <InlineEdit
          position={pendingRenameProject.position}
          initialValue={pendingRenameProject.project.name}
          placeholder={t.renameProject}
          onSubmit={(value) => {
            const project = pendingRenameProject.project;
            setPendingRenameProject(null);
            onRenameProject(project, value);
          }}
          onCancel={() => setPendingRenameProject(null)}
        />
      )}
      {confirmDelete && pendingDeleteSessionId && onDelete && (
        <ConfirmDialog
          message={t.confirmDeleteChat}
          confirmLabel={t.deleteChat}
          cancelLabel={t.cancelAction}
          onConfirm={() => {
            const sessionId = pendingDeleteSessionId;
            setPendingDeleteSessionId(null);
            onDelete(sessionId);
          }}
          onCancel={() => setPendingDeleteSessionId(null)}
        />
      )}
      {pendingRemoveProject && onDeleteProject && (
        <ConfirmDialog
          message={projectRemovalConfirmationCopy(settings.language === 'zh' ? 'zh' : 'en')}
          confirmLabel={t.removeProject}
          onConfirm={() => {
            const project = pendingRemoveProject;
            setPendingRemoveProject(null);
            onDeleteProject(project);
          }}
          onCancel={() => setPendingRemoveProject(null)}
        />
      )}
    </aside>
  );
}
