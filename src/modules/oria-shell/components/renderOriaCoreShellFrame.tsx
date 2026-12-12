import { CompanionPiPFrame, WorkbenchCompanionActivity } from '../../bot-shell';
import {
  lazy,
  Suspense,
  type ComponentProps,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { AnimatePresence } from 'motion/react';

import type { ChatSession, ProjectItem } from '../../../entities/session';
import type { AgentRunEvent } from '../../../entities/run';
import { tLang } from '../../../shared/i18n';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import Modal from '../../../shared/ui/Modal';
import Toast from '../../../shared/ui/Toast';
import { copyText } from '../../../shared/utils';
import { dispatchComposerDiagnostic } from '../../../shared/events/workbenchEvents';
import { botOwnedSessionIds } from '../../../shared/lib/sessionOwnership';
import { actionButtonClass, shellCopy } from '../../../widgets/codex-shell';
import {
  buildSettingsPaletteCommands,
  type SettingsSection,
} from '../../../widgets/settings-shell';
import { sideChatCloseConfirmT, writeSideChatCloseSkipConfirm } from '../../../widgets/side-chat';
import { WorkspaceTakeoverPiPSlot } from '../../../widgets/detail-panel';
import {
  ChatShellSidebarPane,
  MIN_SIDEBAR_WIDTH,
  RIGHT_PANEL_CLOSE_THRESHOLD,
  SHELL_SURFACE_EASING,
  SHELL_SURFACE_TRANSITION_MS,
  SIDEBAR_CLOSE_THRESHOLD,
  type useShellLayoutController,
  type useSideChat,
  type WorkspaceTarget,
} from '../../chat-shell';
import type { useOriaCoreChat } from '../hooks/useOriaCoreChat';
import type { useOriaCoreComposerSubmit } from '../hooks/useOriaCoreComposerSubmit';
import type { useOriaCoreDesktopSurface } from '../hooks/useOriaCoreDesktopSurface';
import type { useOriaCoreManagedWorktreeTasks } from '../hooks/useOriaCoreManagedWorktreeTasks';
import type { useOriaCoreNewConversationDraft } from '../hooks/useOriaCoreNewConversationDraft';
import type { useOriaCoreProfileHandoff } from '../hooks/useOriaCoreProfileHandoff';
import type {
  oriaCoreProjectTerminalWorkspace,
  useOriaCoreProjects,
} from '../hooks/useOriaCoreProjects';
import type { useOriaCoreThreadHeader } from '../hooks/useOriaCoreThreadHeader';
import type { useOriaCoreWorkspacePanel } from '../hooks/useOriaCoreWorkspacePanel';
import type { buildOriaCoreActivitySnapshot } from '../model/oriaCoreActivityAdapter';
import type { projectOriaCoreAgentWorkspace } from '../model/oriaCoreAgentWorkspace';
import type { OriaCoreLogicalProject } from '../model/oriaCoreLogicalProjects';
import type { OriaCoreModelIdentity } from '../model/oriaCoreModelCatalog';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../model/oriaCoreProductShellCapabilities';
import { ORIA_CORE_RIGHT_PANEL_MIN_WIDTH } from '../model/oria-core-workspace-topology';
import { selectOriaCoreProjectSession } from '../model/projectOriaCoreProductShell';
import { ThreadRenameDialog } from './ThreadRenameDialog';
import { SessionOverviewPopover } from './SessionOverviewPopover';
import { buildSessionOverviewArtifacts } from '../model/sessionOverviewArtifacts';

export const preloadDesktopWorkspace = () =>
  import('./OriaCoreDesktopWorkspace').then((m) => ({ default: m.OriaCoreDesktopWorkspace }));
const OriaCoreDesktopWorkspace = lazy(preloadDesktopWorkspace);
export const preloadProfileHandoffDialog = () =>
  import('./ProfileHandoffDialog').then((m) => ({ default: m.ProfileHandoffDialog }));
const ProfileHandoffDialog = lazy(preloadProfileHandoffDialog);
export const preloadForkDialog = () =>
  import('../../../shared/ui/ForkDialog').then((m) => ({ default: m.ForkDialog }));
const ForkDialog = lazy(preloadForkDialog);
export const preloadChatSearchPalette = () =>
  import('../../../widgets/codex-shell').then((m) => ({ default: m.ChatSearchPalette }));
const ChatSearchPalette = lazy(preloadChatSearchPalette);
export const preloadCodexRunLogModal = () =>
  import('../../../widgets/codex-shell').then((m) => ({ default: m.CodexRunLogModal }));
const CodexRunLogModal = lazy(preloadCodexRunLogModal);

type SidebarProps = ComponentProps<typeof ChatShellSidebarPane>;

interface RenameState {
  sessionId: string;
  currentTitle: string;
}

interface ForkToast {
  message: string;
  type: 'success' | 'error';
}

interface OriaCoreShellFrameOptions
  extends
    Pick<
      ReturnType<typeof useOriaCoreComposerSubmit>,
      | 'abandonNewConversationDraft'
      | 'startNewConversationDraft'
      | 'removedProjectNamesRef'
      | 'addProjectAndStartDraft'
      | 'handleChatSearchSelect'
      | 'handleChatSearchStopTask'
    >,
    Pick<
      ReturnType<typeof useOriaCoreThreadHeader>,
      | 'isMac'
      | 'handleReassignSessionWorkspace'
      | 'copyWorkingDirectory'
      | 'copySessionAsMarkdown'
      | 'openThreadHistory'
    >,
    Pick<
      ReturnType<typeof useOriaCoreWorkspacePanel>,
      | 'workspaceSessionId'
      | 'reportWorkspaceChangesCount'
      | 'terminalSessions'
      | 'desktopUpdateTabState'
      | 'workspaceTabs'
      | 'dirtyFileTabIds'
      | 'fileCloseConfirmation'
      | 'workspaceActiveTabId'
      | 'activateWorkspaceTab'
      | 'closeWorkspaceTab'
      | 'closeOtherWorkspaceTabs'
      | 'closeWorkspaceTabsToRight'
      | 'renameWorkspaceTab'
      | 'desktopCloseTab'
      | 'workspaceSessionArtifacts'
      | 'workspaceChangedFileCount'
      | 'summaryBrowserTabs'
      | 'summaryProcesses'
      | 'runningProcesses'
      | 'openWorkspaceProcess'
    > {
  layout: ReturnType<typeof useShellLayoutController>;
  projection: ReturnType<typeof useOriaCoreChat>['projection'];
  isSidebarExpandedForLayout: boolean;
  handleOpenHelp: () => void;
  agentWorkspace: ReturnType<typeof projectOriaCoreAgentWorkspace>;
  projectsController: ReturnType<typeof useOriaCoreProjects>;
  activeProject: OriaCoreLogicalProject | undefined;
  settings: SidebarProps['settings'];
  sidebarAutomations: SidebarProps['automations'];
  taskStatusBySessionId: SidebarProps['taskStatusBySessionId'];
  subagentSummaryBySessionId: SidebarProps['subagentSummaryBySessionId'];
  queuedTurnCountBySessionId: SidebarProps['queuedTurnCountBySessionId'];
  pausedTurnQueueBySessionId: SidebarProps['pausedTurnQueueBySessionId'];
  selectSidebarAutomation: (automationId: string) => void;
  toggleSidebarAutomation: (automationId: string) => void;
  newConversationDraftRef: RefObject<ReturnType<typeof useOriaCoreNewConversationDraft>>;
  markProfileHandoffSelectionIntent: (sessionId: string | null) => void;
  chat: ReturnType<typeof useOriaCoreChat>;
  sessions: ChatSession[];
  managedWorktrees: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
  toggleSessionUnread: (sessionId: string) => void;
  isUnreadBySessionId: SidebarProps['isUnreadBySessionId'];
  openSettings: (section?: SettingsSection) => void;
  openSettingsCapability: (page: 'discover' | 'skills' | 'mcp' | 'automations') => void;
  isOverviewDocked: boolean;
  onOverviewDockedChange: (docked: boolean) => void;
  desktop: ReturnType<typeof useOriaCoreDesktopSurface>;
  openProjectTerminal: (project: ProjectItem) => void;
  renderThreadHeader: (sessionOverview: ReactNode) => ReactNode;
  isRightPanelOpen: boolean;
  isRightSurfaceExpanded: boolean;
  isRightPanelFullWidth: boolean;
  oriaCoreRightWidth: number;
  oriaCoreRightMaxWidth: number;
  mainSurface: ReactNode;
  activeSession: ChatSession | undefined;
  projectTerminalWorkspace: ReturnType<typeof oriaCoreProjectTerminalWorkspace> | null;
  activity: ReturnType<typeof buildOriaCoreActivitySnapshot>;
  turnOutcomeIndex: ComponentProps<typeof OriaCoreDesktopWorkspace>['turnOutcomeIndex'];
  composerIdentity: OriaCoreModelIdentity | null;
  planSteps: ComponentProps<typeof OriaCoreDesktopWorkspace>['planSteps'];
  sideChat: ReturnType<typeof useSideChat>;
  addOriaCoreBrowserEvidence: (
    summary: string,
    attachmentPaths?: string[],
    thumbnailUrl?: string
  ) => void;
  updateOriaCoreRightWidth: (nextWidth: number) => void;
  resetOriaCoreRightWidth: () => void;
  closeRightPanel: () => void;
  openNewTab: NonNullable<ComponentProps<typeof OriaCoreDesktopWorkspace>['onOpenNewTab']>;
  sessionRadarEvents: AgentRunEvent[];
  isRunLogOpen: boolean;
  closeRunLog: () => void;
  openSubagentsPanel: (agentId: string) => void;
  continueSubagent?: (agentId: string) => void;
  openOriaCoreWorkspaceTarget: (target: WorkspaceTarget) => void;
  pendingMenuDeleteSessionId: string | null;
  setPendingMenuDeleteSessionId: Dispatch<SetStateAction<string | null>>;
  pendingSideChatCloseTabId: string | null;
  setPendingSideChatCloseTabId: Dispatch<SetStateAction<string | null>>;
  showForkDialog: boolean;
  setShowForkDialog: Dispatch<SetStateAction<boolean>>;
  setForkToast: Dispatch<SetStateAction<ForkToast | null>>;
  forkToast: ForkToast | null;
  sideChatCommandNotice: string | null;
  setSideChatCommandNotice: Dispatch<SetStateAction<string | null>>;
  renameState: RenameState | null;
  setRenameState: Dispatch<SetStateAction<RenameState | null>>;
  profileHandoff: ReturnType<typeof useOriaCoreProfileHandoff>;
  setDraft: Dispatch<SetStateAction<string>>;
  chatSearchOpen: boolean;
  setChatSearchOpen: (open: boolean) => void;
}

export function renderOriaCoreShellFrame({
  layout,
  projection,
  isSidebarExpandedForLayout,
  isMac,
  handleOpenHelp,
  agentWorkspace,
  projectsController,
  activeProject,
  settings,
  sidebarAutomations,
  taskStatusBySessionId,
  subagentSummaryBySessionId,
  queuedTurnCountBySessionId,
  pausedTurnQueueBySessionId,
  selectSidebarAutomation,
  toggleSidebarAutomation,
  newConversationDraftRef,
  abandonNewConversationDraft,
  markProfileHandoffSelectionIntent,
  chat,
  startNewConversationDraft,
  sessions,
  managedWorktrees,
  handleReassignSessionWorkspace,
  copyWorkingDirectory,
  copySessionAsMarkdown,
  openThreadHistory,
  toggleSessionUnread,
  isUnreadBySessionId,
  openSettings,
  openSettingsCapability,
  addProjectAndStartDraft,
  desktop,
  openProjectTerminal,
  removedProjectNamesRef,
  renderThreadHeader,
  workspaceSessionArtifacts,
  workspaceChangedFileCount,
  summaryBrowserTabs,
  summaryProcesses,
  openWorkspaceProcess,
  isOverviewDocked,
  onOverviewDockedChange,
  isRightPanelOpen,
  isRightSurfaceExpanded,
  isRightPanelFullWidth,
  oriaCoreRightWidth,
  oriaCoreRightMaxWidth,
  mainSurface,
  activeSession,
  projectTerminalWorkspace,
  workspaceSessionId,
  reportWorkspaceChangesCount,
  terminalSessions,
  activity,
  turnOutcomeIndex,
  composerIdentity,
  desktopUpdateTabState,
  planSteps,
  sideChat,
  addOriaCoreBrowserEvidence,
  updateOriaCoreRightWidth,
  resetOriaCoreRightWidth,
  closeRightPanel,
  workspaceTabs,
  dirtyFileTabIds,
  fileCloseConfirmation,
  workspaceActiveTabId,
  activateWorkspaceTab,
  closeWorkspaceTab,
  closeOtherWorkspaceTabs,
  closeWorkspaceTabsToRight,
  renameWorkspaceTab,
  openNewTab,
  sessionRadarEvents,
  isRunLogOpen,
  closeRunLog,
  openSubagentsPanel,
  continueSubagent,
  openOriaCoreWorkspaceTarget,
  pendingMenuDeleteSessionId,
  setPendingMenuDeleteSessionId,
  pendingSideChatCloseTabId,
  desktopCloseTab,
  setPendingSideChatCloseTabId,
  showForkDialog,
  setShowForkDialog,
  setForkToast,
  forkToast,
  sideChatCommandNotice,
  setSideChatCommandNotice,
  renameState,
  setRenameState,
  profileHandoff,
  setDraft,
  chatSearchOpen,
  setChatSearchOpen,
  handleChatSearchSelect,
  handleChatSearchStopTask,
}: OriaCoreShellFrameOptions) {
  const subagents = [
    ...new Map(
      [
        ...projection.subagentActivity.groups.flatMap((group) => group.items),
        ...projection.subagentActivity.open,
      ].map((agent) => [agent.id, agent])
    ).values(),
  ];
  const hasRightPanelTarget = Boolean(activeSession || projectsController.projectTerminalTarget);
  // Retain seen-artifact state through session switches and temporary empty drafts.
  const sessionOverviewNode = (
    <SessionOverviewPopover
      sessionId={activeSession?.id ?? ''}
      workspaceRoot={activeSession?.workspaceRoot ?? undefined}
      language={settings.language === 'zh' ? 'zh' : 'en'}
      subagents={subagents}
      processes={summaryProcesses}
      artifacts={buildSessionOverviewArtifacts(
        activeSession?.id ?? '',
        workspaceSessionArtifacts,
        turnOutcomeIndex
      )}
      changedFileCount={workspaceChangedFileCount}
      browserTabCount={summaryBrowserTabs.length}
      isRightPanelOpen={isRightSurfaceExpanded}
      onDockedChange={onOverviewDockedChange}
      onOpenTool={openNewTab}
      onOpenPlugins={() => openSettingsCapability('discover')}
      onOpenProcess={(processId) => {
        openOriaCoreWorkspaceTarget({ view: 'terminal' });
        openWorkspaceProcess(processId);
      }}
      onOpenSubagent={openSubagentsPanel}
      onContinueSubagent={continueSubagent}
      onOpenArtifact={(artifact) => openOriaCoreWorkspaceTarget(artifact.target)}
    />
  );

  const language = settings.language === 'zh' ? ('zh' as const) : ('en' as const);
  const pipProps = {
    language,
    desktopPreview: (endpointKey: string) => (
      <CompanionPiPFrame key={endpointKey} endpointKey={endpointKey} language={language} />
    ),
    isRightPanelExpanded: isRightSurfaceExpanded,
    onOpenBrowser: desktop.openActivityBrowser,
    onInterrupt: () => (projection.activeSessionId ? chat.interrupt() : Promise.resolve(false)),
    onClosePanel: closeRightPanel,
  };
  const threadHeaderContent = (
    <div className="flex items-center justify-between gap-4">
      {sessionOverviewNode}
      <WorkspaceTakeoverPiPSlot {...pipProps} statusPill />
    </div>
  );

  const threadHeaderLayer = renderThreadHeader(threadHeaderContent);
  // Ownership enrichment is local to discovery: Inspect keeps the full runtime
  // collection and the active Bot session remains directly renderable.
  const botSessionIds = botOwnedSessionIds(projection.sessions);
  const inspectedBot =
    activeSession &&
    botSessionIds.has(activeSession.id) &&
    projection.activeTurnStatus === 'running'
      ? projection.sessions.find((session) => session.sessionId === activeSession.id)
      : undefined;
  const discoverySessions = agentWorkspace.sessions.map((session) =>
    botSessionIds.has(session.id) ? { ...session, discoveryOwner: 'bot' as const } : session
  );
  const handleSelectProject = (project: ProjectItem) => {
    if (newConversationDraftRef.current.draft) abandonNewConversationDraft();
    projectsController.selectProject(project);
    const target = selectOriaCoreProjectSession(sessions, project);
    if (target) {
      markProfileHandoffSelectionIntent(target.id);
      void chat.activateSession(target.id);
    }
  };

  return (
    <div
      ref={layout.shellRef}
      data-oria-core-chat-shell
      data-oria-core-active-session-id={projection.activeSessionId ?? ''}
      data-chat-shell-root
      className="h-screen overflow-hidden bg-app text-text-100"
    >
      {inspectedBot && (
        <WorkbenchCompanionActivity
          key={inspectedBot.sessionId}
          profile={inspectedBot.profile}
          name={inspectedBot.profile ?? 'Oria'}
          language={language}
        />
      )}
      <div
        data-shell-sidebar-row
        data-shell-sidebar-open={isSidebarExpandedForLayout ? 'true' : 'false'}
        className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)] transition-[grid-template-columns]"
        style={{
          gridTemplateColumns: isSidebarExpandedForLayout
            ? `${layout.sidebarWidth}px minmax(0, 1fr)`
            : '0px minmax(0, 1fr)',
          /* 勘误 2026-08-24 §3：行 paddingTop 46 移除 —— 侧栏/主列均从 y=0 开始
             （Codex s5a aside top-0 / a7a 详情头 in-flow；原 B8 批2 裁定 A 作废） */
          transitionDuration: `${SHELL_SURFACE_TRANSITION_MS}ms`,
          transitionTimingFunction: SHELL_SURFACE_EASING,
        }}
      >
        <ChatShellSidebarPane
          isMounted={layout.sidebarSurface.isMounted}
          isExpanded={isSidebarExpandedForLayout}
          isAnimating={layout.sidebarSurface.isAnimating}
          floatingWindowHeader={isMac}
          onToggleSidebar={layout.handleToggleSidebar}
          capabilities={ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.sidebar}
          onOpenHelp={handleOpenHelp}
          confirmDelete
          width={layout.sidebarWidth}
          minWidth={MIN_SIDEBAR_WIDTH}
          maxWidth={layout.sidebarResizeMaxWidth}
          closeThreshold={SIDEBAR_CLOSE_THRESHOLD}
          onWidthChange={layout.updateSidebarWidth}
          onRequestClose={() => layout.setIsSidebarOpen(false)}
          sessions={discoverySessions}
          profileHandoffWorkflows={agentWorkspace.workflows}
          projects={agentWorkspace.projects}
          projectListState={{
            loadState: projectsController.loadState,
            error: projectsController.error,
            onRetry: () => void projectsController.refresh(),
          }}
          selectedProjectId={projectsController.selectedProjectId ?? activeProject?.id}
          currentSessionId={projection.activeSessionId ?? ''}
          settings={settings}
          automations={sidebarAutomations}
          taskStatusBySessionId={taskStatusBySessionId}
          subagentSummaryBySessionId={subagentSummaryBySessionId}
          queuedTurnCountBySessionId={queuedTurnCountBySessionId}
          pausedTurnQueueBySessionId={pausedTurnQueueBySessionId}
          onSelectAutomation={selectSidebarAutomation}
          onToggleAutomation={toggleSidebarAutomation}
          onSelect={(sessionId) => handleChatSearchSelect(sessionId)}
          onNew={() => {
            startNewConversationDraft({ origin: 'global' });
          }}
          onNewRecent={() => {
            startNewConversationDraft({ origin: 'recent' });
          }}
          onDuplicateThread={(sessionId) => void chat.branchSession(sessionId)}
          onArchive={(sessionId) => void chat.archiveSession(sessionId)}
          onDelete={(sessionId) => {
            const session = sessions.find((candidate) => candidate.id === sessionId);
            if (session?.worktreeBindingId) {
              managedWorktrees.requestDelete(sessionId, session.worktreeBindingId);
              return;
            }
            void chat.deleteSession(sessionId);
          }}
          onArchiveSessions={(sessionIds) => chat.archiveSessions(sessionIds)}
          onRenameProfileHandoffWorkflow={(workflowId, title) =>
            void chat.renameProfileHandoffWorkflow(workflowId, title)
          }
          onArchiveProfileHandoffWorkflow={(workflowId) =>
            void chat.archiveProfileHandoffWorkflow(workflowId)
          }
          onReassignSessionWorkspace={handleReassignSessionWorkspace}
          onRenameSession={(sessionId, title) => void chat.renameSession(sessionId, title)}
          onPinSession={(sessionId) => void chat.toggleSessionPinned(sessionId)}
          onCopyWorkingDirectory={copyWorkingDirectory}
          onCopyAsMarkdown={copySessionAsMarkdown}
          onOpenThreadHistory={openThreadHistory}
          onCopyDeeplink={(sessionId) =>
            void copyText(`oria://threads/${encodeURIComponent(sessionId)}`)
          }
          onMarkUnread={toggleSessionUnread}
          onShare={(sessionId) => void copyText(`oria://threads/${encodeURIComponent(sessionId)}`)}
          isUnreadBySessionId={isUnreadBySessionId}
          onOpenInNewWindow={(sessionId) => void window.electronAPI.openThreadWindow?.(sessionId)}
          onOpenSettings={() => openSettings()}
          onOpenAppearanceSettings={() => openSettings('appearance')}
          onOpenArchivedSessions={() => openSettings('archived-chats' as SettingsSection)}
          onOpenAutomations={() => openSettings('automations')}
          onOpenPlugins={() => openSettings('skills-plugins')}
          onCreateProject={(target) => void addProjectAndStartDraft(target)}
          onCreateProjectSession={(project) => {
            startNewConversationDraft({
              origin: 'project',
              project: project as OriaCoreLogicalProject,
            });
          }}
          onCreateManagedWorktreeTask={(project) => {
            markProfileHandoffSelectionIntent(null);
            void managedWorktrees.createTask(project);
          }}
          isCreatingManagedWorktree={managedWorktrees.isCreating}
          onSelectProject={handleSelectProject}
          onOpenProjectFiles={(project) => void projectsController.openFolder(project)}
          onOpenProjectTerminal={openProjectTerminal}
          onRenameProject={(project, name) => void projectsController.rename(project, name)}
          onDeleteProject={(project) => {
            removedProjectNamesRef.current.set(project.rootPath, project.name);
            void projectsController.remove(project);
          }}
        />

        <main
          data-shell-main-column
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <>
            {/* 非 mac：头行以 absolute 覆盖主列顶部（原行为）；mac 走 in-flow */}
            {!isMac ? threadHeaderLayer : null}
            {/* 勘误（用户 2026-08-25 裁示）：Codex 工具栏为全主列宽 —— 右栏浮于其下
              （top 58/bottom 12）。头行从 main-surface col-1 移出至栈首行（toolbar 全宽
              证据：app-initial @3184318 wJn 右栏开启只缩 main 内容宽度，toolbar 不减）。
              槽位分派（bundle A5a/T6a）：right 槽按钮（全宽/面板开关）恒贴窗口最右；
              中心段 end（摘要/环境信息钮）随右栏收展缩进 —— 右槽占位宽 = rightWorkspaceWidth。 */}
            <div
              ref={layout.workspaceStackRef}
              data-shell-stack
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              {isMac ? threadHeaderLayer : null}
              <div
                data-shell-right-surface-row
                data-session-switching={layout.isSessionSwitching}
                className="grid h-full min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden transition-[grid-template-columns]"
                style={{
                  gridTemplateColumns: isRightSurfaceExpanded
                    ? isRightPanelFullWidth
                      ? '0px 100%' // 全宽（$6a widthMode='full'）：右栏占满，main 收为 0
                      : `calc(100% - ${oriaCoreRightWidth}px) ${oriaCoreRightWidth}px`
                    : '100% 0px',
                  transitionDuration: layout.isSessionSwitching ? '0ms' : '180ms',
                  transitionTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)',
                }}
              >
                <div
                  inert={isRightPanelFullWidth}
                  className="flex h-full min-h-0 min-w-0 overflow-hidden"
                >
                  <div
                    data-shell-main-surface
                    data-overview-docked={
                      isOverviewDocked && !isRightSurfaceExpanded ? 'true' : undefined
                    }
                    className="relative isolate bg-[var(--oria-surface-canvas)] flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-tl-[12px] rounded-tr-[12px] border-t border-l border-r border-[var(--oria-border-hairline)]"
                    style={
                      {
                        contain: 'paint',
                        marginTop: isMac ? undefined : 'var(--height-toolbar)',
                      } as CSSProperties
                    }
                  >
                    {mainSurface}
                    <WorkspaceTakeoverPiPSlot {...pipProps} />
                  </div>
                </div>
                <div
                  inert={!isRightSurfaceExpanded}
                  data-shell-right-surface-slot
                  className={`h-full min-h-0 min-w-0 ${
                    isRightSurfaceExpanded
                      ? 'overflow-hidden rounded-tl-[12px] rounded-tr-[12px] border-t border-l border-r border-[var(--oria-border-hairline)] bg-[var(--oria-surface-canvas)]'
                      : 'overflow-hidden'
                  }`}
                  style={
                    isRightSurfaceExpanded && !isRightPanelFullWidth
                      ? { marginLeft: 6, marginRight: 6 }
                      : undefined
                  }
                >
                  <Suspense fallback={null}>
                    {(isRightPanelOpen || layout.rightSurface.isMounted) && hasRightPanelTarget ? (
                      <OriaCoreDesktopWorkspace
                        key={projectTerminalWorkspace?.key ?? activeSession!.id}
                        sessionId={workspaceSessionId}
                        sessionOwnershipPending={Boolean(
                          activeSession && chat.ownedSessionId !== activeSession.id
                        )}
                        sessionTitle={activeSession?.title}
                        stripPlacement={isMac ? 'header' : 'panel'}
                        cwd={projectTerminalWorkspace?.cwd ?? activeSession?.workspaceRoot ?? null}
                        terminalScope={
                          projectTerminalWorkspace?.terminalScope ?? {
                            kind: 'session',
                            sessionId: activeSession!.id,
                          }
                        }
                        terminalSessions={terminalSessions}
                        language={settings.language === 'zh' ? 'zh' : 'en'}
                        runEvents={sessionRadarEvents}
                        turnOutcomeIndex={turnOutcomeIndex}
                        modelProvider={composerIdentity?.provider ?? ''}
                        modelName={composerIdentity?.model ?? ''}
                        onUpdateTabState={desktopUpdateTabState}
                        planSteps={planSteps}
                        onSubmitPlanPrompt={
                          activeSession
                            ? async (prompt) => {
                                if (!(await chat.submitPrompt(prompt, [], workspaceSessionId))) {
                                  throw new Error('Could not submit the plan prompt.');
                                }
                              }
                            : undefined
                        }
                        sideChatState={sideChat}
                        onBrowserEvidence={addOriaCoreBrowserEvidence}
                        onSendToAI={(summary) => {
                          const sessionId = newConversationDraftRef.current.draft
                            ? 'oria-core-draft'
                            : (projection.activeSessionId ?? 'oria-core-draft');
                          dispatchComposerDiagnostic({ sessionId, summary });
                        }}
                        onChangesCountChange={(count) =>
                          reportWorkspaceChangesCount(workspaceSessionId, count)
                        }
                        state={
                          projectsController.projectTerminalTarget
                            ? { ...desktop.state, activeView: 'terminal' }
                            : desktop.state
                        }
                        bindingError={desktop.bindingError}
                        surfaceError={desktop.surfaceError}
                        projectAvailable={
                          projectsController.projectTerminalTarget ? true : desktop.projectAvailable
                        }
                        workspaceAvailable={
                          projectsController.projectTerminalTarget
                            ? true
                            : desktop.workspaceAvailable
                        }
                        workspaceReady={
                          projectsController.projectTerminalTarget ? true : desktop.workspaceReady
                        }
                        workspaceVisible={isRightSurfaceExpanded}
                        width={oriaCoreRightWidth}
                        minWidth={ORIA_CORE_RIGHT_PANEL_MIN_WIDTH}
                        maxWidth={oriaCoreRightMaxWidth}
                        closeThreshold={RIGHT_PANEL_CLOSE_THRESHOLD}
                        onWidthChange={updateOriaCoreRightWidth}
                        onWidthReset={resetOriaCoreRightWidth}
                        onRequestClose={() => closeRightPanel()}
                        isFullWidth={isRightPanelFullWidth}
                        tabs={workspaceTabs}
                        dirtyFileTabIds={dirtyFileTabIds}
                        activeTabId={workspaceActiveTabId}
                        onActivateTab={activateWorkspaceTab}
                        onCloseTab={closeWorkspaceTab}
                        onCloseOtherTabs={closeOtherWorkspaceTabs}
                        onCloseTabsToRight={closeWorkspaceTabsToRight}
                        onRenameTab={renameWorkspaceTab}
                        onSelectTerminal={desktop.selectTerminal}
                        onCloseTerminal={desktop.closeTerminal}
                        onOpenPreview={desktop.openPreview}
                        onReloadPreview={desktop.reloadPreview}
                        onOpenNewTab={openNewTab}
                        onOpenArtifact={(artifactId) => desktop.openArtifactPreview(artifactId)}
                        onPanelError={(error) => chat.reportError(error.message)}
                      />
                    ) : null}
                  </Suspense>
                </div>
              </div>
            </div>
          </>
        </main>
      </div>

      {isRunLogOpen ? (
        <Suspense fallback={null}>
          <CodexRunLogModal
            isOpen={isRunLogOpen}
            onClose={closeRunLog}
            language={settings.language}
            statusDigest={activity.statusDigest}
            runEvents={sessionRadarEvents}
            activeEventId={activity.latestEvent?.id}
            sessionId={projection.activeSessionId ?? undefined}
            onOpenContextItem={(item) =>
              openOriaCoreWorkspaceTarget({
                view: 'context',
                source: 'task-outcome',
                eventId: item.id,
              })
            }
          />
        </Suspense>
      ) : null}

      <Modal
        isOpen={chat.deletionError !== null}
        onClose={chat.dismissDeletionError}
        title="删除对话失败"
        size="md"
      >
        <div className="px-6 pb-6">
          <p role="alert" className="text-sm text-text-200">
            {chat.deletionError}
          </p>
          <div className="mt-5 flex justify-end">
            <button
              className={`rounded-md px-4 py-2 text-sm ${actionButtonClass(false)}`}
              onClick={chat.dismissDeletionError}
            >
              知道了
            </button>
          </div>
        </div>
      </Modal>

      {managedWorktrees.pendingDelete ? (
        <ConfirmDialog
          message={
            settings.language === 'zh'
              ? '删除此受管 Worktree 任务？工作树目录和任务将被删除，Git 分支会保留。'
              : 'Delete this managed worktree task? The worktree directory and task will be removed; the Git branch will be retained.'
          }
          confirmLabel={tLang(settings.language, 'oriaCore.deleteTask')}
          onConfirm={managedWorktrees.confirmDelete}
          onCancel={managedWorktrees.cancelDelete}
        />
      ) : null}

      {/* ⋯ 菜单删除对话：与侧栏删除路径同源确认（用户决策 2026-08-24：保留菜单项 + 补齐确认） */}
      {pendingMenuDeleteSessionId ? (
        <ConfirmDialog
          message={shellCopy[settings.language === 'zh' ? 'zh' : 'en'].confirmDeleteChat}
          confirmLabel={shellCopy[settings.language === 'zh' ? 'zh' : 'en'].deleteChat}
          cancelLabel={shellCopy[settings.language === 'zh' ? 'zh' : 'en'].cancelAction}
          onConfirm={() => {
            void chat.deleteSession(pendingMenuDeleteSessionId);
            setPendingMenuDeleteSessionId(null);
          }}
          onCancel={() => setPendingMenuDeleteSessionId(null)}
        />
      ) : null}

      {fileCloseConfirmation}

      {/* 侧边聊天关闭确认（openSideChat 契约 §1.1 / §2.3，R1 五键） */}
      {pendingSideChatCloseTabId ? (
        <ConfirmDialog
          title={sideChatCloseConfirmT(settings.language).title}
          message={sideChatCloseConfirmT(settings.language).description}
          confirmLabel={sideChatCloseConfirmT(settings.language).confirm}
          cancelLabel={sideChatCloseConfirmT(settings.language).cancel}
          dontAskAgainLabel={sideChatCloseConfirmT(settings.language).dontAskAgain}
          onConfirm={(dontAskAgain) => {
            if (dontAskAgain) writeSideChatCloseSkipConfirm(true);
            desktopCloseTab(pendingSideChatCloseTabId);
            setPendingSideChatCloseTabId(null);
          }}
          onCancel={() => setPendingSideChatCloseTabId(null)}
        />
      ) : null}

      {/* T-7 fork 对话框 */}
      {showForkDialog && activeSession ? (
        <Suspense fallback={null}>
          <ForkDialog
            open={showForkDialog}
            sessionTitle={activeSession.title}
            onClose={() => setShowForkDialog(false)}
            onConfirm={async () => {
              const ok = await chat.branchSession(activeSession.id);
              setForkToast(
                ok
                  ? { message: '已创建会话分支', type: 'success' }
                  : { message: '创建会话分支失败', type: 'error' }
              );
            }}
          />
        </Suspense>
      ) : null}

      {/* T-7 fork 成功/失败提示 */}
      {forkToast ? (
        <Toast
          message={forkToast.message}
          type={forkToast.type}
          onClose={() => setForkToast(null)}
        />
      ) : null}

      {/* /side 命令拦截提示（openSideChat 契约 §1.3；自动消失） */}
      {sideChatCommandNotice ? (
        <Toast
          message={sideChatCommandNotice}
          type="warning"
          onClose={() => setSideChatCommandNotice(null)}
        />
      ) : null}

      <AnimatePresence>
        {renameState ? (
          <ThreadRenameDialog
            key="thread-rename"
            initialValue={renameState.currentTitle}
            language={settings.language === 'zh' ? 'zh' : 'en'}
            onCancel={() => setRenameState(null)}
            onSave={(title) => {
              void chat.renameSession(renameState.sessionId, title);
              setRenameState(null);
            }}
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {profileHandoff.preview ? (
          <Suspense fallback={null}>
            <ProfileHandoffDialog
              key="profile-handoff"
              preview={profileHandoff.preview}
              phase={profileHandoff.phase}
              selectedAttachments={profileHandoff.approvedAttachments}
              onAttachmentsChange={async (attachments) => {
                return profileHandoff.reviseAttachments(attachments);
              }}
              onConfirm={async () => {
                const target = await profileHandoff.commit();
                if (target) {
                  setDraft('');
                }
                return target;
              }}
              onCancel={async () => {
                return profileHandoff.cancel();
              }}
              onOpenTarget={async () => {
                const opened = await profileHandoff.openRecoveryTarget();
                if (opened) {
                  setDraft('');
                }
                return opened;
              }}
              language={settings.language}
            />
          </Suspense>
        ) : null}
      </AnimatePresence>

      {/* 契约 §1.3-5：GAP-03 生产路径命令面板挂载（壳层 overlay 区，与 LegacyChatShell
        同布局语义）—— store 态 + settingsCommands 直跳通道 + select/stop 处理器。
        sessions/projects 与侧栏同视图（agent 作用域过滤后的 agentWorkspace）。 */}
      {chatSearchOpen ? (
        <Suspense fallback={null}>
          <ChatSearchPalette
            isOpen={chatSearchOpen}
            onClose={() => setChatSearchOpen(false)}
            sessions={discoverySessions}
            projects={agentWorkspace.projects}
            language={settings.language}
            taskStatusBySessionId={taskStatusBySessionId}
            queuedTurnCountBySessionId={queuedTurnCountBySessionId}
            isResponding={projection.activeTurnStatus === 'running'}
            currentSessionId={projection.activeSessionId ?? ''}
            settingsCommands={buildSettingsPaletteCommands(
              settings.language === 'zh' ? 'zh' : 'en',
              (view) => openSettings(view as SettingsSection)
            )}
            onSelectProject={handleSelectProject}
            onSelectSession={(sessionId) =>
              handleChatSearchSelect(sessionId, { focusComposer: true })
            }
            onCreateChat={() => startNewConversationDraft({ origin: 'global' })}
            onStopCurrentTask={handleChatSearchStopTask}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
