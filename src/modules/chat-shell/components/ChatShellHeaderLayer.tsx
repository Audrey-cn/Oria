import { CodexHeader, type SummaryPanelDisplayMode } from '../../../widgets/codex-shell';
import type { AppSettings } from '../../../types';
import type { ChatMessage, ProjectItem } from '../../../entities/session';
import type { DetailPanelView } from '../../../entities/run';
import type { ProductShellCapabilities } from '../../../shared/types/product-shell-capabilities';
import type { ThreadHeaderActionDef, ThreadHeaderMenuGroupDef } from '../../../widgets/codex-shell';

type ActivityStatus = 'idle' | 'running' | 'waiting' | 'complete' | 'error';

interface ChatShellHeaderLayerProps {
  title: string;
  language: AppSettings['language'];
  selectedProject?: ProjectItem;
  activityCount: number;
  runningProcessCount?: number;
  onOpenRunningProcesses?: () => void;
  activityStatus: ActivityStatus;
  isWorkspaceOpen: boolean;
  isProgressOpen: boolean;
  summaryDisplayMode: SummaryPanelDisplayMode;
  activeView: DetailPanelView | null;
  runtimeBadge?: string;
  isSidebarOpen: boolean;
  isSidebarExpanded?: boolean;
  strictMode?: boolean;
  threadId: string;
  threadUpdatedAt?: Date;
  isPinned?: boolean;
  messages: ChatMessage[];
  capabilities?: ProductShellCapabilities['header'];
  rightSurfaceMounted: boolean;
  rightWorkspaceWidth: number;
  transitionMs: number;
  transitionEasing: string;
  progressButtonRef?: React.RefObject<HTMLButtonElement | null>;
  headerActions?: ThreadHeaderActionDef[];
  /** 头行右槽 tab 条（勘误 2026-08-25：mac 展开态 tab 行与 Top Bar 齐平）。
   *  仅 inFlow + floatingWindowHeader + 右栏挂载 + 展开时由 CodexHeader 渲染。 */
  rightSurfaceTabs?: React.ReactNode;
  sessionOverview?: React.ReactNode;
  onReturnToBot?: () => void;
  /** 全宽态头行左格 tab 条（Codex $6a widthMode='full'）；与右槽 tab 条互斥。 */
  leftSurfaceTabs?: React.ReactNode;
  /** 右侧面板全宽展开态（对角切换钮 pressed）。 */
  isRightPanelFullWidth?: boolean;
  titleMenuGroups?: ThreadHeaderMenuGroupDef[];
  /** mac 窗口行形态：header fixed 全宽（Codex p6a），见 CodexHeader.floatingWindowHeader。 */
  floatingWindowHeader?: boolean;
  /** 窗口行形态 + inFlow：主列顶部的 in-flow 头行（Codex a7a/Nal；勘误 2026-08-24 §3），
   *  不包 fixed/absolute 定位层——头行随主表面列（grid col 1）同步收展。 */
  inFlow?: boolean;
  /** 线程所属项目（≠ 侧栏选中项），供窗口行项目图标。 */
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
  onOpenInNewWindow?: () => void;
  onExportThread?: () => void;
  onFork?: (fromMessageId?: string) => void;
  onDeleteThread?: () => void;
  onNavigateBack?: () => void;
  onNavigateForward?: () => void;
}

export function ChatShellHeaderLayer({
  title,
  language,
  selectedProject,
  activityCount,
  runningProcessCount,
  onOpenRunningProcesses,
  activityStatus,
  isWorkspaceOpen,
  isProgressOpen,
  summaryDisplayMode,
  activeView,
  runtimeBadge,
  isSidebarOpen,
  strictMode,
  threadId,
  threadUpdatedAt,
  isPinned,
  messages,
  capabilities,
  rightSurfaceMounted,
  rightWorkspaceWidth,
  transitionMs,
  transitionEasing,
  progressButtonRef,
  headerActions,
  rightSurfaceTabs,
  sessionOverview,
  onReturnToBot,
  leftSurfaceTabs,
  isRightPanelFullWidth = false,
  titleMenuGroups,
  onToggleSidebar,
  onToggleProgress,
  onToggleWorkspace,
  onPin,
  onRename,
  onArchive,
  onCopyTitle,
  onCopyThreadId,
  onCopyContent,
  onOpenInNewWindow,
  onExportThread,
  onFork,
  onDeleteThread,
  onNavigateBack,
  onNavigateForward,
  floatingWindowHeader = false,
  inFlow = false,
  onNewChat,
}: ChatShellHeaderLayerProps) {
  return inFlow ? (
    <CodexHeader
      title={title}
      language={language}
      selectedProject={selectedProject}
      activityCount={activityCount}
      runningProcessCount={runningProcessCount}
      onOpenRunningProcesses={onOpenRunningProcesses}
      activityStatus={activityStatus}
      isWorkspaceOpen={isWorkspaceOpen}
      isProgressOpen={isProgressOpen}
      summaryDisplayMode={summaryDisplayMode}
      activeView={activeView}
      runtimeBadge={runtimeBadge}
      isSidebarOpen={isSidebarOpen}
      strictMode={strictMode}
      threadId={threadId}
      threadUpdatedAt={threadUpdatedAt}
      isPinned={isPinned}
      messages={messages}
      capabilities={capabilities}
      progressButtonRef={progressButtonRef}
      headerActions={headerActions}
      sessionOverview={sessionOverview}
      onReturnToBot={onReturnToBot}
      rightSurfaceTabs={rightSurfaceTabs}
      leftSurfaceTabs={leftSurfaceTabs}
      isRightPanelFullWidth={isRightPanelFullWidth}
      titleMenuGroups={titleMenuGroups}
      floatingWindowHeader={floatingWindowHeader}
      inFlow={inFlow}
      rightSurfaceMounted={rightSurfaceMounted}
      rightWorkspaceWidth={rightWorkspaceWidth}
      headerTransitionMs={transitionMs}
      headerTransitionEasing={transitionEasing}
      onNewChat={onNewChat}
      onToggleSidebar={onToggleSidebar}
      onToggleProgress={onToggleProgress}
      onToggleWorkspace={onToggleWorkspace}
      onPin={onPin}
      onRename={onRename}
      onArchive={onArchive}
      onCopyTitle={onCopyTitle}
      onCopyThreadId={onCopyThreadId}
      onCopyContent={onCopyContent}
      onOpenInNewWindow={onOpenInNewWindow}
      onExportThread={onExportThread}
      onFork={onFork}
      onDeleteThread={onDeleteThread}
      onNavigateBack={onNavigateBack}
      onNavigateForward={onNavigateForward}
    />
  ) : (
    <div
      className={`${floatingWindowHeader ? 'fixed' : 'absolute'} left-0 top-0 z-floating transition-[right]`}
      style={{
        right: floatingWindowHeader ? 0 : rightSurfaceMounted ? rightWorkspaceWidth : 0,
        transitionDuration: `${transitionMs}ms`,
        transitionTimingFunction: transitionEasing,
        willChange: 'right',
      }}
    >
      <CodexHeader
        title={title}
        language={language}
        selectedProject={selectedProject}
        activityCount={activityCount}
        runningProcessCount={runningProcessCount}
        onOpenRunningProcesses={onOpenRunningProcesses}
        activityStatus={activityStatus}
        isWorkspaceOpen={isWorkspaceOpen}
        isProgressOpen={isProgressOpen}
        summaryDisplayMode={summaryDisplayMode}
        activeView={activeView}
        runtimeBadge={runtimeBadge}
        isSidebarOpen={isSidebarOpen}
        strictMode={strictMode}
        threadId={threadId}
        threadUpdatedAt={threadUpdatedAt}
        isPinned={isPinned}
        messages={messages}
        capabilities={capabilities}
        progressButtonRef={progressButtonRef}
        headerActions={headerActions}
        sessionOverview={sessionOverview}
        onReturnToBot={onReturnToBot}
        leftSurfaceTabs={leftSurfaceTabs}
        isRightPanelFullWidth={isRightPanelFullWidth}
        titleMenuGroups={titleMenuGroups}
        floatingWindowHeader={floatingWindowHeader}
        inFlow={inFlow}
        rightSurfaceMounted={rightSurfaceMounted}
        rightWorkspaceWidth={rightWorkspaceWidth}
        headerTransitionMs={transitionMs}
        headerTransitionEasing={transitionEasing}
        onNewChat={onNewChat}
        onToggleSidebar={onToggleSidebar}
        onToggleProgress={onToggleProgress}
        onToggleWorkspace={onToggleWorkspace}
        onPin={onPin}
        onRename={onRename}
        onArchive={onArchive}
        onCopyTitle={onCopyTitle}
        onCopyThreadId={onCopyThreadId}
        onCopyContent={onCopyContent}
        onOpenInNewWindow={onOpenInNewWindow}
        onExportThread={onExportThread}
        onFork={onFork}
        onDeleteThread={onDeleteThread}
        onNavigateBack={onNavigateBack}
        onNavigateForward={onNavigateForward}
      />
    </div>
  );
}
