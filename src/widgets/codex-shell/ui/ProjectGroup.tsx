import { FilePenLine, FolderOpen, FolderPlus, MoreHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSidebarStore } from '../model/useSidebarStore';
import { PROJECT_THREAD_MAX_ITEMS, SHOW_MORE_INCREMENT } from '../model/sidebar-constants';
import { ThreadRow } from './ThreadRow';
import { shellCopy } from './shell.utils';
import { sidebarRail } from './sidebarRail';
import { InlineActions } from './InlineActions';
import type {
  ChatSession,
  ProjectItem,
  SidebarProjectRestoreTarget,
} from '../../../entities/session';
import type { AppSettings } from '../../../types';
import type { SidebarSubagentSummary, TaskStatus } from '../model/sidebar-types';
import type { ConversationSelectionProps } from '../model/conversation-management';
import type { SidebarConversationItem, SidebarProjectGroup } from '../model/sidebar-projection';
import { ProfileHandoffWorkflowGroup } from './ProfileHandoffWorkflowGroup';

interface ProjectGroupProps extends ConversationSelectionProps {
  group?: SidebarProjectGroup;
  project?: ProjectItem;
  sessions?: ChatSession[];
  items?: SidebarConversationItem[];
  selectedProjectId?: string;
  currentSessionId: string;
  settings: AppSettings;
  automationByThreadId?: Record<string, string>;
  taskStatusBySessionId?: Readonly<Record<string, TaskStatus>>;
  subagentSummaryBySessionId?: Readonly<Record<string, SidebarSubagentSummary>>;
  queuedTurnCountBySessionId?: Readonly<Record<string, number>>;
  pausedTurnQueueBySessionId?: Readonly<Record<string, boolean>>;
  isUnreadBySessionId?: Readonly<Record<string, boolean>>;
  onSelectProject: (project: ProjectItem) => void;
  onProjectContextMenu: (event: React.MouseEvent, projectId: string) => void;
  onCreateProjectSession?: (project: ProjectItem) => void;
  onRestoreProject?: (target: SidebarProjectRestoreTarget) => void;
  onSelect: (id: string) => void;
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void;
  onRenameWorkflow?: (workflowId: string, title: string) => void;
  onArchiveWorkflow?: (workflowId: string) => void;
  canDropSession?: boolean;
  isSessionDropTarget?: boolean;
  onSessionDragOver?: (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => void;
  onSessionDragLeave?: (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => void;
  onSessionDrop?: (event: React.DragEvent<HTMLDivElement>, project: ProjectItem) => void;
  canDragSession?: (session: ChatSession) => boolean;
  onSessionDragStart?: (event: React.DragEvent<HTMLDivElement>, session: ChatSession) => void;
  onSessionDragEnd?: () => void;
}

export function ProjectGroup({
  group,
  project,
  sessions = [],
  items,
  selectedProjectId,
  currentSessionId,
  settings,
  automationByThreadId,
  taskStatusBySessionId = {},
  subagentSummaryBySessionId = {},
  queuedTurnCountBySessionId = {},
  pausedTurnQueueBySessionId = {},
  isUnreadBySessionId = {},
  onProjectContextMenu,
  onCreateProjectSession,
  onRestoreProject,
  isManagingConversations = false,
  selectedSessionIds,
  onToggleConversationSelection,
  onSelect,
  onContextMenu,
  onRenameWorkflow,
  onArchiveWorkflow,
  canDropSession = false,
  isSessionDropTarget = false,
  onSessionDragOver,
  onSessionDragLeave,
  onSessionDrop,
  canDragSession,
  onSessionDragStart,
  onSessionDragEnd,
}: ProjectGroupProps) {
  const collapsedGroups = useSidebarStore((s) => s.collapsedGroups);
  const toggleGroupCollapsed = useSidebarStore((s) => s.toggleGroupCollapsed);
  const t = shellCopy[settings.language === 'zh' ? 'zh' : 'en'];
  // group 优先（SidebarContent 恒传）；project 兜底合成 persisted 投影。
  // 独立 useMemo 稳定引用，避免下方 conversationItems/visibleItems 每渲染重算。
  const projectionGroup: SidebarProjectGroup | null = useMemo(
    () =>
      group ??
      (project
        ? {
            key: project.id,
            projectId: project.id,
            name: project.name,
            rootPath: project.rootPath,
            profile: project.profile ?? null,
            source: 'persisted',
            canRestore: false,
            sessions,
            workflowGroups: [],
            items: items ?? sessions.map((session) => ({ kind: 'session' as const, session })),
          }
        : null),
    [group, project, sessions, items]
  );

  const [expandedCount, setExpandedCount] = useState(PROJECT_THREAD_MAX_ITEMS);
  const conversationItems: SidebarConversationItem[] = useMemo(
    () => items ?? projectionGroup?.items ?? [],
    [items, projectionGroup]
  );
  const hasMore = conversationItems.length > expandedCount;
  const visibleItems = useMemo(
    () => conversationItems.slice(0, expandedCount),
    [conversationItems, expandedCount]
  );

  if (!projectionGroup) return null;

  const persistedProject = projectionGroup.source === 'persisted' ? project : undefined;
  const isCollapsed = collapsedGroups[projectionGroup.key] ?? false;
  const active = Boolean(persistedProject && projectionGroup.projectId === selectedProjectId);
  const unavailableLabel = settings.language === 'zh' ? '未添加' : 'Not added';
  const restoreLabel = settings.language === 'zh' ? '重新添加项目' : 'Re-add project';

  return (
    <div
      data-sidebar-project-drop-target={isSessionDropTarget ? 'true' : 'false'}
      onContextMenu={
        persistedProject ? (event) => onProjectContextMenu(event, persistedProject.id) : undefined
      }
      onDragOver={
        persistedProject && canDropSession
          ? (event) => onSessionDragOver?.(event, persistedProject)
          : undefined
      }
      onDragLeave={
        persistedProject && canDropSession
          ? (event) => onSessionDragLeave?.(event, persistedProject)
          : undefined
      }
      onDrop={
        persistedProject && canDropSession
          ? (event) => onSessionDrop?.(event, persistedProject)
          : undefined
      }
      className={
        isSessionDropTarget ? 'rounded-md bg-accent/10 ring-1 ring-inset ring-accent/60' : undefined
      }
    >
      <div
        data-sidebar-project-row
        data-sidebar-project-active={active ? 'true' : 'false'}
        onClick={() => toggleGroupCollapsed(projectionGroup.key)}
        className={`${sidebarRail.row} cursor-pointer ${
          active
            ? sidebarRail.rowActive
            : 'text-text-400 hover:bg-control-hover hover:text-text-200'
        }`}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          aria-expanded={!isCollapsed}
        >
          <span
            className={`${sidebarRail.iconSlot} rounded-sm transition-colors hover:text-text-100`}
          >
            <FolderOpen size={14} />
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              data-sidebar-project-title
              className={`truncate font-medium text-text-200 ${sidebarRail.title}`}
            >
              {projectionGroup.name}
            </span>
            {projectionGroup.source === 'recovered' && (
              <span className="shrink-0 text-[10px] leading-4 text-text-500">
                {unavailableLabel}
              </span>
            )}
            {active && (
              <span className="shrink-0 rounded-full border border-border-subtle px-1 text-[9px] leading-4 text-text-500">
                {t.activeProject}
              </span>
            )}
          </div>
        </button>
        <div className={`${sidebarRail.trailing} w-[72px]`}>
          {persistedProject ? (
            <InlineActions
              absolutePositioned
              actions={[
                {
                  id: 'new-thread',
                  icon: FilePenLine,
                  label: t.newChatInWorkspace,
                  onClick: (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onCreateProjectSession?.(persistedProject);
                  },
                  visible: !!onCreateProjectSession,
                },
                {
                  id: 'menu',
                  icon: MoreHorizontal,
                  label: t.projectActions,
                  onClick: (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onProjectContextMenu(event, persistedProject.id);
                  },
                },
              ]}
            />
          ) : projectionGroup.canRestore && projectionGroup.rootPath ? (
            <InlineActions
              absolutePositioned
              actions={[
                {
                  id: 'restore-project',
                  icon: FolderPlus,
                  label: restoreLabel,
                  onClick: (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onRestoreProject?.({
                      rootPath: projectionGroup.rootPath!,
                      name: projectionGroup.name,
                      profile: projectionGroup.profile,
                    });
                  },
                  visible: !!onRestoreProject,
                },
              ]}
            />
          ) : null}
        </div>
      </div>
      {!isCollapsed && (
        <div data-sidebar-project-children className="mt-0.5 space-y-0.5">
          {conversationItems.length === 0 ? (
            <div className="flex h-[30px] items-center rounded-[10px] px-10 text-[13px] leading-5 text-text-500">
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
                    depth={1}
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
                  data-sidebar-project-thread-show-more
                  className="flex h-[30px] w-full items-center rounded-[10px] px-2 text-left text-xs font-medium text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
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
    </div>
  );
}
