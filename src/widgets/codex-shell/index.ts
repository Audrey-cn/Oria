export { CodexRunLogModal } from './ui/CodexRunLogModal';
export { CodexHeader } from './ui/CodexHeader';
export { CodexProgressPopover } from './ui/CodexProgressPopover';
export { CodexProgressDock } from './ui/CodexProgressDock';
export { CodexSidebar, CodexSidebarModeProvider } from './ui/CodexSidebar';
export { GatewayStatusDot } from './ui/GatewayStatusDot';
export { CommitPushDialog } from './ui/CommitPushDialog';
export { CreatePullRequestDialog, type CreatePrInput } from './ui/CreatePullRequestDialog';
export { PullRequestChecksDetail } from './ui/PullRequestChecksDetail';
export { WorkspaceResizeChrome } from './ui/WorkspaceResizeChrome';
export { useEdgeResize } from './model/useEdgeResize';
export { SidebarHeader } from './ui/SidebarHeader';
export { SidebarContent, type SidebarSessionSelectionOptions } from './ui/SidebarContent';
export { SidebarActivityControl } from './ui/SidebarActivityControl';
export { SidebarActivityResults } from './ui/SidebarActivityResults';
export { ThreadRow } from './ui/ThreadRow';
export { ThreadContextMenu } from './ui/ThreadContextMenu';
export {
  activateWorkspaceTab,
  closeWorkspaceTab,
  createWorkspacePanelState,
  ensureWorkspaceSingletonTab,
  openWorkspaceTab,
  openWorkspaceTabFromRequest,
  updateWorkspaceTab,
  type WorkspaceOpenRequest,
  type WorkspacePanelState,
  type WorkspaceTabInstance,
  type WorkspaceTabKind,
  type WorkspaceExplorerView,
  type WorkspaceTabSource,
  type WorkspaceTabDraft,
} from './model/workspace-tab-controller';
export {
  SUMMARY_PANEL_CARD_WIDTH,
  SUMMARY_PANEL_EDGE_GAP,
  SUMMARY_PANEL_FLOATING_BOTTOM_INSET,
  SUMMARY_PANEL_FLOATING_TOP_INSET,
  SUMMARY_PANEL_RESERVATION_WIDTH,
  readSummaryPanelPreferences,
  readSummaryPanelPinned,
  reduceSummaryPanelToggle,
  resolveSummaryPanelContentInset,
  resolveSummaryPanelDisplayMode,
  writeSummaryPanelPinned,
  type SummaryPanelDisplayMode,
} from './model/summary-panel-state';
export { summarizeTaskUsage, useSummaryPanelRuntime } from './model/useSummaryPanelRuntime';
export {
  buildSubagentActivityBySessionId,
  buildTaskStatusBySessionId,
  sortSubagentTasks,
  type SidebarSubagentSummary,
  type SidebarAgentDisplayMode,
  type SidebarAgentScope,
  type TaskRunSummary,
  type TaskStatus,
} from './model/sidebar-types';
export { useSummarySubagents, toProgressSubagentSummary } from './model/useSummarySubagents';
export type { ProgressSubagentSummary } from './model/summary-panel-state';
export {
  SubagentDetailView,
  avatarInitial,
  avatarStyle,
  formatSubagentDuration,
} from './ui/ProgressPopoverSectionView';
export { progressPopoverCopy, summarizeSubagentText } from './ui/ProgressSteps';
export { useSidebarStore } from './model/useSidebarStore';
export { ChatSearchPalette } from './ui/ChatSearchPalette';
export { shellCopy } from './ui/shell.utils';
export type { ActivityStatus } from './ui/shell.utils';
export type { WorkspacePlacement } from './ui/workspace-panel.types';
export type {
  ThreadHeaderActionDef,
  ThreadHeaderMenuGroupDef,
  ThreadHeaderMenuItem,
} from './model/thread-header-registry';

// oria-shell cross-slice surface (public entry only).
export type { SummaryBrowserTab } from './model/summary-browser-tabs';
export { resolveThreadTitleMoveMenuState } from './model/thread-title-menu-state';
export { summaryPanelToggleLabel } from './model/summary-panel-state';
export { countSessionRadarActivity } from './model/summary-panel-state';
export { SummaryActivityBadge } from './ui/SummaryActivityBadge';
export { actionButtonClass, activityBadgeClass } from './ui/shell.utils';
export { workspaceTabId, workspaceTabPanelId } from './ui/workspaceAccessibility';
export {
  CodexSidePanelClosedGlyph,
  CodexSidePanelOpenGlyph,
} from './ui/CodexSidePanelToggleGlyphs';
export {
  CodexSidePanelExpandGlyph,
  CodexSidePanelRestoreGlyph,
} from './ui/CodexSidePanelFullWidthGlyphs';
export type {
  SummaryCreatedTask,
  SummarySideChatTab,
  ArtifactCreateKind,
} from './ui/ProgressSteps';
export { ARTIFACT_CREATE_PRESET_PROMPTS } from './ui/ProgressSteps';
