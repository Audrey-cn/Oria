import { generateId } from '../../../shared/utils';
import type { AppSettings } from '../../../types';
import type { ChatSession, ProjectItem } from '../../../entities/session';
import type { AutomationProjectContext } from '../../../features/automation-management';
import type {
  AgentRunEvent,
  ContextControlState,
  DetailPanelView,
  RunContextItem,
  PlanStep,
} from '../../../entities/run';
import type { ComposerContextChip } from '../../../widgets/composer';
import {
  createWorkspacePanelState,
  SUMMARY_PANEL_EDGE_GAP,
  SUMMARY_PANEL_RESERVATION_WIDTH,
  type WorkspacePanelState,
  type WorkspaceTabKind,
} from '../../../widgets/codex-shell';

export const ACTIVE_PROJECT_ID_KEY = 'new-cc-active-project-id';

export const TERMINAL_DONE_MARKER = '__NEW_CC_TERMINAL_DONE__';
export const TERMINAL_QUIET_DIGEST_DELAY_MS = 1200;

export const DEFAULT_COMPOSER_HEIGHT = 56;
export const READ_FADE_EXTRA_HEIGHT = 88;
export const MESSAGE_BOTTOM_GAP = 72;
export const MAX_RECENT_FILE_PATHS = 8;
export const SELECTED_TEXT_REFERENCE_LIMIT = 2400;
export const SHELL_LAYOUT_STORAGE_KEY = 'new-cc-shell-layout:v3';
/** Shared Workbench / Bots sidebar default and reset width. */
export const DEFAULT_SIDEBAR_WIDTH = 276;
export const MIN_SIDEBAR_WIDTH = 240;
/** Codex jT clamp 上限（app-initial-DwVrCWuo.js `jT` = 240..520）。 */
export const MAX_SIDEBAR_WIDTH = 520;
export const SIDEBAR_CLOSE_THRESHOLD = 216;
/** Codex 侧栏宽持久化键（`c5a → fYn`，app-initial-DwVrCWuo.js「sidebar-width」）。 */
export const SIDEBAR_WIDTH_STORAGE_KEY = 'sidebar-width';
export const DEFAULT_RIGHT_PANEL_WIDTH = 460;
export const MIN_RIGHT_PANEL_WIDTH = 240;
export const MAX_RIGHT_PANEL_WIDTH = 920;
export const RIGHT_PANEL_CLOSE_THRESHOLD = 216;
export const DEFAULT_BOTTOM_PANEL_HEIGHT = 200;
export const MIN_BOTTOM_PANEL_HEIGHT = 140;
export const MAX_BOTTOM_PANEL_HEIGHT = 480;
export const BOTTOM_PANEL_CLOSE_THRESHOLD = 120;
export const MIN_CENTER_CONTENT_WIDTH = 352;
/**
 * At or below this shell width the sidebar yields to the chat column so the
 * message list and composer keep the full shell width. Manual re-open stays
 * allowed; widths above the breakpoint keep today's behavior.
 */
export const SIDEBAR_NARROW_COLLAPSE_WIDTH = 768;

/** Collapse the sidebar when the shell first measures narrow or crosses wide→narrow. */
export function shouldCollapseSidebarForNarrowShell(
  previousWidth: number,
  nextWidth: number
): boolean {
  if (nextWidth <= 0 || nextWidth > SIDEBAR_NARROW_COLLAPSE_WIDTH) return false;
  return previousWidth === 0 || previousWidth > SIDEBAR_NARROW_COLLAPSE_WIDTH;
}

/**
 * Codex keeps the summary geometry stable at 316 px. The responsive presentation
 * decides whether this width is overlaid, half-shifted, or placed in the gutter.
 */
export const DEFAULT_PROGRESS_DOCK_WIDTH = SUMMARY_PANEL_RESERVATION_WIDTH;
export const MIN_PROGRESS_DOCK_WIDTH = SUMMARY_PANEL_RESERVATION_WIDTH;
export const MAX_PROGRESS_DOCK_WIDTH = SUMMARY_PANEL_RESERVATION_WIDTH;
export const PROGRESS_DOCK_CLOSE_THRESHOLD = SUMMARY_PANEL_RESERVATION_WIDTH;
export function resolveSummaryDockWidth(maxAvailableWidth: number): number {
  return Math.min(DEFAULT_PROGRESS_DOCK_WIDTH, Math.max(0, maxAvailableWidth));
}
/** Gap between the floating progress window and the chat area's edges. */
export const PROGRESS_DOCK_GAP = SUMMARY_PANEL_EDGE_GAP;
/** Height of the floating chat header (the main column is offset by this). */
export const CHAT_HEADER_HEIGHT = 52;
export const BOTTOM_PANEL_MAX_HEIGHT_RATIO = 0.4;

export interface AgentCancellationResult {
  ok: boolean;
  cancelled: boolean;
  reason?: string;
  error?: string;
}

/** Release renderer run state only after the main process confirms cancellation. */
export async function cancelAgentAndAcknowledge(options: {
  sessionId: string;
  cancelAgent?: (sessionId: string) => Promise<AgentCancellationResult>;
  onCancelled: (sessionId: string) => void;
}): Promise<boolean> {
  if (!options.cancelAgent) return false;
  const result = await options.cancelAgent(options.sessionId);
  if (result.ok !== true || result.cancelled !== true) return false;
  options.onCancelled(options.sessionId);
  return true;
}

export interface MessageFocusTarget {
  sessionId: string;
  messageId: string;
  nonce: number;
}

export interface WorkspaceSessionState {
  /**
   * Compatibility projection for older chat-shell call sites.
   * The authoritative workspace surface is `panelState.tabs`.
   */
  view: DetailPanelView;
  selectedChangeFile: string;
  openViews: DetailPanelView[];
  panelState: WorkspacePanelState;
}

export interface WorkspaceSlotState extends WorkspaceSessionState {
  isOpen: boolean;
}

export interface WorkspaceContextFocus {
  kind: string;
  title: string;
  source?: string;
  target?: RunContextItem['target'];
}

export interface BrowserEvidenceComposerItem extends ComposerContextChip {
  summary: string;
  attachmentPaths: string[];
}

export interface TerminalDigestDraft {
  sessionId: string;
  terminalSessionId: string;
  stepId: string;
  command: string;
  startedLineCount: number;
  markerId?: string;
  timer?: number;
}

export interface ShellLayoutSnapshot {
  sidebarWidthRatio: number;
  rightPanelWidthRatio: number;
  progressDockWidthRatio: number;
  bottomPanelHeightRatio: number;
  /**
   * Whether the sidebar is expanded. Defaults to collapsed: the sidebar's
   * default state at any moment is collapsed, and only a retained (explicitly
   * opened) state keeps it expanded across launches / new chats.
   */
  sidebarOpen: boolean;
}

export const WORKSPACE_PANEL_VIEWS: DetailPanelView[] = ['changes', 'preview', 'terminal', 'files'];

export const DEFAULT_WORKSPACE_STATE: WorkspaceSessionState = {
  view: 'files',
  selectedChangeFile: '',
  openViews: ['files'],
  panelState: createWorkspacePanelState({
    isOpen: false,
    activeTabId: 'files',
    homeState: { isOpen: false },
    tabs: [
      {
        id: 'files',
        kind: 'files',
        title: 'Files',
        source: 'restored',
        closable: false,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  }),
};

export const DEFAULT_RIGHT_WORKSPACE_STATE: WorkspaceSlotState = {
  isOpen: false,
  ...DEFAULT_WORKSPACE_STATE,
};

export const DEFAULT_BOTTOM_WORKSPACE_STATE: WorkspaceSlotState = {
  isOpen: false,
  ...DEFAULT_WORKSPACE_STATE,
};

export const DEFAULT_CONTEXT_CONTROLS: ContextControlState = {
  pinnedItemIds: [],
  excludedItemIds: [],
};

export const DEFAULT_SHELL_LAYOUT_SNAPSHOT: ShellLayoutSnapshot = {
  sidebarWidthRatio: 0.21,
  rightPanelWidthRatio: 0.34,
  progressDockWidthRatio: 0.24,
  bottomPanelHeightRatio: 0.28,
  sidebarOpen: false,
};

export function uniqueWorkspaceViews(views: DetailPanelView[]) {
  return Array.from(new Set(views.filter((view) => WORKSPACE_PANEL_VIEWS.includes(view))));
}

const LEGACY_VIEW_MAP: Record<string, DetailPanelView> = {
  context: 'changes',
};

export function normalizeWorkspaceView(view?: DetailPanelView) {
  const mapped = LEGACY_VIEW_MAP[view ?? ''] ?? view;
  return mapped && WORKSPACE_PANEL_VIEWS.includes(mapped) ? mapped : DEFAULT_WORKSPACE_STATE.view;
}

export function shouldRenderChatShellHeader({
  isSkillsAndPluginsOpen,
}: {
  isSkillsAndPluginsOpen: boolean;
}) {
  return !isSkillsAndPluginsOpen;
}

export function resolveAutomationProjectContext({
  session,
  project,
}: {
  session: Pick<ChatSession, 'projectId' | 'workspaceRoot'>;
  project?: Pick<ProjectItem, 'id' | 'name' | 'rootPath'> | null;
}): AutomationProjectContext | null {
  if (
    !project ||
    !session.projectId ||
    !session.workspaceRoot ||
    session.projectId !== project.id
  ) {
    return null;
  }
  return {
    projectId: session.projectId,
    projectName: project.name,
    workspaceRoot: session.workspaceRoot,
  };
}

function workspaceViewForTabKind(kind?: WorkspaceTabKind): DetailPanelView | undefined {
  if (kind === 'review') return 'changes';
  if (kind === 'browser') return 'preview';
  if (kind === 'terminal') return 'terminal';
  if (kind === 'files') return 'files';
  return undefined;
}

const URL_CANDIDATE_PATTERN =
  /\b((?:https?:\/\/|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?|0\.0\.0\.0(?::\d+)?|\[::1\](?::\d+)?)[^\s<>"'，。；、）)\]}]*)/gi;

export function extractFirstUrlCandidate(value?: string | null) {
  if (!value) return '';
  URL_CANDIDATE_PATTERN.lastIndex = 0;
  const match = URL_CANDIDATE_PATTERN.exec(value);
  if (!match?.[1]) return '';
  return match[1].replace(/[.,;:!?]+$/, '');
}

export function extractAllUrlCandidates(value?: string | null) {
  if (!value) return [];
  URL_CANDIDATE_PATTERN.lastIndex = 0;
  const candidates: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = URL_CANDIDATE_PATTERN.exec(value)) !== null) {
    const url = match[1].replace(/[.,;:!?]+$/, '');
    if (url) candidates.push(url);
  }
  return candidates;
}

export function suggestPreviewUrlFromWorkspace(input: {
  currentInput?: string;
  messages?: Array<{ content?: string }>;
  runEvents?: AgentRunEvent[];
  fallbackUrl?: string;
}) {
  const sources = [
    input.currentInput,
    ...(input.messages ?? [])
      .slice(-8)
      .reverse()
      .map((message) => message.content),
    ...(input.runEvents ?? [])
      .slice(-8)
      .reverse()
      .flatMap((event) => [
        event.title,
        event.summary,
        event.detail,
        event.result,
        JSON.stringify(event.input ?? ''),
      ]),
    input.fallbackUrl,
  ];

  for (const source of sources) {
    const candidate = extractFirstUrlCandidate(source);
    if (candidate) return candidate;
  }

  return '';
}

export function suggestAllPreviewUrls(input: {
  currentInput?: string;
  messages?: Array<{ content?: string }>;
  runEvents?: AgentRunEvent[];
  fallbackUrl?: string;
}) {
  const sources = [
    input.currentInput,
    ...(input.messages ?? [])
      .slice(-8)
      .reverse()
      .map((message) => message.content),
    ...(input.runEvents ?? [])
      .slice(-8)
      .reverse()
      .flatMap((event) => [
        event.title,
        event.summary,
        event.detail,
        event.result,
        JSON.stringify(event.input ?? ''),
      ]),
    input.fallbackUrl,
  ];

  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const source of sources) {
    for (const url of extractAllUrlCandidates(source)) {
      const key = url.toLowerCase().replace(/\/+$/, '');
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(url);
      }
      if (candidates.length >= 6) return candidates;
    }
  }
  return candidates;
}

export function clampPanelSize(size: number, minSize: number, maxSize: number) {
  if (!Number.isFinite(size)) return Math.max(0, Math.round(maxSize || minSize));
  if (!Number.isFinite(maxSize)) return Math.max(minSize, Math.round(size));
  if (maxSize <= 0) return 0;
  if (maxSize < minSize) return Math.max(0, Math.round(maxSize));
  return Math.min(Math.round(maxSize), Math.max(minSize, Math.round(size)));
}

export function sizeToRatio(size: number, containerSize: number, fallbackRatio: number) {
  if (!Number.isFinite(containerSize) || containerSize <= 0) return fallbackRatio;
  const ratio = size / containerSize;
  if (!Number.isFinite(ratio) || ratio <= 0) return fallbackRatio;
  return ratio;
}

export function resolveSizeFromRatio(
  ratio: number,
  containerSize: number,
  minSize: number,
  maxSize: number,
  fallbackSize: number
) {
  if (!Number.isFinite(containerSize) || containerSize <= 0) return fallbackSize;
  if (maxSize <= 0) return 0;
  const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : fallbackSize / containerSize;
  const nextSize = safeRatio * containerSize;
  return clampPanelSize(nextSize, minSize, maxSize);
}

export function readShellLayoutSnapshot(options?: {
  defaultSidebarOpen?: boolean;
}): ShellLayoutSnapshot {
  const fallbackSnapshot = {
    ...DEFAULT_SHELL_LAYOUT_SNAPSHOT,
    sidebarOpen: options?.defaultSidebarOpen ?? DEFAULT_SHELL_LAYOUT_SNAPSHOT.sidebarOpen,
  };
  if (typeof window === 'undefined') return fallbackSnapshot;

  try {
    const raw = window.localStorage.getItem(SHELL_LAYOUT_STORAGE_KEY);
    if (!raw) return fallbackSnapshot;
    const parsed = JSON.parse(raw) as Partial<ShellLayoutSnapshot>;
    return {
      sidebarWidthRatio:
        typeof parsed.sidebarWidthRatio === 'number' && parsed.sidebarWidthRatio > 0
          ? parsed.sidebarWidthRatio
          : DEFAULT_SHELL_LAYOUT_SNAPSHOT.sidebarWidthRatio,
      rightPanelWidthRatio:
        typeof parsed.rightPanelWidthRatio === 'number' && parsed.rightPanelWidthRatio > 0
          ? parsed.rightPanelWidthRatio
          : DEFAULT_SHELL_LAYOUT_SNAPSHOT.rightPanelWidthRatio,
      progressDockWidthRatio:
        typeof parsed.progressDockWidthRatio === 'number' && parsed.progressDockWidthRatio > 0
          ? parsed.progressDockWidthRatio
          : DEFAULT_SHELL_LAYOUT_SNAPSHOT.progressDockWidthRatio,
      bottomPanelHeightRatio:
        typeof parsed.bottomPanelHeightRatio === 'number' && parsed.bottomPanelHeightRatio > 0
          ? parsed.bottomPanelHeightRatio
          : DEFAULT_SHELL_LAYOUT_SNAPSHOT.bottomPanelHeightRatio,
      // Only an explicitly-retained `true` keeps the sidebar open; anything else
      // (missing, legacy snapshots, non-boolean) defaults to collapsed.
      sidebarOpen: parsed.sidebarOpen === true,
    };
  } catch {
    return fallbackSnapshot;
  }
}

export function writeShellLayoutSnapshot(snapshot: ShellLayoutSnapshot) {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(SHELL_LAYOUT_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore persistence failures and keep the active layout in memory.
  }
}

export function readSidebarWidth(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSidebarWidth(width: number) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // Ignore persistence failures and keep the active layout in memory.
  }
}

export function normalizeWorkspaceState(
  state?: Partial<WorkspaceSessionState>
): WorkspaceSessionState {
  const panelState =
    state?.panelState ??
    (state?.view ? createWorkspacePanelState({}) : DEFAULT_WORKSPACE_STATE.panelState);
  const activeTab = panelState.tabs.find((tab) => tab.id === panelState.activeTabId);
  const activeView = workspaceViewForTabKind(activeTab?.kind) ?? state?.view;
  const projectedOpenViews =
    panelState.tabs.length > 0
      ? uniqueWorkspaceViews(
          panelState.tabs
            .map((tab) => workspaceViewForTabKind(tab.kind))
            .filter((view): view is DetailPanelView => Boolean(view))
        )
      : uniqueWorkspaceViews(state?.openViews ?? DEFAULT_WORKSPACE_STATE.openViews);
  return {
    ...DEFAULT_WORKSPACE_STATE,
    ...state,
    view: normalizeWorkspaceView(activeView),
    openViews: projectedOpenViews,
    panelState,
  };
}

export function countChangedFiles(
  runEvents: { kind: string; detail?: string; diffSummary?: { fileCount: number } }[]
) {
  const latestDiffEvent = runEvents.filter((event) => event.kind === 'diff').at(-1);
  if (latestDiffEvent?.diffSummary) return latestDiffEvent.diffSummary.fileCount;
  return (
    latestDiffEvent?.detail
      ?.split('\n')
      .filter((line) => /^(added|modified|deleted|renamed|untracked):\s+/.test(line)).length ?? 0
  );
}

export function createTerminalMarkerId() {
  const marker = generateId()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48);
  return marker || `terminal-${Date.now().toString(36)}`;
}

export function wrapTerminalCommandWithMarker(command: string, markerId: string) {
  const marker = `${TERMINAL_DONE_MARKER}:${markerId}:`;
  const isWindows = window.navigator.platform.toLowerCase().includes('win');
  if (isWindows) {
    return [
      '$global:LASTEXITCODE = $null',
      command,
      '$newccSuccess = $?',
      '$newccExitCode = if ($null -ne $global:LASTEXITCODE) { $global:LASTEXITCODE } elseif ($newccSuccess) { 0 } else { 1 }',
      `Write-Output "${marker}$newccExitCode"`,
    ].join('\n');
  }

  return [command, '_newcc_exit_code=$?', `printf '\\n${marker}%s\\n' "$_newcc_exit_code"`].join(
    '\n'
  );
}

export function formatTerminalDigestResult(outputLines: { stream: string; text: string }[]) {
  return outputLines
    .map((line) => `[${line.stream}] ${line.text}`)
    .join('')
    .trim();
}

export function terminalDigestHasError(
  outputLines: { stream: string; text: string }[],
  exitCode?: number | null
) {
  if (typeof exitCode === 'number') return exitCode !== 0;
  return outputLines.some(
    (line) => line.stream === 'stderr' || /\berror\b|\bfailed\b|exception/i.test(line.text)
  );
}

export function formatSelectedTextReference(text: string, language: AppSettings['language']) {
  const trimmed = text.trim();
  const clipped =
    trimmed.length > SELECTED_TEXT_REFERENCE_LIMIT
      ? `${trimmed.slice(0, SELECTED_TEXT_REFERENCE_LIMIT).trimEnd()}\n...`
      : trimmed;
  const intro =
    language === 'zh'
      ? '\u5f15\u7528\u8fd9\u6bb5\u56de\u590d\uff1a'
      : 'Reference this reply excerpt:';
  const quoted = clipped
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');

  return `${intro}\n\n${quoted}`;
}

export function createBrowserEvidenceChip(
  summary: string,
  attachmentPaths: string[] = [],
  thumbnailUrl?: string
): BrowserEvidenceComposerItem {
  const lines = summary.split(/\r?\n/);
  const heading = lines[0] ?? '';
  const headingMatch = heading.match(/^\[([^:\]]+):\s*([^\]]+)\]\s*(.*)$/);
  const kindLabel = headingMatch?.[2]?.trim() || 'Browser';
  const title =
    headingMatch?.[3]?.trim() ||
    lines.find((line) => line.startsWith('URL: '))?.replace(/^URL:\s*/, '') ||
    kindLabel;
  const kind: BrowserEvidenceComposerItem['kind'] = /^element$/i.test(kindLabel)
    ? 'element'
    : /screenshot|截图/i.test(kindLabel)
      ? 'screenshot'
      : /annotation|注释/i.test(kindLabel)
        ? 'annotation'
        : /asset|资源/i.test(kindLabel)
          ? 'assets'
          : 'context';
  const note = browserEvidenceNote(summary);

  return {
    id: generateId(),
    kind,
    label: kind === 'element' ? title : kindLabel,
    title,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    subtitle: lines.find((line) => line.startsWith('URL: '))?.replace(/^URL:\s*/, '') || summary,
    detail: lines.slice(1).join('\n'),
    note,
    canEditNote: kind === 'annotation',
    summary,
    attachmentPaths,
  };
}

export function browserEvidenceNote(summary: string) {
  return (
    summary
      .split(/\r?\n/)
      .find((line) => line.startsWith('Note: '))
      ?.replace(/^Note:\s*/, '') ?? ''
  );
}

export function withBrowserEvidenceNote(summary: string, note: string) {
  const lines = summary.split(/\r?\n/);
  const trimmedNote = note.trim();
  const noteIndex = lines.findIndex((line) => line.startsWith('Note: '));
  if (noteIndex >= 0) {
    if (trimmedNote) {
      lines[noteIndex] = `Note: ${trimmedNote}`;
    } else {
      lines.splice(noteIndex, 1);
    }
    return lines.join('\n');
  }
  return trimmedNote ? [...lines, `Note: ${trimmedNote}`].join('\n') : summary;
}

export function contextItemWorkspaceView(item: RunContextItem): DetailPanelView | 'progress' {
  if (item.target?.type === 'file' || item.target?.type === 'workspace') return 'files';
  if (
    item.target?.type === 'message-range' ||
    item.target?.type === 'session' ||
    item.target?.type === 'tool'
  )
    return 'progress';
  if (item.source?.startsWith('session:')) return 'progress';
  if (['history', 'compact-summary', 'tool-digest', 'active-request'].includes(item.kind))
    return 'progress';
  if (item.kind === 'system' || item.kind === 'project-instruction' || item.kind === 'memory')
    return item.target ? 'files' : 'progress';
  return 'files';
}

export function planExecutionDetail(steps: PlanStep[]) {
  return steps.map((step, index) => `${index + 1}. ${step.description}`).join('\n');
}

export function planExecutionSummary(
  steps: PlanStep[],
  status: 'running' | 'complete' | 'error',
  language: AppSettings['language'],
  error?: string
) {
  const zh = language === 'zh';
  if (status === 'error') {
    return error || (zh ? '计划执行遇到错误。' : 'Plan execution hit an error.');
  }
  if (status === 'complete') {
    return zh
      ? `已完成 ${steps.length} 个计划步骤。`
      : `Completed ${steps.length} plan step${steps.length === 1 ? '' : 's'}.`;
  }
  const activeIndex = Math.max(
    0,
    steps.findIndex((step) => step.inProgress)
  );
  const activeStep = steps[activeIndex];
  if (!activeStep) {
    return zh ? '正在执行批准的计划。' : 'Working through the approved plan.';
  }
  return zh
    ? `正在执行 ${activeIndex + 1}/${steps.length}: ${activeStep.description}`
    : `Running ${activeIndex + 1}/${steps.length}: ${activeStep.description}`;
}
