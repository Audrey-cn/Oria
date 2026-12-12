import type { AppSettings } from '../../../types';
import type { AgentRunEvent, RunContextItem } from '../../../entities/run';
import { type RunStatusDigest, type TaskProgressList } from '../../../features/run-activity';
import {
  progressPopoverCopy,
  type ActiveToolCall,
  type ArtifactCreateKind,
  type ProgressProcessSummary,
  type SummaryCreatedTask,
  type SummarySideChatTab,
} from './ProgressSteps';
import { ProgressInspectorContent } from './ProgressInspectorContent';
import type { TurnOutcomeIndex } from '../../../entities/run';
import { SUMMARY_PANEL_EDGE_GAP, type ProgressSubagentSummary } from '../model/summary-panel-state';
import type { SummaryBrowserTab } from '../model/summary-browser-tabs';

export interface CodexProgressDockProps {
  language: AppSettings['language'];
  /** Whether the panel is visually open (drives the enter/leave transition). */
  open: boolean;
  top: number;
  right: number;
  bottom: number;
  /** Current panel width (px). */
  width: number;
  /** Smooth the horizontal reposition when the workspace panel opens/closes. */
  repositionMs: number;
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

/**
 * Progress inspector as a FLOATING WINDOW (Codex-style): absolutely positioned over
 * the top-right of the main chat area, tracking the toggle button (its `right` offset
 * follows the workspace panel). It does NOT add a layout column — instead the chat
 * content is reflowed left by the caller, so the message scroll container keeps its
 * far-right scrollbar. Codex keeps this surface at a fixed width.
 */
export function CodexProgressDock({
  language,
  open,
  top,
  right,
  bottom,
  width,
  repositionMs,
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
}: CodexProgressDockProps) {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const cardWidth = Math.max(0, width - SUMMARY_PANEL_EDGE_GAP);

  return (
    <aside
      data-progress-dock
      data-summary-display-mode="pinned"
      role="complementary"
      aria-label={copy.summary as string}
      className="absolute z-floating flex min-h-0 flex-col overflow-hidden bg-summary-panel text-text-100 shadow-summary-panel"
      style={{
        top,
        right,
        width: cardWidth,
        maxHeight: `calc(100% - ${top + bottom}px)`,
        borderRadius: 24,
        opacity: open ? 1 : 0,
        transform: open ? 'translateX(0) scale(1)' : 'translateX(100%) scale(0.8)',
        transformOrigin: 'right top',
        pointerEvents: open ? 'auto' : 'none',
        transition: `opacity 300ms ease, transform 300ms cubic-bezier(0.2,0.8,0.2,1), right ${repositionMs}ms cubic-bezier(0.4,0,0.2,1)`,
      }}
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
        containerClassName="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-1.5 pt-2.5"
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
      />
    </aside>
  );
}
