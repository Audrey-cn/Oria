import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  FolderOpen,
  MoreHorizontal,
  Pin,
  Plus,
} from 'lucide-react';
import { useSidebarStore } from '../model/useSidebarStore';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { ProjectGroup } from './ProjectGroup';
import { ChatsSection } from './ChatsSection';
import { ThreadRow } from './ThreadRow';
import { ProfileHandoffWorkflowGroup } from './ProfileHandoffWorkflowGroup';
import { ConnectionGroup } from './ConnectionGroup';
import { SidebarActivityResults } from './SidebarActivityResults';
import { buildSidebarProjection } from '../model/sidebar-projection';
import type { SidebarConnectionGroup } from '../model/sidebar-projection';
import {
  retainConversationSelection,
  selectVisibleConversations,
  toggleConversationSelection,
} from '../model/conversation-management';
import { shellCopy } from './shell.utils';
import { sidebarRail } from './sidebarRail';
import type { AppSettings } from '../../../types';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
  SidebarProjectRestoreTarget,
} from '../../../entities/session';
import type {
  AutomationItem,
  SidebarActivityFilter,
  SidebarSubagentSummary,
  TaskStatus,
} from '../model/sidebar-types';

type ProjectMenuKind = 'create' | 'actions';

export const PROJECT_GROUP_PAGE_SIZE = 5;

export interface SidebarProjectListState {
  loadState: 'loading' | 'ready' | 'error';
  error: string | null;
  onRetry?: () => void;
}

const DEFAULT_PROJECT_LIST_STATE: SidebarProjectListState = {
  loadState: 'ready',
  error: null,
};

export interface SidebarSessionSelectionOptions {
  messageId?: string;
  inspectAttention?: boolean;
}

export function buildSidebarSessionSelectionOptions(
  activityFilter: SidebarActivityFilter,
  options?: SidebarSessionSelectionOptions
): SidebarSessionSelectionOptions | undefined {
  if (activityFilter !== 'needs-attention') return options;
  return { ...options, inspectAttention: true };
}

interface SidebarContentProps {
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
  onSelect: (id: string, options?: SidebarSessionSelectionOptions) => void;
  onNew: () => void;
  onNewRecent?: () => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
  onProjectContextMenu: (event: React.MouseEvent, projectId: string) => void;
  onSelectProject: (project: ProjectItem) => void;
  onCreateProjectSession?: (project: ProjectItem) => void;
  onCreateProject: (target?: SidebarProjectRestoreTarget) => void;
  onArchiveAllSessions?: () => void;
  onArchiveSessions?: (
    sessionIds: string[]
  ) => Promise<{ failedIds: string[] } | void> | { failedIds: string[] } | void;
  onSelectAutomation?: (automationId: string) => void;
  onToggleAutomation?: (automationId: string) => void;
  onRenameProfileHandoffWorkflow?: (workflowId: string, title: string) => void;
  onArchiveProfileHandoffWorkflow?: (workflowId: string) => void;
  canDragSession?: (session: ChatSession) => boolean;
  canDropOnProject?: (project: ProjectItem) => boolean;
  draggedSessionId?: string | null;
  sessionDropProjectId?: string | null;
  isRecentDropTarget?: boolean;
  onSessionDragStart?: (event: React.DragEvent<HTMLDivElement>, session: ChatSession) => void;
  onSessionDragEnd?: () => void;
  onProjectDragOver?: (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => void;
  onProjectDragLeave?: (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => void;
  onProjectDrop?: (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => void;
  onRecentDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
  onRecentDragLeave?: (event: React.DragEvent<HTMLDivElement>) => void;
  onRecentDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
}

export function SidebarContent({
  sessions,
  profileHandoffWorkflows = [],
  projects,
  projectListState = DEFAULT_PROJECT_LIST_STATE,
  selectedProjectId,
  currentSessionId,
  settings,
  automations,
  connectionGroups,
  taskStatusBySessionId = {},
  subagentSummaryBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  isUnreadBySessionId = {},
  onSelect,
  onNew,
  onNewRecent,
  onContextMenu,
  onProjectContextMenu,
  onSelectProject,
  onCreateProjectSession,
  onCreateProject,
  onArchiveAllSessions,
  onArchiveSessions,
  onSelectAutomation,
  onToggleAutomation,
  onRenameProfileHandoffWorkflow,
  onArchiveProfileHandoffWorkflow,
  canDragSession,
  canDropOnProject,
  draggedSessionId,
  sessionDropProjectId,
  isRecentDropTarget,
  onSessionDragStart,
  onSessionDragEnd,
  onProjectDragOver,
  onProjectDragLeave,
  onProjectDrop,
  onRecentDragOver,
  onRecentDragLeave,
  onRecentDrop,
}: SidebarContentProps) {
  const organizeMode = useSidebarStore((s) => s.organizeMode);
  const setOrganizeMode = useSidebarStore((s) => s.setOrganizeMode);
  const activityFilter = useSidebarStore((s) => s.activityFilter);
  const isActivityMode = useSidebarStore((s) => s.isActivityMode);
  const closeActivity = useSidebarStore((s) => s.closeActivity);
  const collapsedSections = useSidebarStore((s) => s.collapsedSections);
  const toggleSectionCollapsed = useSidebarStore((s) => s.toggleSectionCollapsed);
  const threadSortKey = useSidebarStore((s) => s.threadSortKey);
  const setThreadSortKey = useSidebarStore((s) => s.setThreadSortKey);
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];
  const [projectMenuKind, setProjectMenuKind] = useState<ProjectMenuKind | null>(null);
  const [isManagingConversations, setIsManagingConversations] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(() => new Set());
  const [isArchivingSelected, setIsArchivingSelected] = useState(false);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const projectCreateButtonRef = useRef<HTMLButtonElement>(null);
  const projectActionsButtonRef = useRef<HTMLButtonElement>(null);
  const isProjectMenuOpen = projectMenuKind !== null;
  const isProjectCreateMenuOpen = projectMenuKind === 'create';
  const isProjectActionsMenuOpen = projectMenuKind === 'actions';

  const finishManagingConversations = useCallback(() => {
    setSelectedSessionIds(new Set());
    setIsManagingConversations(false);
  }, []);

  useEscapeDismissLayer({
    enabled: isProjectMenuOpen,
    onDismiss: () => setProjectMenuKind(null),
    priority: 100,
  });

  useEscapeDismissLayer({
    enabled: isManagingConversations,
    onDismiss: finishManagingConversations,
    priority: 50,
  });

  const projection = useMemo(
    () =>
      buildSidebarProjection({
        sessions,
        projects,
        automations,
        organizeMode,
        sortKey: threadSortKey,
        activityFilter,
        taskStatusBySessionId,
        queuedTurnCountBySessionId,
        pausedTurnQueueBySessionId,
        connectionGroups,
        profileHandoffWorkflows,
      }),
    [
      automations,
      connectionGroups,
      organizeMode,
      projects,
      profileHandoffWorkflows,
      pausedTurnQueueBySessionId,
      queuedTurnCountBySessionId,
      sessions,
      activityFilter,
      taskStatusBySessionId,
      threadSortKey,
    ]
  );

  const projectGroupKeySet = useMemo(
    () => JSON.stringify(projection.projectGroups.map((group) => group.key).sort()),
    [projection.projectGroups]
  );
  const [projectPageState, setProjectPageState] = useState(() => ({
    keySet: projectGroupKeySet,
    visibleCount: PROJECT_GROUP_PAGE_SIZE,
  }));
  const visibleProjectCount =
    projectPageState.keySet === projectGroupKeySet
      ? projectPageState.visibleCount
      : PROJECT_GROUP_PAGE_SIZE;
  const visibleProjectGroups = projection.projectGroups.slice(0, visibleProjectCount);

  useEffect(() => {
    setProjectPageState((current) => {
      if (current.keySet !== projectGroupKeySet) {
        return { keySet: projectGroupKeySet, visibleCount: PROJECT_GROUP_PAGE_SIZE };
      }
      if (isActivityMode && current.visibleCount !== PROJECT_GROUP_PAGE_SIZE) {
        return { ...current, visibleCount: PROJECT_GROUP_PAGE_SIZE };
      }
      return current;
    });
  }, [isActivityMode, projectGroupKeySet]);

  const showMoreProjects = useCallback(() => {
    setProjectPageState({
      keySet: projectGroupKeySet,
      visibleCount: projection.projectGroups.length,
    });
  }, [projectGroupKeySet, projection.projectGroups.length]);

  const visibleSessionIds = useMemo(
    () => [
      ...projection.ungroupedSessions.map((session) => session.id),
      ...projection.workflowGroups.flatMap((group) =>
        group.segments.flatMap(({ session }) => (session ? [session.id] : []))
      ),
    ],
    [projection.ungroupedSessions, projection.workflowGroups]
  );
  const availableSessionIds = useMemo(
    () => projection.taskSwitcherSessions.map((session) => session.id),
    [projection.taskSwitcherSessions]
  );
  const allVisibleSelected =
    visibleSessionIds.length > 0 &&
    visibleSessionIds.every((sessionId) => selectedSessionIds.has(sessionId));

  useEffect(() => {
    setSelectedSessionIds((current) => retainConversationSelection(current, availableSessionIds));
  }, [availableSessionIds]);

  const startManagingConversations = useCallback(() => {
    setSelectedSessionIds(new Set());
    setIsManagingConversations(true);
  }, []);

  const toggleSelectedConversation = useCallback((sessionId: string) => {
    setSelectedSessionIds((current) => toggleConversationSelection(current, sessionId));
  }, []);

  const archiveSelectedConversations = useCallback(async () => {
    if (!onArchiveSessions || selectedSessionIds.size === 0 || isArchivingSelected) return;
    const requestedIds = [...selectedSessionIds];
    setIsArchivingSelected(true);
    try {
      const result = await onArchiveSessions(requestedIds);
      const failedIds = result?.failedIds ?? [];
      if (failedIds.length > 0) {
        setSelectedSessionIds(selectVisibleConversations(failedIds));
      } else {
        finishManagingConversations();
      }
    } catch {
      setSelectedSessionIds(selectVisibleConversations(requestedIds));
    } finally {
      setIsArchivingSelected(false);
    }
  }, [finishManagingConversations, isArchivingSelected, onArchiveSessions, selectedSessionIds]);

  const handleSelect = useCallback(
    (id: string, options?: SidebarSessionSelectionOptions) =>
      onSelect(
        id,
        buildSidebarSessionSelectionOptions(isActivityMode ? activityFilter : 'all', options)
      ),
    [activityFilter, isActivityMode, onSelect]
  );

  useEffect(() => {
    if (!isProjectMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        projectCreateButtonRef.current?.contains(target) ||
        projectActionsButtonRef.current?.contains(target) ||
        projectMenuRef.current?.contains(target)
      )
        return;
      setProjectMenuKind(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isProjectMenuOpen]);

  const conversationManagementControls = isManagingConversations ? (
    <>
      <div
        data-conversation-management-toolbar
        className="sticky top-0 z-floating mb-2 flex items-center gap-1 rounded-lg border border-border-subtle bg-panel-elevated/95 p-1 shadow-control backdrop-blur"
      >
        <span className="min-w-0 flex-1 truncate px-1 text-[11px] text-text-400">
          {t.selectedConversations}{' '}
          <span data-conversation-management-selected-count className="font-medium text-text-100">
            {selectedSessionIds.size}
          </span>
        </span>
        <button
          type="button"
          disabled={visibleSessionIds.length === 0 || isArchivingSelected}
          onClick={() =>
            setSelectedSessionIds(
              allVisibleSelected ? new Set() : selectVisibleConversations(visibleSessionIds)
            )
          }
          className="h-7 rounded-md px-2 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {allVisibleSelected ? t.clearConversationSelection : t.selectAllConversations}
        </button>
        <button
          type="button"
          data-conversation-management-archive
          disabled={selectedSessionIds.size === 0 || isArchivingSelected}
          onClick={() => void archiveSelectedConversations()}
          className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Archive size={12} aria-hidden="true" />
          {t.archiveSelectedConversations}
        </button>
        <button
          type="button"
          disabled={isArchivingSelected}
          onClick={finishManagingConversations}
          className="h-7 rounded-md px-2 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {t.finishManagingConversations}
        </button>
      </div>
    </>
  ) : null;

  if (isActivityMode) {
    return (
      <SidebarActivityResults
        items={projection.activityItems}
        activeFilter={activityFilter}
        currentSessionId={currentSessionId}
        settings={settings}
        automationByThreadId={projection.automationByThreadId}
        subagentSummaryBySessionId={subagentSummaryBySessionId}
        queuedTurnCountBySessionId={queuedTurnCountBySessionId}
        pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
        onBack={closeActivity}
        onSelect={handleSelect}
        onContextMenu={onContextMenu}
        onSelectAutomation={onSelectAutomation}
        onToggleAutomation={onToggleAutomation}
      />
    );
  }

  const projectsCollapsed = collapsedSections.projects ?? false;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-1 scrollbar-hide">
      {conversationManagementControls}
      {projection.pinnedItems.length > 0 && (
        <section className="mb-1">
          <div
            data-sidebar-section-row
            data-sidebar-section="pinned"
            className={sidebarRail.sectionContainer}
          >
            <button
              type="button"
              onClick={() => toggleSectionCollapsed('pinned')}
              className={sidebarRail.sectionTrigger}
            >
              <ChevronRight
                size={12}
                className={`transition-transform ${collapsedSections.pinned ? '' : 'rotate-90'}`}
              />
              <Pin size={12} />
              <span className="truncate">{t.pin}</span>
            </button>
          </div>
          {!collapsedSections.pinned && (
            <div>
              {projection.pinnedItems.map((item) =>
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
                    onToggleConversationSelection={toggleSelectedConversation}
                    onSelect={handleSelect}
                    onContextMenu={onContextMenu}
                    onRenameWorkflow={onRenameProfileHandoffWorkflow}
                    onArchiveWorkflow={onArchiveProfileHandoffWorkflow}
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
                    automationName={projection.automationByThreadId[item.session.id]}
                    language={settings.language}
                    actionsLabel={t.threadActions}
                    selectionLabel={t.selectConversation}
                    isManaging={isManagingConversations}
                    isSelected={selectedSessionIds.has(item.session.id)}
                    onSelect={handleSelect}
                    onToggleSelection={toggleSelectedConversation}
                    onContextMenu={onContextMenu}
                  />
                )
              )}
            </div>
          )}
        </section>
      )}

      {organizeMode === 'connections' ? (
        <section data-sidebar-connections className="mb-1">
          {projection.connectionGroups.length === 0 ? (
            <div className="flex h-[34px] items-center rounded-[10px] px-2 text-sm text-text-400">
              {t.noConnections}
            </div>
          ) : (
            <div className="space-y-0.5">
              {projection.connectionGroups.map(({ connection, sessions: connectionSessions }) => (
                <ConnectionGroup
                  key={connection.id}
                  connection={connection}
                  sessions={[...connectionSessions]}
                  currentSessionId={currentSessionId}
                  settings={settings}
                  taskStatusBySessionId={taskStatusBySessionId}
                  subagentSummaryBySessionId={subagentSummaryBySessionId}
                  queuedTurnCountBySessionId={queuedTurnCountBySessionId}
                  pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
                  isManagingConversations={isManagingConversations}
                  selectedSessionIds={selectedSessionIds}
                  onToggleConversationSelection={toggleSelectedConversation}
                  onSelect={handleSelect}
                  onContextMenu={onContextMenu}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          {organizeMode === 'projects' && (
            <section className="mb-1">
              <div
                data-sidebar-section-row
                data-sidebar-section="projects"
                className={sidebarRail.sectionHeading}
              >
                <button
                  type="button"
                  onClick={() => toggleSectionCollapsed('projects')}
                  className="flex min-w-0 flex-1 items-center text-left transition-colors hover:text-text-200"
                >
                  <span className="truncate">{t.project}</span>
                </button>
                <div
                  className={`${sidebarRail.sectionActionGroup} transition-opacity duration-200 ease-out ${
                    isProjectMenuOpen
                      ? 'opacity-100'
                      : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
                  }`}
                >
                  <button
                    ref={projectCreateButtonRef}
                    type="button"
                    onClick={() =>
                      setProjectMenuKind((value) => (value === 'create' ? null : 'create'))
                    }
                    className={`${sidebarRail.sectionActionButton} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                      isProjectCreateMenuOpen
                        ? 'text-text-100'
                        : 'text-text-500 hover:text-text-100'
                    }`}
                    aria-label={t.addProject}
                    title={t.addProject}
                  >
                    <Plus size={14} />
                  </button>
                  <button
                    ref={projectActionsButtonRef}
                    type="button"
                    onClick={() =>
                      setProjectMenuKind((value) => (value === 'actions' ? null : 'actions'))
                    }
                    className={`${sidebarRail.sectionActionButton} focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                      isProjectActionsMenuOpen
                        ? 'text-text-100'
                        : 'text-text-500 hover:text-text-100'
                    }`}
                    aria-label={t.workspaceActions}
                    title={t.workspaceActions}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                </div>
                {isProjectMenuOpen && (
                  <div
                    ref={projectMenuRef}
                    className="absolute right-0 top-7 z-floating w-52 overflow-hidden rounded-[10px] border border-border-subtle surface-floating p-1 shadow-popover"
                  >
                    {isProjectCreateMenuOpen ? (
                      <button
                        type="button"
                        onClick={() => {
                          setProjectMenuKind(null);
                          onCreateProject();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
                      >
                        <FolderOpen size={15} />
                        <span className="min-w-0 flex-1">{t.useExistingFolder}</span>
                      </button>
                    ) : (
                      <>
                        <div className="px-2 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-text-500">
                          {t.organizeSidebar}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setProjectMenuKind(null);
                            setOrganizeMode('projects');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          {organizeMode === 'projects' ? (
                            <Check size={15} />
                          ) : (
                            <FolderOpen size={15} />
                          )}
                          <span className="min-w-0 flex-1">{t.byProject}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProjectMenuKind(null);
                            setOrganizeMode('all-chats');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          <Clock3 size={15} />
                          <span className="min-w-0 flex-1">{t.chronologicalList}</span>
                        </button>
                        <div className="mx-1 my-1 border-t border-border-subtle" />
                        <div className="px-2 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-text-500">
                          {t.sortBy}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setProjectMenuKind(null);
                            setThreadSortKey('updated_at');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          {threadSortKey === 'updated_at' ? (
                            <Check size={15} />
                          ) : (
                            <Clock3 size={15} />
                          )}
                          <span className="min-w-0 flex-1">{t.updated}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProjectMenuKind(null);
                            setThreadSortKey('created_at');
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          {threadSortKey === 'created_at' ? (
                            <Check size={15} />
                          ) : (
                            <CalendarDays size={15} />
                          )}
                          <span className="min-w-0 flex-1">{t.created}</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
              {!projectsCollapsed && (
                <div
                  className="space-y-0.5"
                  aria-busy={projectListState.loadState === 'loading'}
                  data-sidebar-project-list
                >
                  {projectListState.loadState === 'loading' &&
                  projection.projectGroups.length === 0 ? (
                    <div
                      data-sidebar-project-list-state="loading"
                      role="status"
                      aria-busy={true}
                      aria-live="polite"
                      className="space-y-0.5"
                    >
                      <span className="sr-only">{t.projectsLoading}</span>
                      {Array.from({ length: 3 }, (_, index) => (
                        <div
                          key={index}
                          data-sidebar-project-skeleton-row
                          aria-hidden="true"
                          className="flex h-[34px] items-center gap-2 rounded-[10px] px-1"
                        >
                          <span className="h-3.5 w-3.5 shrink-0 animate-pulse rounded bg-control-hover motion-reduce:animate-none" />
                          <span className="h-3 flex-1 animate-pulse rounded bg-control-hover motion-reduce:animate-none" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      {projectListState.loadState === 'error' && (
                        <div
                          data-sidebar-project-list-state="error"
                          role="alert"
                          className="mb-1 rounded-md border border-danger/25 bg-danger/5 px-2 py-2 text-xs text-text-400"
                        >
                          <div className="text-text-300">{t.projectsLoadError}</div>
                          {projectListState.error && (
                            <div className="mt-0.5 break-words text-[11px] text-text-500">
                              {/* Map at display time (R12-D03): raw Electron
                                  transport strings and internal channel names
                                  must never render here; the raw cause stays in
                                  the controller state for diagnostics. */}
                              {formatOriaCoreComposerError(
                                projectListState.error,
                                settings.language
                              )}
                            </div>
                          )}
                          {projectListState.onRetry && (
                            <button
                              type="button"
                              data-sidebar-project-retry
                              onClick={projectListState.onRetry}
                              className="mt-1 rounded px-1.5 py-1 text-xs font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                            >
                              {t.retry}
                            </button>
                          )}
                        </div>
                      )}
                      {projectListState.loadState === 'ready' &&
                        projection.projectGroups.length === 0 && (
                          <div
                            data-sidebar-project-list-state="empty"
                            className="rounded-md px-2 py-2 text-sm text-text-400"
                          >
                            <div className="flex h-6 items-center">{t.noProjects}</div>
                          </div>
                        )}
                      {visibleProjectGroups.map((group) => {
                        const project =
                          group.source === 'persisted'
                            ? projects.find((item) => item.id === group.projectId)
                            : undefined;
                        return (
                          <ProjectGroup
                            key={group.key}
                            group={group}
                            project={project}
                            automationByThreadId={projection.automationByThreadId}
                            selectedProjectId={selectedProjectId}
                            currentSessionId={currentSessionId}
                            settings={settings}
                            taskStatusBySessionId={taskStatusBySessionId}
                            subagentSummaryBySessionId={subagentSummaryBySessionId}
                            queuedTurnCountBySessionId={queuedTurnCountBySessionId}
                            pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
                            isUnreadBySessionId={isUnreadBySessionId}
                            isManagingConversations={isManagingConversations}
                            selectedSessionIds={selectedSessionIds}
                            onToggleConversationSelection={toggleSelectedConversation}
                            onSelectProject={onSelectProject}
                            onProjectContextMenu={onProjectContextMenu}
                            onCreateProjectSession={onCreateProjectSession}
                            onRestoreProject={onCreateProject}
                            onSelect={handleSelect}
                            onContextMenu={onContextMenu}
                            onRenameWorkflow={onRenameProfileHandoffWorkflow}
                            onArchiveWorkflow={onArchiveProfileHandoffWorkflow}
                            canDropSession={Boolean(project && canDropOnProject?.(project))}
                            isSessionDropTarget={sessionDropProjectId === project?.id}
                            onSessionDragOver={onProjectDragOver}
                            onSessionDragLeave={onProjectDragLeave}
                            onSessionDrop={onProjectDrop}
                            canDragSession={canDragSession}
                            onSessionDragStart={onSessionDragStart}
                            onSessionDragEnd={onSessionDragEnd}
                          />
                        );
                      })}
                      {visibleProjectGroups.length < projection.projectGroups.length && (
                        <button
                          type="button"
                          data-sidebar-project-show-more
                          onClick={showMoreProjects}
                          className="flex h-[30px] w-full items-center rounded-[10px] px-2 text-left text-xs font-medium text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          {t.showMore}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          )}

          <ChatsSection
            title={
              organizeMode === 'all-chats'
                ? settings.language === 'zh'
                  ? '全部对话'
                  : 'All chats'
                : undefined
            }
            onNewRecent={organizeMode === 'all-chats' ? undefined : (onNewRecent ?? onNew)}
            showWhenEmpty={organizeMode === 'all-chats' || Boolean(draggedSessionId)}
            sessions={
              organizeMode === 'all-chats'
                ? projection.chronologicalSessions
                : projection.recentSessions
            }
            items={
              organizeMode === 'all-chats' ? projection.chronologicalItems : projection.recentItems
            }
            currentSessionId={currentSessionId}
            settings={settings}
            automationByThreadId={projection.automationByThreadId}
            taskStatusBySessionId={taskStatusBySessionId}
            subagentSummaryBySessionId={subagentSummaryBySessionId}
            queuedTurnCountBySessionId={queuedTurnCountBySessionId}
            pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
            isUnreadBySessionId={isUnreadBySessionId}
            isManagingConversations={isManagingConversations}
            selectedSessionIds={selectedSessionIds}
            onToggleConversationSelection={toggleSelectedConversation}
            onSelect={handleSelect}
            onContextMenu={onContextMenu}
            canDragSession={canDragSession}
            onSessionDragStart={onSessionDragStart}
            onSessionDragEnd={onSessionDragEnd}
            canDropToRecent={Boolean(draggedSessionId)}
            isRecentDropTarget={isRecentDropTarget}
            onRecentDragOver={onRecentDragOver}
            onRecentDragLeave={onRecentDragLeave}
            onRecentDrop={onRecentDrop}
            onArchiveAllSessions={onArchiveAllSessions}
            onManageConversations={
              onArchiveSessions && projection.filteredSessions.length > 0
                ? startManagingConversations
                : undefined
            }
            onRenameWorkflow={onRenameProfileHandoffWorkflow}
            onArchiveWorkflow={onArchiveProfileHandoffWorkflow}
          />
        </>
      )}
    </div>
  );
}
