import { Popover } from '../../../shared/ui/Popover';
import type { AppSettings } from '../../../types';
import type { AgentRunEvent, RunContextItem } from '../../../entities/run';
import { type RunStatusDigest, type TaskProgressList } from '../../../features/run-activity';
import type { ActiveToolCall, ArtifactCreateKind, ProgressProcessSummary } from './ProgressSteps';
import { ProgressInspectorContent } from './ProgressInspectorContent';
import type { TurnOutcomeIndex } from '../../../entities/run';
import {
  SUMMARY_PANEL_FLOATING_BOTTOM_INSET,
  SUMMARY_PANEL_FLOATING_TOP_INSET,
  type ProgressSubagentSummary,
} from '../model/summary-panel-state';
import type { SummaryBrowserTab } from '../model/summary-browser-tabs';
import type { SummaryCreatedTask, SummarySideChatTab } from './ProgressSteps';

interface CodexProgressPopoverProps {
  isOpen: boolean;
  language: AppSettings['language'];
  /**
   * Document-fixed top edge, defaulting to the Codex contract inset (58px from
   * the window top). The contract value already accounts for the 46px in-flow
   * toolbar (`--thread-floating-content-top-inset = toolbar + 12`); in Codex's
   * default layout the frame offset is the toolbar (46) with inset 12, and in
   * `thread-edge-scroll` the offset is 0 with inset 58 — both land the floating
   * surface 58px from the window top, so callers must NOT add a window-row
   * offset on top of the default (host 勘误 2026-08-25).
   */
  topInset?: number;
  activeToolCall?: ActiveToolCall | null;
  statusDigest: RunStatusDigest;
  taskProgress?: TaskProgressList;
  runEvents?: AgentRunEvent[];
  outcomeIndex?: TurnOutcomeIndex;
  activeEventId?: string;
  sessionId?: string;
  processes?: ProgressProcessSummary[];
  subagents?: ProgressSubagentSummary[];
  workspaceKind?: 'project' | 'projectless';
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  onOpenChanges?: () => void;
  onOpenTerminal?: (command?: string) => void;
  onOpenProcess?: (processId: string) => void;
  onOpenPreview?: (url?: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenArtifact?: (artifactId: string) => void;
  onOpenContextItem?: (item: RunContextItem) => void;
  onOpenTimeline?: (eventId?: string) => void;
  onFocusRunSteps?: (stepIds: string[], options?: { openTimeline?: boolean }) => void;
  onCreateArtifact?: (kind: ArtifactCreateKind) => void;
  browserTabs?: SummaryBrowserTab[];
  onActivateWorkspaceTab?: (tabId: string) => void;
  sideChats?: SummarySideChatTab[];
  createdTasks?: SummaryCreatedTask[];
  onOpenAutomation?: (automationId: string) => void;
  onClose: () => void;
}

export function CodexProgressPopover({
  isOpen,
  language,
  topInset = SUMMARY_PANEL_FLOATING_TOP_INSET,
  activeToolCall,
  statusDigest,
  taskProgress,
  runEvents = [],
  outcomeIndex,
  activeEventId,
  sessionId,
  processes = [],
  subagents,
  workspaceKind,
  anchorRef,
  onOpenChanges,
  onOpenTerminal,
  onOpenProcess,
  onOpenPreview,
  onOpenFile,
  onOpenArtifact,
  onOpenContextItem,
  onOpenTimeline,
  onFocusRunSteps,
  onCreateArtifact,
  browserTabs,
  onActivateWorkspaceTab,
  sideChats,
  createdTasks,
  onOpenAutomation,
  onClose,
}: CodexProgressPopoverProps) {
  // fws 语义：顶 = topInset 固定，高不超过 100vh − topInset − bottom-inset，
  // 底缘由 Popover 的 bottomPadding 钳住（top = min(inset, vh − h − bottom) 恒等 inset）。
  const contentMaxHeightReserve = topInset + SUMMARY_PANEL_FLOATING_BOTTOM_INSET;
  return (
    <Popover
      isOpen={isOpen}
      anchorRef={anchorRef}
      onClose={onClose}
      className="w-[300px]"
      align="left"
      showCloseButton={false}
      modal={false}
      topInset={topInset}
      viewportPadding={16}
      bottomPadding={SUMMARY_PANEL_FLOATING_BOTTOM_INSET}
      surfaceRadius={24}
      surfaceVariant="summary"
      ignoreOutsideSelector="[data-workspace-placement='right'], [data-progress-dock], [data-shell-toggle-sidebar], [data-environment-branch-menu], [data-environment-git-actions], [data-environment-local-menu]"
    >
      <ProgressInspectorContent
        language={language}
        activeToolCall={activeToolCall}
        statusDigest={statusDigest}
        taskProgress={taskProgress}
        runEvents={runEvents}
        outcomeIndex={outcomeIndex}
        activeEventId={activeEventId}
        sessionId={sessionId}
        processes={processes}
        subagents={subagents}
        workspaceKind={workspaceKind}
        containerClassName={`flex max-h-[calc(100vh-${contentMaxHeightReserve}px)] flex-col gap-3 overflow-y-auto pb-1.5 pt-2.5`}
        onOpenChanges={onOpenChanges}
        onOpenTerminal={onOpenTerminal}
        onOpenProcess={onOpenProcess}
        onOpenPreview={onOpenPreview}
        onOpenFile={onOpenFile}
        onOpenArtifact={onOpenArtifact}
        onOpenContextItem={onOpenContextItem}
        onOpenTimeline={onOpenTimeline}
        onFocusRunSteps={onFocusRunSteps}
        onCreateArtifact={onCreateArtifact}
        browserTabs={browserTabs}
        onActivateWorkspaceTab={onActivateWorkspaceTab}
        sideChats={sideChats}
        createdTasks={createdTasks}
        onOpenAutomation={onOpenAutomation}
        onActionClose={onClose}
      />
    </Popover>
  );
}
