import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { TerminalWorkspaceApi } from '../../../types/electron-api-features';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isHttpOrHttpsUrl, previewKindForPath } from '../../../shared/lib/artifactPreviewKind';
import { artifactPathIdentity } from '../../../shared/lib/localArtifacts';
import { i18n as settingsCopy } from '../../../widgets/settings-shell';
import { SshSettingsSection } from '../../../features/ssh-connection';
import { useTheme } from '../../../shared/hooks/useTheme';
import { shikiTokenizeLines, type HighlightToken } from '../../../shared/services/shikiHighlighter';
import { copyText, safeStringify } from '../../../shared/utils';
import { tLang } from '../../../shared/i18n';
import { ErrorBoundary } from '../../../shared/ui/ErrorBoundary';

import type { ProjectItem } from '../../../entities/session';
import type { AgentRunEvent } from '../../../entities/run';
import {
  ArtifactVersionPreview,
  ChangesTab,
  ContextTab,
  TimelineTab,
} from '../../../widgets/detail-panel';
import {
  buildContextView,
  buildTimelineView,
  resolveCurrentModelContext,
  timelineEventKey,
  useActiveModelContext,
} from '../../../features/run-activity';
import { useThreadRuntimeSnapshot } from '../../../entities/thread-runtime';
import { SideChatPanel } from '../../../widgets/side-chat';
import type { UseTerminalSessionsReturn } from '../../chat-shell';
import {
  useArtifactRecord,
  useArtifactRegistry,
  useArtifactVersionIndex,
  useArtifactsForSession,
} from '../../../stores/useArtifactRegistry';
import { useEdgeResize, WorkspaceResizeChrome } from '../../../widgets/codex-shell';
import type {
  OriaCoreDesktopWorkspaceSessionState,
  OriaCoreResolvedPreviewTarget,
} from '../model/desktop-workspace-state';
import { inferOriaCoreToolArtifact } from '../model/oriaCoreActivityAdapter';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';
import { loadSubagentSnapshot } from '../model/oriaCoreSubagentSnapshot';
import { focusOriaCoreWorkspaceProcess } from '../model/oriaCoreWorkbenchNavigation';
import {
  emptyOriaCoreSubagentActivityProjection,
  oriaCoreSubagentActivityId,
  projectOriaCoreSubagentActivity,
} from '../model/projectOriaCoreSubagentActivity';
import type { OriaCoreSubagentActivityProjection } from '../model/types';
import {
  ORIA_CORE_RIGHT_PANEL_DEFAULT_WIDTH,
  ensureOriaCoreWorkspaceSingletonTab,
  oriaCoreWorkspaceTopologyUpdate,
  oriaCoreDefaultTabTitle,
  oriaCoreWorkspaceLauncherKind,
  ORIA_CORE_FILE_PREVIEW_TAB_ID,
  type OriaCoreWorkspaceTab,
} from '../model/oria-core-workspace-topology';
import { workspaceTabPanelId } from '../../../widgets/codex-shell';
import { FilePreview } from './FilePreview';
import { PreviewLauncher } from './PreviewLauncher';
import { OriaCoreProjectFileTree } from './OriaCoreProjectFileTree';
import type { TurnOutcomeIndex } from '../../../entities/run';
import {
  NewTabPage,
  newTabLauncherItems,
  sidePanelAddItems,
  sidePanelNewTabCopy,
  type NewTabArtifact,
  type NewTabBackgroundTask,
  type NewTabPullRequest,
  type NewTabSubagent,
  type OriaCoreSidePanelAddKind,
} from './NewTabPage';
import { OriaCoreBrowserTab } from './OriaCoreBrowserTab';
import { OriaCoreTerminalWorkspace } from './OriaCoreTerminalWorkspace';
import { LocalHtmlPreview } from './LocalHtmlPreview';
import { PlanTabPanel } from './PlanTabPanel';
import {
  OriaCoreWorkspaceTabStrip,
  useOriaCoreWorkspaceAddMenu,
} from './OriaCoreWorkspaceTabStrip';
import { useOriaCoreDesktopChanges } from '../hooks/useOriaCoreDesktopChanges';
import { useOriaCoreNewTabSignals } from '../hooks/useOriaCoreNewTabSignals';

export interface OriaCoreDesktopWorkspaceProps {
  sessionId: string;
  sessionOwnershipPending?: boolean;
  sessionTitle?: string;
  cwd: string | null;
  language: 'zh' | 'en';
  state: OriaCoreDesktopWorkspaceSessionState & {
    restoredFileUnavailable?: boolean;
    sessionFiles?: readonly (string | { path: string; title?: string })[];
    previewTarget?: string | OriaCoreResolvedPreviewTarget | null;
  };
  tabs: readonly OriaCoreWorkspaceTab[];
  dirtyFileTabIds?: ReadonlySet<string>;
  activeTabId: string | null;
  width: number;
  minWidth: number;
  maxWidth: number;
  closeThreshold: number;
  /** 全宽态（Codex $6a widthMode='full'）：宽 100%、隐藏分割线/手柄/边框。 */
  isFullWidth: boolean;
  bindingError?: string | null;
  surfaceError?: string | null;
  workspaceAvailable?: boolean;
  /** Project-only surfaces stay separate from session file preview availability. */
  projectAvailable?: boolean;
  workspaceReady?: boolean;
  workspaceVisible?: boolean;
  terminalScope?:
    { kind: 'session'; sessionId: string } | { kind: 'project'; project: PublicTerminalProjectRef };
  terminalSessions?: UseTerminalSessionsReturn;
  /** mac 展开态（勘误 2026-08-25）：tab 条提升至头行右槽（'header'），aside 内不再渲染。 */
  stripPlacement?: 'panel' | 'header';
  onWidthChange(width: number): void;
  onWidthReset?(): void;
  onRequestClose(): void;
  onActivateTab(tabId: string): void;
  onCloseTab(tabId: string): void;
  /** G5 右键菜单批量关闭（2026-08-27 补批）：透传 strip；shell 层跳过 side-chat。 */
  onCloseOtherTabs?(tabId: string): void;
  onCloseTabsToRight?(tabId: string): void;
  /** Codex 双击重命名（契约 V10）：父级未接线时 strip 双击不进编辑（不假绑定）。 */
  onRenameTab?(tabId: string, title: string): void;
  onSelectTerminal(terminalId: string): void;
  onCloseTerminal(terminalId: string): void;
  onOpenPreview(target: string, options?: { origin?: 'tab-nav' }): Promise<void>;
  /** Re-resolve an already-open preview in place (watch-driven live reload). */
  onReloadPreview?: (target: string) => Promise<void>;
  /** Codex「+」/ 空态页动作：打开一个新侧边 tab（'preview' = 空浏览器 tab）。 */
  onOpenNewTab?: (kind: OriaCoreSidePanelAddKind) => void;
  /** 空态页推荐 artifacts 点击 → 打开 artifact 预览 tab。 */
  onOpenArtifact?: (artifactId: string) => void;
  /** F2 错误兜底：面板内容渲染异常上报（host 侧 reportError）。 */
  onPanelError?: (error: Error) => void;
  /** Agent run events for the Changes tab diff/review display. */
  runEvents?: AgentRunEvent[];
  /** Turn outcomes — drives the Files tab's collapsible session files group. */
  turnOutcomeIndex?: TurnOutcomeIndex | null;
  /** Current model provider/model for the Context tab's active-model summary. */
  modelProvider?: string;
  modelName?: string;
  /** Persist explorer tab selection state (ContextTab / TimelineTab onSelectionChange). */
  onUpdateTabState?: (tabId: string, state: Record<string, unknown>) => void;
  /** Plan steps extracted from the latest assistant message. */
  planSteps?: import('../../../entities/run').PlanStep[];
  onSubmitPlanPrompt?: (prompt: string) => Promise<void>;
  /** Side chat state from useSideChat hook (replaces local echo stub). */
  sideChatState?: {
    messages: Array<{ id: string; role: 'user' | 'assistant'; content: string; timestamp: Date }>;
    input: string;
    isResponding: boolean;
    streamingText: string;
    error?: string;
    setInput(value: string): void;
    send(): void;
    clear(): void;
  };
  /** Browser evidence callback — sends screenshot/annotation/URL to chat. */
  onBrowserEvidence?(summary: string, attachmentPaths?: string[], thumbnailUrl?: string): void;
  onSendToAI?(summary: string): void;
  onChangesCountChange?(count: number): void;
}

export function selectOriaCoreWorkspaceFile(
  path: string,
  onOpenPreview: (target: string) => Promise<void>
) {
  return onOpenPreview(path);
}

export function closeOriaCoreWorkspaceTerminal(
  terminalId: string,
  agentTerminalIds: readonly string[],
  closeAgentTerminal: (terminalId: string) => void,
  killInteractiveTerminal: (terminalId: string) => unknown
): void {
  if (agentTerminalIds.includes(terminalId)) {
    closeAgentTerminal(terminalId);
    return;
  }
  void killInteractiveTerminal(terminalId);
}

// F2 错误兜底（R1 逐字：appShell.tabPanelRenderError.title/.retry；
// zh=en 值均从 Codex bundle 抽出——zh-CN-BQr_ouOR.js 与 app-initial defaultMessage）
const tabPanelRenderErrorCopy = {
  zh: { title: '标签页内容无法显示', retry: '重试' },
  en: { title: "Tab content couldn't render", retry: 'Try again' },
} as const;

function TabPanelRenderErrorFallback({
  language,
  onRetry,
}: {
  language: 'zh' | 'en';
  onRetry(): void;
}) {
  const copy = tabPanelRenderErrorCopy[language];
  return (
    <div
      data-app-shell-tab-panel-render-error="true"
      className="flex h-full min-h-0 flex-col items-center justify-center gap-3 px-5 text-center"
    >
      <p className="text-xs leading-5 text-text-500">{copy.title}</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-md bg-control px-3 py-1.5 text-xs font-medium text-text-200 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
      >
        {copy.retry}
      </button>
    </div>
  );
}

export class OriaCorePreviewBoundsGate {
  private generation = 0;
  private readyGeneration: number | null = null;
  private visible = false;

  constructor(
    private readonly hide: () => void,
    private readonly show: () => void
  ) {}

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) {
      this.hide();
    } else if (this.readyGeneration === this.generation) {
      this.show();
    }
  }

  beginOpen(): number {
    this.generation += 1;
    this.readyGeneration = null;
    this.hide();
    return this.generation;
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation;
  }

  markReady(generation: number): void {
    if (!this.isCurrent(generation)) return;
    this.readyGeneration = generation;
    if (this.visible) this.show();
  }

  fail(generation: number): void {
    if (!this.isCurrent(generation)) return;
    this.readyGeneration = null;
    this.hide();
  }

  reportBounds(): void {
    if (this.visible && this.readyGeneration === this.generation) this.show();
  }

  invalidate(generation: number): void {
    if (!this.isCurrent(generation)) return;
    this.generation += 1;
    this.readyGeneration = null;
    this.hide();
  }
}

export async function openOriaCoreUrlPreview(
  api: {
    open(input: { scopeId: string; url: string }): Promise<{ ok: boolean; error?: string }>;
  },
  scopeId: string,
  url: string,
  reportBounds: () => void,
  setError: (message: string | null) => void
): Promise<boolean> {
  try {
    const result = await api.open({ scopeId, url });
    if (!result.ok) {
      console.error('[OriaCoreBrowser] api.open failed:', result.error);
      setError(result.error || 'Failed to open preview.');
      return false;
    }
    setError(null);
    reportBounds();
    return true;
  } catch (cause) {
    console.error('[OriaCoreBrowser] api.open exception:', cause);
    setError(cause instanceof Error ? cause.message : String(cause));
    return false;
  }
}

function EmptyPreview({ language }: { language: 'zh' | 'en' }) {
  return (
    <div className="flex h-full items-center justify-center px-5 text-center text-xs text-text-500">
      {tLang(language, 'oriaCore.noPreview')}
    </div>
  );
}

const EMPTY_TERMINAL_SESSIONS: UseTerminalSessionsReturn = {
  sessions: [],
  activeSessionId: '',
  setActiveSessionId: () => undefined,
  createSession: () => '',
  renameSession: async () => false,
  startSession: async () => undefined,
  killSession: async () => undefined,
  activeSession: undefined,
};

const LAUNCHER_PR_CACHE_MS = 60_000;
const LAUNCHER_PR_CACHE_SIZE = 40;
const EMPTY_PULL_REQUESTS: NewTabPullRequest[] = [];
type LauncherPrCache = Map<string, { request: Promise<NewTabPullRequest[]>; expiresAt: number }>;
const launcherPrCaches = new WeakMap<
  NonNullable<Window['electronAPI']['gitPanel']>,
  LauncherPrCache
>();

function githubRepository(remote: string | null): string | undefined {
  const match =
    /^(?:git@github\.com:|(?:https?|ssh):\/\/(?:[^@/]+@)?github\.com\/)([\w.-]+\/[\w.-]+)\/?$/i.exec(
      remote?.trim() ?? ''
    );
  return match?.[1].replace(/\.git$/i, '');
}

async function readLauncherPullRequests(
  git: NonNullable<Window['electronAPI']['gitPanel']>,
  sessionId: string,
  summary?: Pick<Awaited<ReturnType<typeof git.getSummary>>, 'isRepository' | 'originUrl'>
) {
  if (!summary?.isRepository) return { rows: EMPTY_PULL_REQUESTS, ready: true };
  const listed = await git.prList?.({ sessionId }).catch(() => undefined);
  const rows = new Map<string, NewTabPullRequest>();
  const add = (prs: NewTabPullRequest[]) => {
    for (const pr of prs) {
      if (!pr.state || pr.state.toUpperCase() === 'OPEN') {
        rows.set(pr.url || String(pr.number), pr);
      }
    }
  };
  add(listed?.prs ?? []);
  if (rows.size || !git.prInbox) return { rows: [...rows.values()], ready: listed?.ghReady };

  const repo = githubRepository(summary.originUrl);
  if (!repo) return { rows: [...rows.values()], ready: listed?.ghReady };

  // The inbox search results omit the personal inbox qualifiers and include every PR in the repo.
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await git.prInbox({
      sessionId,
      view: 'all',
      state: 'OPEN',
      repo,
      query: 'is:open',
      ...(cursor ? { after: { results: cursor } } : {}),
    });
    const sections = page.sections ?? {};
    add(sections.results ?? Object.values(sections).flat());
    if (page.status !== 'ready' && page.status !== 'partial') {
      return { rows: [...rows.values()], ready: false };
    }
    const info = page.pageInfo?.results;
    cursor = info?.hasNextPage ? (info.endCursor ?? undefined) : undefined;
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
  } while (cursor);
  return { rows: [...rows.values()], ready: true };
}

function useLauncherPullRequests(sessionId: string, cwd: string | null, visible: boolean) {
  const [loaded, setLoaded] = useState<{
    sessionId: string;
    cwd: string | null;
    rows: NewTabPullRequest[];
  }>();
  useEffect(() => {
    const git = window.electronAPI?.gitPanel;
    if (!visible || !sessionId || !git?.getSummary || (!git.prList && !git.prInbox)) return;
    const cache: LauncherPrCache = launcherPrCaches.get(git) ?? new Map();
    launcherPrCaches.set(git, cache);
    let currentRead = 0;
    const refresh = async () => {
      const read = ++currentRead;
      try {
        const [summary, revision] = await Promise.all([
          git.getSummary({ sessionId }).catch(() => ({ isRepository: false, originUrl: null })),
          git.revParse?.({ sessionId }).catch(() => null),
        ]);
        if (read !== currentRead) return;
        const key = JSON.stringify([
          sessionId,
          cwd,
          summary.isRepository,
          summary.originUrl,
          revision,
        ]);
        let entry = cache.get(key);
        if (!entry || entry.expiresAt <= Date.now()) {
          const request = readLauncherPullRequests(git, sessionId, summary).then(
            (result) => {
              if (!result.ready && cache.get(key)?.request === request) cache.delete(key);
              return result.rows;
            },
            (error: unknown) => {
              if (cache.get(key)?.request === request) cache.delete(key);
              throw error;
            }
          );
          entry = { request, expiresAt: Date.now() + LAUNCHER_PR_CACHE_MS };
          if (revision) {
            cache.delete(key);
            cache.set(key, entry);
            if (cache.size > LAUNCHER_PR_CACHE_SIZE) {
              const oldest = cache.keys().next().value;
              if (oldest !== undefined) cache.delete(oldest);
            }
          }
        }
        const rows = await entry.request;
        if (read === currentRead) setLoaded({ sessionId, cwd, rows });
      } catch {
        if (read === currentRead) setLoaded({ sessionId, cwd, rows: EMPTY_PULL_REQUESTS });
      }
    };
    void refresh();
    const unsubscribe = oriaCoreInvalidationBus.subscribe(['workspace'], () => void refresh());
    return () => {
      currentRead++;
      unsubscribe();
    };
  }, [sessionId, cwd, visible]);

  return loaded?.sessionId === sessionId && loaded.cwd === cwd ? loaded.rows : EMPTY_PULL_REQUESTS;
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function firstText(...values: unknown[]): string | undefined {
  return values.find(
    (value): value is string => typeof value === 'string' && Boolean(value.trim())
  );
}

function launcherFileKind(path: string, kind?: string): string {
  const detected = previewKindForPath(path);
  return detected === 'unsupported' ? (kind ?? 'file') : detected;
}

function launcherWrittenPaths(event: AgentRunEvent): string[] {
  const toolName = event.toolName ?? event.title;
  const result = fields(event.result);
  if (
    result.error ||
    result.success === false ||
    result.is_error === true ||
    result.status === 'failed' ||
    result.status === 'error'
  )
    return [];
  const artifact = inferOriaCoreToolArtifact({
    id: event.id,
    name: toolName,
    args: event.input,
    result: event.result,
    status: 'complete',
    order: 0,
    receivedAt: Number(event.timestamp),
    payload: {},
  });
  const paths = artifact?.targets?.map((target) => target.value) ?? [];
  if (
    /^(?:(?:write|edit|create|save)_file|(?:create|write|save|export)_artifact|artifact_create)$/i.test(
      toolName
    )
  ) {
    for (const source of [event.input ?? {}, result]) {
      for (const key of [
        'path',
        'file',
        'filepath',
        'file_path',
        'output',
        'output_path',
        'artifact_path',
      ]) {
        const path = firstText(source[key])?.trim();
        if (path && !/[\r\n\0]/.test(path)) paths.push(path);
      }
    }
  }
  return paths;
}

interface LauncherSubagentDetail {
  role?: string;
  objective?: string;
  summary?: string;
  output?: string;
  startedAt?: Date;
  completedAt?: Date;
}

function detailDate(value: unknown): Date | undefined {
  if (!(value instanceof Date) && typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function subagentDetail(input: Record<string, unknown>): LauncherSubagentDetail {
  const formattedInput =
    input.input && typeof input.input === 'object' ? safeStringify(input.input) : input.input;
  const result =
    input.result && typeof input.result === 'object' ? safeStringify(input.result) : input.result;
  return {
    role: firstText(input.role, input.name),
    objective: firstText(
      input.goal,
      input.objective,
      input.prompt,
      input.input_summary,
      formattedInput
    ),
    summary: firstText(input.summary),
    output: firstText(input.output, result, input.output_tail),
    startedAt: detailDate(input.startedAt ?? input.started_at),
    completedAt: detailDate(input.completedAt ?? input.completed_at),
  };
}

function mergeSubagentDetail(
  previous: LauncherSubagentDetail | undefined,
  next: LauncherSubagentDetail
): LauncherSubagentDetail {
  return {
    role: next.role ?? previous?.role,
    objective: next.objective ?? previous?.objective,
    summary: next.summary ?? previous?.summary,
    output: next.output ?? previous?.output,
    startedAt:
      next.startedAt && previous?.startedAt
        ? new Date(Math.min(+next.startedAt, +previous.startedAt))
        : (next.startedAt ?? previous?.startedAt),
    completedAt:
      next.completedAt && previous?.completedAt
        ? new Date(Math.max(+next.completedAt, +previous.completedAt))
        : (next.completedAt ?? previous?.completedAt),
  };
}

function useLauncherSubagents(
  sessionId: string,
  language: 'zh' | 'en',
  runEvents: AgentRunEvent[]
) {
  const [native, setNative] = useState<{
    sessionId: string;
    activity: OriaCoreSubagentActivityProjection;
    details: Map<string, LauncherSubagentDetail>;
  }>();
  useEffect(() => {
    setNative({
      sessionId,
      activity: loadSubagentSnapshot(sessionId) ?? emptyOriaCoreSubagentActivityProjection(),
      details: new Map(),
    });
    return window.electronAPI?.oriaCore?.onEvent?.((event) => {
      if (event.session_id !== sessionId || !event.type.startsWith('subagent.')) return;
      const payload = fields(event.payload);
      const id = oriaCoreSubagentActivityId(payload);
      if (!id) return;
      setNative((current) => {
        if (current?.sessionId !== sessionId) return current;
        const details = new Map(current.details);
        const detail = subagentDetail(payload);
        if (event.type === 'subagent.start') detail.startedAt ??= new Date(event.receivedAt);
        if (event.type === 'subagent.complete') detail.completedAt ??= new Date(event.receivedAt);
        details.set(id, mergeSubagentDetail(details.get(id), detail));
        return {
          sessionId,
          activity: projectOriaCoreSubagentActivity(current.activity, event),
          details,
        };
      });
    });
  }, [sessionId]);

  return useMemo(() => {
    const merged = new Map<
      string,
      {
        detail: LauncherSubagentDetail;
        title?: string;
        event?: AgentRunEvent;
        status: NewTabSubagent['status'];
      }
    >();
    const add = (
      id: string,
      status: NewTabSubagent['status'],
      detail: LauncherSubagentDetail,
      title?: string,
      event?: AgentRunEvent
    ) => {
      const previous = merged.get(id);
      const updatesStatus =
        !previous ||
        (status !== 'running' &&
          (!previous.detail.completedAt ||
            (detail.completedAt && +detail.completedAt >= +previous.detail.completedAt)));
      merged.set(id, {
        detail: mergeSubagentDetail(previous?.detail, detail),
        title: previous?.title || title,
        event: updatesStatus ? (event ?? previous?.event) : previous?.event,
        status: updatesStatus ? status : previous.status,
      });
    };

    const otherEvents = runEvents.filter((event) => {
      if (event.sessionId !== sessionId || !/^subagent(?:\.|$)/.test(event.kind)) return true;
      const input = event.input ?? {};
      const id =
        firstText(input.subagent_id, input.child_session_id) ||
        (Number.isInteger(input.task_index) ? oriaCoreSubagentActivityId(input) : event.stepId) ||
        oriaCoreSubagentActivityId(input) ||
        event.id;
      const status =
        event.status === 'error' ||
        event.executionStatus === 'failed' ||
        event.executionStatus === 'interrupted'
          ? 'failed'
          : event.status === 'complete'
            ? 'completed'
            : 'running';
      const detail = subagentDetail(input);
      detail.summary = firstText(event.summary, detail.summary);
      detail.output = firstText(event.result, event.error, detail.output, event.detail);
      if (status === 'running') detail.startedAt ??= detailDate(event.timestamp);
      else detail.completedAt ??= detailDate(event.timestamp);
      add(id, status, detail, event.title, event);
      return false;
    });

    if (native?.sessionId === sessionId) {
      const docs = [
        ...native.activity.groups.flatMap((group) => group.items),
        ...native.activity.open,
      ];
      for (const agent of new Map(docs.map((doc) => [doc.id, doc])).values()) {
        const live = native.details.get(agent.id);
        const status =
          agent.status === 'active' || agent.status === 'updated'
            ? 'running'
            : agent.status === 'done'
              ? 'completed'
              : 'failed';
        const detail = mergeSubagentDetail(
          {
            role: agent.displayName !== agent.objective ? agent.displayName : undefined,
            objective: agent.objective,
            summary: agent.result,
            startedAt: detailDate(agent.startedAt),
            completedAt: detailDate(agent.completedAt),
          },
          live ?? {}
        );
        add(agent.id, status, detail, agent.displayName);
      }
    }

    const agents = new Map<string, NewTabSubagent & { event: AgentRunEvent }>();
    const details = new Map<string, LauncherSubagentDetail>();
    for (const [id, { status, detail, title, event }] of merged) {
      const label =
        detail.objective ||
        title ||
        detail.role ||
        (language === 'zh' ? '子智能体任务' : 'Subagent task');
      const item: AgentRunEvent = {
        ...event,
        id: `subagent:${id}`,
        // Keep the selection stable when newer sources hydrate this row.
        turnItem: { type: 'tool', ...event?.turnItem, itemId: `subagent:${id}` },
        sessionId,
        kind: 'subagent',
        title: label,
        status: status === 'failed' ? 'error' : status === 'completed' ? 'complete' : 'running',
        summary: detail.summary,
        detail: detail.output,
        timestamp: detail.completedAt ?? detail.startedAt ?? new Date(0),
      };
      agents.set(id, { id, title: label, status, event: item });
      details.set(timelineEventKey(item), detail);
      otherEvents.push(item);
    }
    return { agents, details, events: otherEvents };
  }, [sessionId, language, runEvents, native]);
}

type LauncherProcess = Partial<Pick<NewTabBackgroundTask, 'title' | 'status'>>;

function launcherProcessReceipts(messages: readonly { role: string; content: unknown }[]) {
  const processes = new Map<string, LauncherProcess>();
  for (const message of messages) {
    if (message.role !== 'user') continue;
    const parts = Array.isArray(message.content) ? message.content : [message.content];
    const text = parts.map((part) => firstText(part, fields(part).text) ?? '').join('\n');
    for (const match of text.matchAll(
      /^\s*\[IMPORTANT:\s*Background process (\S+) (completed|exited|terminated|marked lost|failed to start)\b([^\r\n]*)(?:\r?\n(?:(?:Started by subagent |Handed off to you )[^\r\n]*\r?\n)?Command: ([^\r\n]+))?/gim
    )) {
      const [, id, reason, receipt, title] = match;
      const exitCode = /exit code (-?\d+)/i.exec(receipt)?.[1];
      const failed =
        (exitCode !== undefined && Number(exitCode) !== 0) ||
        /failed|error/i.test(receipt) ||
        /^(?:terminated|marked lost|failed to start)$/i.test(reason);
      processes.set(id, {
        title: title?.trim() || processes.get(id)?.title,
        status: failed ? 'failed' : 'completed',
      });
    }
    if (/^\s*\[IMPORTANT: \d+ background processes completed\b/i.test(text)) {
      for (const [, id, exitCode, reason] of text.matchAll(
        /^- (\S+): exit_code=(-?\d+|None), reason=(\w+)$/gm
      )) {
        processes.set(id, {
          ...processes.get(id),
          status:
            (exitCode === '0' || exitCode === 'None') && reason === 'exited'
              ? 'completed'
              : 'failed',
        });
      }
    }
  }
  return processes;
}

function useLauncherProcessReceipts(sessionId: string, visible: boolean) {
  const [history, setHistory] = useState<{
    sessionId: string;
    processes: Map<string, LauncherProcess>;
  }>();
  useEffect(() => {
    const getHistoryWindow = window.electronAPI?.oriaCore?.getHistoryWindow;
    if (!visible || !getHistoryWindow) return;
    let currentRead = 0;
    const refresh = async () => {
      const read = ++currentRead;
      try {
        const { messages } = await getHistoryWindow({ sessionId });
        if (read !== currentRead) return;
        const processes = launcherProcessReceipts(messages);
        setHistory((previous) => ({
          sessionId,
          processes:
            previous?.sessionId === sessionId
              ? new Map([...previous.processes, ...processes])
              : processes,
        }));
      } catch {
        // Terminal output is still available while history is unavailable.
      }
    };
    void refresh();
    const unsubscribe = oriaCoreInvalidationBus.subscribe(['workspace'], () => void refresh());
    return () => {
      currentRead++;
      unsubscribe();
    };
  }, [sessionId, visible]);
  return history?.sessionId === sessionId ? history.processes : undefined;
}

function launcherToolProcesses(sessionId: string, events: AgentRunEvent[]) {
  const processes = new Map<string, LauncherProcess>();
  for (const event of events) {
    if (event.sessionId !== sessionId || event.status === 'running') continue;
    const toolName = event.toolName ?? event.title;
    if (!/^(?:terminal|process|process_manage)$/.test(toolName)) continue;
    const result = fields(event.result);
    const id = firstText(result.session_id, result.process_id);
    if (!id) continue;
    const previous = processes.get(id);
    const title = firstText(result.command, event.input?.command, result.label, previous?.title);
    const status = firstText(result.status)?.toLowerCase();
    const failed =
      /^(?:failed|error|terminated|lost)$/.test(status ?? '') ||
      (typeof result.exit_code === 'number' && result.exit_code !== 0);
    const finished =
      /^(?:completed|done|exited|finished)$/.test(status ?? '') ||
      (toolName !== 'terminal' && typeof result.exit_code === 'number');
    processes.set(id, {
      title,
      status: failed ? 'failed' : finished ? 'completed' : previous?.status,
    });
  }
  return processes;
}

export function OriaCoreDesktopWorkspace({
  sessionId,
  sessionOwnershipPending = false,
  sessionTitle,
  cwd,
  language,
  state,
  tabs,
  dirtyFileTabIds,
  activeTabId,
  width,
  minWidth,
  maxWidth,
  closeThreshold,
  isFullWidth,
  bindingError,
  surfaceError,
  workspaceAvailable = true,
  projectAvailable = workspaceAvailable,
  workspaceReady = true,
  workspaceVisible = true,
  stripPlacement = 'panel',
  onWidthChange,
  onWidthReset,
  onRequestClose,
  onActivateTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onRenameTab,
  onSelectTerminal,
  onCloseTerminal,
  onOpenPreview,
  onReloadPreview,
  onOpenNewTab = () => undefined,
  onOpenArtifact = () => undefined,
  onPanelError,
  terminalSessions = EMPTY_TERMINAL_SESSIONS,
  runEvents = [],
  turnOutcomeIndex = null,
  modelProvider,
  modelName,
  onUpdateTabState,
  planSteps = [],
  onSubmitPlanPrompt,
  sideChatState: sideChatProp,
  onSendToAI,
  onChangesCountChange,
  onBrowserEvidence,
}: OriaCoreDesktopWorkspaceProps) {
  const resize = useEdgeResize({
    edge: 'left',
    currentSize: width,
    defaultSize: ORIA_CORE_RIGHT_PANEL_DEFAULT_WIDTH,
    minSize: minWidth,
    maxSize: maxWidth,
    closeThreshold,
    onSizeChange: onWidthChange,
    onRequestClose,
  });
  // 「+」菜单受控态：开合 + 外部点击/Esc 关闭（关键路径在 strip 内部，见
  // OriaCoreWorkspaceTabStrip 的 useOriaCoreWorkspaceAddMenu 注释）。mac 展开态头行形态
  // 由 OriaCoreChatShell 持另一份（stripPlacement='header' 时本份永不打开）。
  const addMenu = useOriaCoreWorkspaceAddMenu();
  const project = useMemo<ProjectItem | undefined>(() => {
    if (!cwd || !projectAvailable) return undefined;
    const now = new Date();
    return {
      id: `oria-core-project:${sessionId}`,
      name: cwd.split(/[\\/]/).filter(Boolean).pop() || cwd,
      rootPath: cwd,
      description: '',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    };
  }, [cwd, projectAvailable, sessionId]);
  // 渲染取数以 topology 激活 tab 为准（2026-08-27 勘误 #6）：旧实现用 reducer
  // activePreviewId + at(-1) 兜底，与 strip 激活 tab 脱节 —— 新建空浏览器 tab 会
  // 继承上一个 url 的 payload（「点 + 却带着上次的地址」根因）。reducer 的
  // activePreviewId 仍由 preview.open/close 维护，供 agent 读页（readWorkspacePreview）。
  const selectedPreview = activeTabId
    ? state.previewTabs.find((tab) => tab.id === activeTabId)
    : undefined;
  const onReloadPreviewRef = useRef(onReloadPreview);
  useEffect(() => {
    onReloadPreviewRef.current = onReloadPreview;
  }, [onReloadPreview]);
  const selectedFilePath =
    selectedPreview?.target.kind === 'file' ? selectedPreview.target.path : null;
  const selectedFileSource =
    selectedPreview?.target.kind === 'file' ? selectedPreview.target.source : null;
  const browserPromotion = useRef<symbol | null>(null);
  useLayoutEffect(
    () => () => {
      browserPromotion.current = null;
    },
    [sessionId, activeTabId, selectedFilePath, workspaceAvailable]
  );
  const resolveBrowserPreview =
    workspaceAvailable && typeof window !== 'undefined'
      ? window.electronAPI?.oriaCore?.resolvePreviewTarget
      : undefined;
  async function promoteLocalHtml(filePath: string) {
    if (!resolveBrowserPreview || browserPromotion.current) return;
    const intent = Symbol();
    browserPromotion.current = intent;
    try {
      const resolved = await resolveBrowserPreview({
        sessionId,
        target: filePath,
        preferBrowser: true,
      });
      if (browserPromotion.current !== intent) return;
      if (resolved?.kind !== 'url') throw new Error('Preview URL unavailable');
      await onOpenPreview(resolved.url);
    } catch (error) {
      // Distinguish "file moved / path gone" from a permission or transient
      // failure so the notice reads as an actionable next step instead of a
      // dead end. The built-in browser itself stays the return entry point.
      const message = error instanceof Error ? error.message : String(error);
      const moved = /ENOENT|no such file|not found|missing/i.test(message);
      const denied = /permission|owner|authori[sz]|denied|no longer|boundary|权限/i.test(message);
      if (browserPromotion.current === intent) {
        onPanelError?.(
          new Error(
            language === 'zh'
              ? moved
                ? '文件已移动或路径失效，项目预览不可用。请从文件树重新打开文件。'
                : denied
                  ? '项目访问权限已失效。请回到原对话重新选择文件。'
                  : '无法在内置浏览器打开此文件。'
              : moved
                ? 'The file was moved or its path is gone, so the project preview is unavailable. Reopen it from the file tree.'
                : denied
                  ? 'Project access expired. Select this file again in its original conversation.'
                  : 'Could not open this file in the built-in browser.'
          )
        );
      }
    } finally {
      if (browserPromotion.current === intent) browserPromotion.current = null;
    }
  }
  const reloadSelectedFilePreview = useCallback(() => {
    if (selectedFileSource) void onReloadPreviewRef.current?.(selectedFileSource);
  }, [selectedFileSource]);

  const [devServer, setDevServer] = useState<{ conversationId: string; url: string } | null>(null);
  const devServerUrl = devServer?.conversationId === sessionId ? devServer.url : null;
  const terminalSources = useRef({
    sessions: terminalSessions.sessions,
    agentTerminals: state.agentTerminals,
  });
  terminalSources.current = {
    sessions: terminalSessions.sessions,
    agentTerminals: state.agentTerminals,
  };
  useEffect(() => {
    const terminal = window.electronAPI?.terminal as Partial<TerminalWorkspaceApi> | undefined;
    const unsubscribe = terminal?.onDevServerDetected?.((event) => {
      const { sessions, agentTerminals } = terminalSources.current;
      const belongsToWorkspace =
        sessions.some((terminal) => terminal.electronSessionId === event.sessionId) ||
        agentTerminals.some((terminal) => terminal.processId === event.sessionId);
      if (belongsToWorkspace && isHttpOrHttpsUrl(event.url)) {
        setDevServer({ conversationId: sessionId, url: event.url });
      }
    });
    return () => unsubscribe?.();
  }, [sessionId]);

  // Browser tab: track current URL per tab for external open and reload key for forced reload.
  const [browserTabUrls, setBrowserTabUrls] = useState<Map<string, string>>(new Map());
  const [browserReloadKey, setBrowserReloadKey] = useState(0);

  // 精确解析，无 [0] 兜底（2026-08-27 双轨扫描 F3，Codex 引擎语义 = find+null 合法，
  // 0-tab/悬挂 id 走 !activeTab 空态分支，不得静默换 tab）。
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const activeKind = activeTab?.kind ?? null;
  const isLauncher = tabs.length === 0 || activeKind === ('new-tab' as string) || !activeTab;
  const pullRequests = useLauncherPullRequests(
    sessionId,
    cwd,
    isLauncher && workspaceVisible && workspaceReady
  );
  const isBrowserPanel =
    activeKind === 'preview' &&
    !surfaceError &&
    activeTab?.id !== ORIA_CORE_FILE_PREVIEW_TAB_ID &&
    (selectedPreview
      ? selectedPreview.target.kind === 'url'
      : oriaCoreWorkspaceLauncherKind(activeTab) === 'browser');
  // 「+」菜单选中态（batch-3）：当前面板 kind 命中动作项 → 深色高亮底（bg-control）。
  const addSelectedKind: OriaCoreSidePanelAddKind | undefined =
    activeKind === 'plan' || activeKind === 'ssh'
      ? activeKind
      : oriaCoreWorkspaceLauncherKind(activeTab);
  // Changes/评审：把 changes tab 的文件选择 + diff 预览接到 Oria Core 运行时变化接口。
  // readWorkspaceChanges → 合成 diff run events（填充 changedFiles 列表）；
  // readWorkspaceFileDiff → 选中文件后写入共享 change-review store（渲染 diff 预览）。
  const {
    selectedChangeFile,
    handleSelectChangeFile,
    oriaCoreDiffEvents,
    changedFileCount,
    changesRead,
    refreshChanges,
    discardChangeFile,
  } = useOriaCoreDesktopChanges(
    sessionId,
    activeKind === 'changes',
    runEvents,
    sessionOwnershipPending
  );
  // 空态新标签页信号（对齐 Legacy WorkspaceHome）：动作行 badge/状态、检测到的网址、
  // 「建议」块。数据源包括改动、会话预览和开发服务器、终端会话。
  const newTabSignals = useOriaCoreNewTabSignals({
    sessionId,
    changedFileCount,
    language,
    runEvents,
    terminalSessions,
    agentTerminals: state.agentTerminals,
    previewTabs: state.previewTabs,
    devServerUrl,
  });
  useEffect(() => {
    onChangesCountChange?.(changedFileCount);
  }, [changedFileCount, onChangesCountChange]);
  // 把 Oria Core 合成 diff 事件并入 runEvents：ChangesTab 只消费 kind==='diff' 的事件，
  // 其余事件（tool/approval/...）对其不可见，故合并只影响 changes 视图。
  const changesRunEvents = useMemo(
    () => (oriaCoreDiffEvents.length > 0 ? [...runEvents, ...oriaCoreDiffEvents] : runEvents),
    [oriaCoreDiffEvents, runEvents]
  );
  // Context / Timeline explorer 视图（共享 Codex 的 build* 构造器）：Oria Core 侧仅有
  // runEvents（activity 事件）+ 可选 thread snapshot；无 contextPack/tokenUsage 等
  // 字段时 buildContextView 返回 undefined → ContextTab 渲染「无上下文快照」占位。
  const threadSnapshot = useThreadRuntimeSnapshot(sessionId);
  const contextView = useMemo(
    () => buildContextView(runEvents, threadSnapshot),
    [runEvents, threadSnapshot]
  );
  const configuredModelContext = useActiveModelContext(modelProvider, modelName);
  const activeModelContext = resolveCurrentModelContext(configuredModelContext, threadSnapshot);
  const {
    agents,
    details: subagentDetails,
    events: timelineEvents,
  } = useLauncherSubagents(sessionId, language, runEvents);
  const timelineView = useMemo(() => buildTimelineView(timelineEvents), [timelineEvents]);
  const explorerReadState = useMemo(() => ({ status: 'ready' as const }), []);
  // Codex「+」可见性与空态页（ta/Bi）：0 侧 tab → 隐藏 +，空态内容 = 新标签页
  // （方案 B：无 chat tab，0-tab 即 Codex 空态）。
  const showAddButton = tabs.length > 0;
  const addMenuItems = useMemo(() => sidePanelAddItems(language), [language]);
  const newTabItems = useMemo(() => newTabLauncherItems(language), [language]);
  const sessionArtifacts = useArtifactsForSession(sessionId);
  const suggestedArtifacts = useMemo(
    () =>
      [...sessionArtifacts]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 4)
        .map((record) => ({
          id: record.id,
          title: record.title || record.slug,
          cueKind: 'artifact' as const,
          artifactKind: record.kind,
        })),
    [sessionArtifacts]
  );
  const launcherArtifacts = useMemo(() => {
    const rows = new Map<string, NewTabArtifact & { target?: string; artifactId?: string }>();
    const outcomeIds = new Set<string>();
    const addTarget = (value: string, title?: string, kind?: string, subtitle?: string) => {
      const target = value.trim();
      if (!target) return;
      const identity = isHttpOrHttpsUrl(target)
        ? new URL(target).href
        : artifactPathIdentity(target, cwd);
      const id = `output:${identity}`;
      if (rows.has(id)) return;
      rows.set(id, {
        id,
        title: title?.trim() || target.replaceAll('\\', '/').split('/').at(-1) || target,
        subtitle,
        kind: launcherFileKind(target, kind),
        target,
      });
    };
    for (const record of [...sessionArtifacts].sort((a, b) => b.updatedAt - a.updatedAt)) {
      rows.set(record.id, {
        id: record.id,
        title: record.title || record.slug,
        kind: record.kind === 'code' && record.language ? record.language : record.kind,
        artifactId: record.id,
      });
    }
    for (const outcome of [...(turnOutcomeIndex?.all ?? [])].reverse()) {
      if (outcome.sessionId !== sessionId) continue;
      for (const output of outcome.outputs) {
        if (output.kind === 'terminal' || outcomeIds.has(output.id)) continue;
        outcomeIds.add(output.id);
        if (output.source === 'registry') {
          const id = output.value || output.id;
          if (!rows.has(id))
            rows.set(id, { id, title: output.title, kind: output.kind, artifactId: id });
        } else if (!rows.has(output.id) && !rows.has(output.value)) {
          addTarget(output.value, output.title, output.kind, output.summary);
        }
      }
    }
    for (const file of state.sessionFiles ?? []) {
      if (typeof file === 'string') addTarget(file);
      else addTarget(file.path, file.title);
    }
    const preview = state.previewTarget;
    if (typeof preview === 'string') addTarget(preview);
    else if (preview?.kind === 'file' && !preview.virtual) addTarget(preview.path, preview.label);

    for (const event of runEvents) {
      if (event.sessionId !== sessionId || event.status !== 'complete') continue;
      const item = event.turnItem;
      const targets = [
        item?.target,
        ...(item?.targets ?? []),
        ...(item?.artifacts ?? []).map(({ target }) => target),
      ];
      for (const target of targets) {
        if (
          target &&
          (target.type === 'file' || target.type === 'url' || target.type === 'preview')
        ) {
          addTarget(target.value, target.title, target.type);
        }
      }
      for (const path of launcherWrittenPaths(event)) addTarget(path);
    }
    return rows;
  }, [
    cwd,
    runEvents,
    sessionArtifacts,
    sessionId,
    state.previewTarget,
    state.sessionFiles,
    turnOutcomeIndex,
  ]);

  const processReceipts = useLauncherProcessReceipts(
    sessionId,
    isLauncher && workspaceVisible && state.agentTerminals.length > 0
  );
  const toolProcesses = useMemo(
    () => launcherToolProcesses(sessionId, runEvents),
    [sessionId, runEvents]
  );
  const backgroundTasks: NewTabBackgroundTask[] = [
    ...terminalSessions.sessions
      .filter(
        (terminal) =>
          terminal.electronSessionId || terminal.lines.length > 0 || terminal.status !== 'idle'
      )
      .map((terminal, idx): NewTabBackgroundTask => {
        const rawName = terminal.name?.trim() ?? '';
        const isOpaqueId = !rawName || /^ts-\d+(?:-\d+)?$/i.test(rawName);
        const dirLabel = terminal.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
        const fallbackTitle = dirLabel
          ? `${language === 'zh' ? '终端' : 'Terminal'} · ${dirLabel}`
          : `${language === 'zh' ? '终端' : 'Terminal'} ${idx + 1}`;
        return {
          id: terminal.id,
          title: isOpaqueId ? fallbackTitle : rawName,
          status:
            terminal.status === 'running' || terminal.status === 'starting'
              ? 'running'
              : terminal.status === 'error' || terminal.status === 'unavailable'
                ? 'failed'
                : 'completed',
          kind: 'terminal',
        };
      }),
    ...state.agentTerminals.map((terminal, index): NewTabBackgroundTask => {
      const tool = toolProcesses.get(terminal.processId);
      const receipt = processReceipts?.get(terminal.processId);
      return {
        id: `agent:${terminal.processId}`,
        title: (
          tool?.title ||
          receipt?.title ||
          `${language === 'zh' ? '智能体进程' : 'Agent process'} ${index + 1}`
        ).replace(/\s+/g, ' '),
        status: receipt?.status ?? tool?.status ?? 'running',
        kind: 'process',
      };
    }),
  ];
  const activeTask = backgroundTasks.some((task) => task.status === 'running');
  // F2 错误兜底重试：ErrorBoundary 无 reset → key 重建（切 tab 自动重置）。
  const [panelErrorNonce, setPanelErrorNonce] = useState(0);

  // 侧边聊天：由父级 OriaCoreChatShell 通过 useSideChat hook 提供完整后端对接。
  const sideChatState = sideChatProp ?? {
    messages: [],
    input: '',
    isResponding: false,
    streamingText: '',
    error: undefined,
    setInput: () => undefined,
    send: () => undefined,
    clear: () => undefined,
  };
  const sideChatPanelRef = useRef<HTMLDivElement>(null);
  const sideQuestionFocus = useRef<{ sessionId: string; messageId: string } | null>(null);
  useEffect(() => {
    const request = sideQuestionFocus.current;
    if (activeKind !== 'side-chat' || request?.sessionId !== sessionId) return;
    if (!sideChatState.messages.some((message) => message.id === request.messageId)) return;
    const frame = window.requestAnimationFrame(() => {
      const rows = sideChatPanelRef.current?.querySelectorAll<HTMLElement>(
        '[data-side-chat-message-id]'
      );
      const row = Array.from(rows ?? []).find(
        (element) => element.dataset.sideChatMessageId === request.messageId
      );
      row?.scrollIntoView?.({ block: 'start' });
      sideQuestionFocus.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeKind, sessionId, sideChatState.messages]);

  const openLauncherItem = (kind: OriaCoreSidePanelAddKind) => {
    onOpenNewTab(kind);
    if (kind === 'plan') {
      onUpdateTabState?.(
        'plan',
        oriaCoreWorkspaceTopologyUpdate((topology) =>
          ensureOriaCoreWorkspaceSingletonTab(topology, { kind: 'plan' })
        )
      );
    }
  };

  const openPlugins = () =>
    window.dispatchEvent(
      new CustomEvent('oria:open-settings', { detail: { view: 'skills-plugins' } })
    );

  let content: React.ReactNode;
  let panelId: string | undefined;
  if (activeTab) panelId = workspaceTabPanelId('right', activeTab.id);
  if (isLauncher) {
    content = (
      <NewTabPage
        autoFocus={workspaceVisible}
        language={language}
        items={newTabItems}
        suggested={[]}
        emptyMessage={sidePanelNewTabCopy[language].empty}
        onSelect={(item) => openLauncherItem(item.kind)}
        onOpenSuggested={onOpenArtifact}
        launcherMeta={{
          ...newTabSignals.launcherMeta,
          terminal: backgroundTasks.length
            ? {
                badge: String(backgroundTasks.length),
                status: activeTask
                  ? {
                      label: sidePanelNewTabCopy[language].terminalLive,
                      tone: 'success',
                    }
                  : undefined,
              }
            : undefined,
          plan: planSteps.length
            ? {
                badge: `${planSteps.filter((step) => step.completed).length}/${planSteps.length}`,
              }
            : undefined,
        }}
        detectedUrls={newTabSignals.detectedUrls}
        onNavigateUrl={(url) => void onOpenPreview(url)}
        onSearchSubmit={(query) => {
          const value = query.toLowerCase();
          const action = newTabItems.find(
            (item) => item.kind === value || item.title.toLowerCase() === value
          );
          if (action) openLauncherItem(action.kind);
          else if (value === 'plugins' || value === '扩展与插件') openPlugins();
          else if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(query)) {
            void onOpenPreview(`http://${query}`);
          } else if (/^www\.[\w.-]+(?::\d+)?(?:[/?#]|$)/i.test(query)) {
            void onOpenPreview(`https://${query}`);
          } else void onOpenPreview(query);
        }}
        artifacts={[...launcherArtifacts.values()]}
        onOpenArtifact={(id) => {
          const artifact = launcherArtifacts.get(id);
          if (artifact?.target) void onOpenPreview(artifact.target);
          else if (artifact?.artifactId) onOpenArtifact(artifact.artifactId);
        }}
        pullRequests={pullRequests}
        onOpenPullRequest={({ url }) => {
          if (url && isHttpOrHttpsUrl(url)) void onOpenPreview(url);
        }}
        subagents={[...agents.values()]}
        onOpenSubagent={(id) => {
          const event = agents.get(id)?.event;
          if (!event) return;
          onUpdateTabState?.(
            'timeline',
            oriaCoreWorkspaceTopologyUpdate((topology) =>
              ensureOriaCoreWorkspaceSingletonTab(topology, {
                kind: 'timeline',
                state: { selectedEventKey: timelineEventKey(event), focusRequest: Date.now() },
              })
            )
          );
        }}
        sideQuestions={sideChatState.messages.flatMap((message) =>
          message.role === 'user' && message.content.trim()
            ? [{ id: message.id, title: message.content.trim() }]
            : []
        )}
        onOpenSideQuestion={(messageId) => {
          sideQuestionFocus.current = { sessionId, messageId };
          openLauncherItem('side-chat');
        }}
        backgroundTasks={backgroundTasks}
        onOpenBackgroundTask={(id) => {
          focusOriaCoreWorkspaceProcess(id, {
            interactiveTerminalIds: terminalSessions.sessions.map((terminal) => terminal.id),
            agentProcessIds: state.agentTerminals.map((terminal) => terminal.processId),
            selectInteractiveTerminal: terminalSessions.setActiveSessionId,
            selectTerminal: onSelectTerminal,
            openTerminal: () => openLauncherItem('terminal'),
          });
        }}
        onOpenPlugins={openPlugins}
      />
    );
  } else if (activeKind === 'plan') {
    content = (
      <PlanTabPanel
        language={language}
        steps={planSteps}
        dispatchMode="direct"
        onProceed={
          onSubmitPlanPrompt
            ? () =>
                onSubmitPlanPrompt(
                  language === 'zh'
                    ? '方案已批准，请按计划开始执行。'
                    : 'Plan approved. Please proceed with execution.'
                )
            : undefined
        }
        onRequestChanges={onSubmitPlanPrompt}
      />
    );
  } else if (activeKind === 'ssh') {
    content = (
      <div className="h-full min-h-0 overflow-y-auto p-2">
        <SshSettingsSection t={settingsCopy[language]} />
      </div>
    );
  } else if (activeKind === 'side-chat') {
    content = (
      <div ref={sideChatPanelRef} className="flex h-full min-h-0 flex-col">
        <SideChatPanel
          language={language}
          parentTitle={sessionTitle || activeTab?.title || ''}
          selectedProject={project}
          placement="right"
          embedded
          messages={sideChatState.messages}
          input={sideChatState.input}
          isResponding={sideChatState.isResponding}
          streamingText={sideChatState.streamingText}
          error={sideChatState.error}
          onInputChange={sideChatState.setInput}
          onSend={sideChatState.send}
          onClear={sideChatState.clear}
          onClose={() => onCloseTab(activeTabId ?? '')}
        />
      </div>
    );
  } else if (activeKind === 'context') {
    // Codex ContextTab 单例 explorer（对齐 Legend）：展示当前模型上下文 / 权限上下文
    // （Oria Core 侧由 buildContextView 从 runEvents 的 contextPack + thread snapshot 构造；
    // 缺字段时 ContextTab 渲染占位）。
    const explorerState = explorerStateForTab(activeTab);
    content = (
      <ContextTab
        language={language}
        view={contextView}
        activeModelContext={activeModelContext}
        readState={explorerReadState}
        selectedItemId={explorerState.selectedItemId}
        focusRequest={explorerState.focusRequest}
        onSelectionChange={(selectedItemId) =>
          onUpdateTabState?.(activeTab.id, {
            ...(selectedItemId ? { selectedItemId } : {}),
            focusRequest: Date.now(),
          })
        }
      />
    );
  } else if (activeKind === 'timeline') {
    // Codex TimelineTab 单例 explorer（对齐 Legend）：展示 run/step 事件序列（即
    // Oria Core runEvents 的 timeline 投影）。
    const explorerState = explorerStateForTab(activeTab);
    content = (
      <TimelineTab
        language={language}
        view={timelineView}
        subagentDetails={subagentDetails}
        readState={explorerReadState}
        onOpenArtifact={({ kind, value }) => {
          // Only navigate. The session preview resolver authorizes file reads,
          // and a terminal reference must never execute its recorded command.
          if (kind === 'terminal') openLauncherItem('terminal');
          else if (kind === 'review') openLauncherItem('changes');
          else void onOpenPreview(value);
        }}
        selectedEventKey={explorerState.selectedEventKey}
        focusRequest={explorerState.focusRequest}
        onSelectionChange={(selectedEventKey) =>
          onUpdateTabState?.(activeTab.id, {
            ...(selectedEventKey ? { selectedEventKey } : {}),
            focusRequest: Date.now(),
          })
        }
      />
    );
  } else if (activeTab.id === ORIA_CORE_FILE_PREVIEW_TAB_ID) {
    content = (
      <PreviewLauncher
        key={sessionId}
        language={language}
        onOpen={onOpenPreview}
        onShowFiles={() => onOpenNewTab('files')}
      />
    );
  } else if (isBrowserPanel) {
    // 浏览器 tab 统一渲染（2026-08-27 勘误 #5）：无论 id 是空态 'preview' 还是导航后
    // 的 'url:<url>'，都是同一只全功能浏览器（工具栏 + BrowserView + 控制台）。旧实现
    // 把 url payload 分流给无工具栏的 OriaCoreUrlPreviewPane（「工具栏时有时无」根因），
    // 把无 payload 的恢复态 tab 掉进 workspaceAvailable/EmptyPreview 兜底（最近对话
    // 报「无项目工作区」/「暂无预览内容」假象）。浏览器不依赖工作区，置于 gate 之前；
    // 文件由主进程按会话授权，无需绑定项目。表面错误优先于浏览器表面显示。
    content = (
      <OriaCoreBrowserTab
        key={`${sessionId}:${activeTabId}:${browserReloadKey}`}
        sessionId={sessionId}
        tabId={activeTabId ?? ''}
        language={language}
        target={selectedPreview?.target.kind === 'url' ? selectedPreview.target : undefined}
        previewVisible={workspaceVisible}
        shouldBootstrapWhenHidden
        onBrowserEvidence={onBrowserEvidence}
        onSendToAI={onSendToAI}
        onNavigateUrl={(url) => {
          setBrowserTabUrls((prev) => {
            const next = new Map(prev);
            if (activeTabId) next.set(activeTabId, url);
            return next;
          });
          // tab 内导航（地址栏/快捷链路/空态提交）：标记 origin 让镜像层在激活的
          // preview tab 原地改写，不再与空态 tab 并存成双 tab（2026-08-27 勘误 #2）。
          const activeStripTab = tabs.find((tab) => tab.id === activeTabId);
          void onOpenPreview(
            url,
            activeStripTab?.kind === 'preview' ? { origin: 'tab-nav' } : undefined
          );
        }}
      />
    );
  } else if (activeKind === 'preview' && activeTab.id.startsWith('artifact:')) {
    content = (
      <WorkspaceArtifactPreview
        artifactId={
          selectedPreview?.target.kind === 'artifact'
            ? selectedPreview.target.artifactId
            : activeTab.id.slice('artifact:'.length)
        }
        restoredSessionId={selectedPreview ? undefined : sessionId}
        language={language}
      />
    );
  } else if (activeKind === 'preview' && activeTab.id.startsWith('file:') && !selectedPreview) {
    const path = activeTab.id.slice('file:'.length);
    content = (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-5 text-center text-xs text-text-500">
        {state.restoredFileUnavailable ? (
          <>
            <p role="alert">
              {language === 'zh'
                ? '此文档在当前会话中不可用。'
                : 'This document is unavailable in this conversation.'}
            </p>
            <button
              type="button"
              className="text-accent"
              onClick={() => void onReloadPreview?.(path)}
            >
              {language === 'zh' ? '重试' : 'Retry'}
            </button>
          </>
        ) : (
          <p role="status">{language === 'zh' ? '正在打开文档…' : 'Opening document…'}</p>
        )}
      </div>
    );
  } else if (activeKind === 'files') {
    content = (
      <OriaCoreProjectFileTree
        cwd={cwd}
        sessionId={sessionId}
        language={language}
        workspaceReady={workspaceReady && !sessionOwnershipPending}
        workspaceAvailable={projectAvailable}
        bindingError={bindingError}
        turnOutcomeIndex={turnOutcomeIndex}
        activeFilePath={(() => {
          const preview = state.previewTabs.find((tab) => tab.id === state.activePreviewId);
          return preview?.target.kind === 'file' ? preview.target.path : null;
        })()}
        onOpenTerminal={async (directory) => {
          const terminalId = terminalSessions.createSession(undefined, directory);
          terminalSessions.setActiveSessionId(terminalId);
          onSelectTerminal(terminalId);
          onOpenNewTab('terminal');
          await terminalSessions.startSession(terminalId);
        }}
        onOpenFile={(path) => selectOriaCoreWorkspaceFile(path, onOpenPreview)}
      />
    );
  } else if (activeKind === 'changes' && !projectAvailable) {
    content = (
      <div className="flex h-full items-center justify-center px-5 text-center text-xs leading-5 text-text-500">
        {language === 'zh'
          ? '此对话没有项目 Git 仓库。'
          : 'This conversation has no project Git repository.'}
      </div>
    );
  } else if (activeKind === 'changes') {
    content = (
      <ChangesTab
        workspaceChanges
        workspaceRead={changesRead}
        onRefreshChanges={refreshChanges}
        onDiscardChangeFile={discardChangeFile}
        taskSessionId={sessionId}
        language={language}
        selectedProject={project}
        runEvents={changesRunEvents}
        selectedChangeFile={selectedChangeFile}
        onSelectChangeFile={handleSelectChangeFile}
      />
    );
  } else if (activeKind === 'terminal') {
    content = (
      <OriaCoreTerminalWorkspace
        sessionId={sessionId}
        cwd={cwd}
        language={language}
        state={state}
        onSelectTerminal={onSelectTerminal}
        onCloseTerminal={onCloseTerminal}
        terminalSessions={terminalSessions}
        onSendToAI={onSendToAI}
        onOpenFile={(path, line) => void onOpenPreview(line ? `${path}:${line}` : path)}
      />
    );
  } else if (activeKind === 'preview' && surfaceError) {
    content = (
      <div
        role="alert"
        className="flex h-full items-center justify-center px-5 text-center text-xs leading-5 text-danger [overflow-wrap:anywhere]"
      >
        {formatOriaCoreComposerError(surfaceError, language)}
      </div>
    );
  } else if (activeKind === 'preview' && selectedPreview?.target.kind === 'file') {
    // Resolved files already passed main-process authority, including session scratch files.
    const target = selectedPreview.target;
    const isHtml =
      !target.virtual &&
      target.previewKind === 'text' &&
      target.utf8Valid !== false &&
      (/\.html?$/i.test(target.path) || target.language === 'html');
    content = isHtml ? (
      <LocalHtmlPreview
        key={`${sessionId}:${target.path}`}
        language={language}
        target={target}
        proposalReview={selectedPreview.proposalReview}
        sessionId={sessionId}
        workspaceRoot={cwd ?? undefined}
        workspaceAvailable={workspaceAvailable}
        onOpenInBrowser={
          resolveBrowserPreview ? () => void promoteLocalHtml(target.path) : undefined
        }
        onOpenPreview={(path) => void onOpenPreview(path)}
        onReload={
          selectedFileSource
            ? (options) =>
                options?.silent === false
                  ? onOpenPreview(selectedFileSource)
                  : reloadSelectedFilePreview()
            : undefined
        }
        onSendToAI={onSendToAI}
      />
    ) : (
      <FilePreview
        language={language}
        target={selectedPreview.target}
        proposalReview={selectedPreview.proposalReview}
        workspaceRoot={cwd ?? undefined}
        workspaceAvailable={workspaceAvailable}
        sessionOwnershipPending={sessionOwnershipPending}
        sessionId={sessionId}
        onReload={selectedFilePath ? reloadSelectedFilePreview : undefined}
        onOpenPreview={(path) => void onOpenPreview(path)}
        onOpenInProjectPreview={
          resolveBrowserPreview ? (path) => void promoteLocalHtml(path) : undefined
        }
        onSendToAI={onSendToAI}
      />
    );
  } else if (!workspaceAvailable) {
    content = (
      <div
        data-oria-core-workspace-unavailable="true"
        className="flex h-full items-center justify-center px-5 text-center text-xs leading-5 text-text-500"
      >
        {language === 'zh'
          ? '此对话没有项目工作区。'
          : 'This conversation has no project workspace.'}
      </div>
    );
  } else if (bindingError) {
    content = (
      <div
        role="alert"
        className="flex h-full items-center justify-center px-5 text-center text-xs leading-5 text-danger [overflow-wrap:anywhere]"
      >
        {formatOriaCoreComposerError(bindingError, language)}
      </div>
    );
  } else if (!workspaceReady) {
    content = (
      <div className="flex h-full items-center justify-center px-5 text-center text-xs text-text-500">
        {tLang(language, 'oriaCore.bindingWorkspace')}
      </div>
    );
  } else {
    // preview kind 的兜底仅剩理论分支（payload kind 已全覆盖：url/空/file/artifact）。
    content = <EmptyPreview language={language} />;
  }

  // Failed resolves leave the current tab selected. Keep the error beside the
  // file tree/launcher so a refused or missing file never fails silently.
  if (surfaceError && (activeKind === 'files' || activeTab?.id === ORIA_CORE_FILE_PREVIEW_TAB_ID)) {
    content = (
      <div className="flex h-full min-h-0 flex-col">
        <p
          role="alert"
          className="shrink-0 px-3 py-2 text-xs leading-5 text-danger [overflow-wrap:anywhere]"
        >
          {formatOriaCoreComposerError(surfaceError, language)}
        </p>
        <div className="min-h-0 flex-1">{content}</div>
      </div>
    );
  }

  return (
    <aside
      ref={resize.panelRef as React.RefObject<HTMLElement>}
      data-oria-core-desktop-workspace
      data-oria-core-preview-tab-count={state.previewTabs.length}
      data-oria-core-active-preview-id={state.activePreviewId ?? ''}
      data-oria-core-right-panel-full-width={isFullWidth || undefined}
      className="relative z-[41] flex h-full w-full min-h-0 min-w-0 shrink-0 flex-col overflow-visible bg-transparent"
    >
      {!isFullWidth && (
        <WorkspaceResizeChrome
          isBottomPlacement={false}
          isResizing={resize.isResizing}
          resizeHandleRef={resize.resizeHandleRef}
          resizeTitle={tLang(language, 'oriaCore.resizeWorkspace')}
          currentSize={width}
          minSize={minWidth}
          maxSize={maxWidth}
          onResizeStart={resize.handleResizeStart}
          onResizeReset={onWidthReset ?? resize.handleResizeReset}
          onResizeChange={onWidthChange}
        />
      )}
      {stripPlacement === 'panel' ? (
        <OriaCoreWorkspaceTabStrip
          sessionId={sessionId}
          language={language}
          changedFileCount={changedFileCount}
          tabs={tabs}
          dirtyFileTabIds={dirtyFileTabIds}
          activeTabId={activeTabId}
          onActivateTab={onActivateTab}
          onCloseTab={onCloseTab}
          onCloseOtherTabs={onCloseOtherTabs}
          onCloseTabsToRight={onCloseTabsToRight}
          onRenameTab={onRenameTab}
          showAddButton={showAddButton}
          addItems={addMenuItems}
          onAddItem={(item) => {
            addMenu.closeAddMenu();
            openLauncherItem(item.kind);
          }}
          addSuggested={suggestedArtifacts}
          onOpenSuggested={(id) => {
            addMenu.closeAddMenu();
            onOpenArtifact(id);
          }}
          addSelectedKind={addSelectedKind}
          addMenuOpen={addMenu.addMenuOpen}
          onToggleAddMenu={addMenu.toggleAddMenu}
          onReloadTab={(tabId) => {
            if (tabId === activeTabId) {
              setBrowserReloadKey((k) => k + 1);
            }
          }}
          onOpenExternalTab={(tabId) => {
            const url = browserTabUrls.get(tabId);
            if (url) {
              void window.electronAPI?.openExternalUrl?.(url);
            }
          }}
        />
      ) : null}
      {devServerUrl && (
        <div className="mx-2 my-1.5 flex shrink-0 items-center gap-2 rounded-md border border-border-subtle bg-control px-2 py-1 text-xs">
          <div role="status" className="flex min-w-0 flex-1 items-center gap-1.5 text-text-300">
            <span className="shrink-0">
              {language === 'zh' ? '检测到本地服务' : 'Local server detected'}
            </span>
            <span className="truncate font-mono" title={devServerUrl}>
              {devServerUrl}
            </span>
          </div>
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-1 text-accent hover:bg-control-hover"
            onClick={() => {
              setDevServer(null);
              void onOpenPreview(devServerUrl);
            }}
          >
            {language === 'zh' ? '在浏览器中预览' : 'Preview in Browser'}
          </button>
          <button
            type="button"
            aria-label={language === 'zh' ? '关闭提示' : 'Dismiss'}
            className="shrink-0 rounded p-1 text-text-400 hover:bg-control-hover"
            onClick={() => setDevServer(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <div
        role={activeTab ? 'tabpanel' : undefined}
        id={panelId}
        aria-label={activeTab ? oriaCoreDefaultTabTitle(activeTab.kind, language) : undefined}
        tabIndex={activeTab ? -1 : undefined}
        data-app-shell-tab-panel-controller={activeTab ? '' : undefined}
        data-tab-id={activeTab ? activeTab.id : undefined}
        className={
          isLauncher
            ? 'min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent p-0 outline-none scrollbar-stable'
            : 'relative min-h-0 min-w-0 flex-1 overflow-hidden bg-transparent p-0 outline-none'
        }
      >
        <ErrorBoundary
          key={`${activeTab?.id ?? 'none'}-${panelErrorNonce}`}
          fallback={
            <TabPanelRenderErrorFallback
              language={language}
              onRetry={() => setPanelErrorNonce((n) => n + 1)}
            />
          }
          onError={(error) => onPanelError?.(error)}
        >
          {content}
        </ErrorBoundary>
      </div>
    </aside>
  );
}

function WorkspaceArtifactPreview({
  artifactId,
  restoredSessionId,
  language,
}: {
  artifactId: string;
  restoredSessionId?: string;
  language: 'zh' | 'en';
}) {
  const record = useArtifactRecord(artifactId);
  const versionCount = record?.versions.length ?? 0;
  const versionIndex = useArtifactVersionIndex(artifactId, versionCount);
  const selectVersion = useArtifactRegistry((state) => state.selectVersion);
  const version = record?.versions[versionIndex];
  if (restoredSessionId && record && record.sessionId !== restoredSessionId) {
    return (
      <p role="alert" className="p-4 text-xs text-text-500">
        {language === 'zh'
          ? '此产物在当前会话中不可用。'
          : 'This artifact is unavailable in this conversation.'}
      </p>
    );
  }
  if (record?.kind !== 'code' || !version) {
    return <ArtifactVersionPreview artifactId={artifactId} language={language} />;
  }

  const zh = language === 'zh';
  const older = zh ? '更早版本' : 'Older version';
  const newer = zh ? '更新版本' : 'Newer version';
  return (
    <div className="flex h-full min-h-0 flex-col" data-artifact-version-preview>
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-3 py-2 text-xs">
        <span className="min-w-0 truncate font-medium text-text-100">{record.title}</span>
        {versionCount > 1 && (
          <div className="flex shrink-0 items-center gap-1 text-text-500">
            <button
              type="button"
              aria-label={older}
              title={older}
              disabled={versionIndex === 0}
              onClick={() => selectVersion(artifactId, versionIndex - 1)}
              className="rounded p-1 hover:bg-control disabled:opacity-40"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="tabular-nums">
              {zh
                ? `第 ${versionIndex + 1} / ${versionCount} 版`
                : `v${versionIndex + 1} of ${versionCount}`}
            </span>
            <button
              type="button"
              aria-label={newer}
              title={newer}
              disabled={versionIndex === versionCount - 1}
              onClick={() => selectVersion(artifactId, versionIndex + 1)}
              className="rounded p-1 hover:bg-control disabled:opacity-40"
            >
              <ChevronRight size={13} />
            </button>
            {versionIndex < versionCount - 1 && (
              <button
                type="button"
                className="rounded px-1.5 py-0.5 underline decoration-dotted hover:text-text-200"
                onClick={() => selectVersion(artifactId, versionCount - 1)}
              >
                {zh ? '最新' : 'Latest'}
              </button>
            )}
          </div>
        )}
      </div>
      <CodeArtifactSource
        key={`${artifactId}:${version.hash}`}
        content={version.content}
        title={record.title}
        sourceLanguage={record.language}
        language={language}
      />
    </div>
  );
}

function CodeArtifactSource({
  content,
  title,
  sourceLanguage,
  language,
}: {
  content: string;
  title: string;
  sourceLanguage: string;
  language: 'zh' | 'en';
}) {
  const { resolved } = useTheme();
  const [highlighted, setHighlighted] = useState<{
    theme: typeof resolved;
    lines: HighlightToken[][];
  }>();
  const [copyState, setCopyState] = useState<'copied' | 'failed'>();
  useEffect(() => {
    let cancelled = false;
    void shikiTokenizeLines(content, sourceLanguage, resolved === 'dark').then((lines) => {
      if (!cancelled && lines) setHighlighted({ theme: resolved, lines });
    });
    return () => {
      cancelled = true;
    };
  }, [content, sourceLanguage, resolved]);
  useEffect(() => {
    if (!copyState) return;
    const timer = setTimeout(() => setCopyState(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copyState]);

  const lines = useMemo(() => content.split(/\r\n|\n|\r/), [content]);
  const zh = language === 'zh';
  const copyLabel =
    copyState === 'copied' ? (zh ? '已复制' : 'Copied') : zh ? '复制代码' : 'Copy Code';
  const downloadCode = () => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    link.href = url;
    link.download = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'artifact.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[hsl(var(--code-bg))]">
      <div className="flex shrink-0 items-center justify-end gap-1 border-b border-border-subtle px-2 py-1 text-xs text-text-300">
        {copyState === 'failed' && <span role="alert">{zh ? '复制失败' : 'Copy failed'}</span>}
        <button
          type="button"
          className="rounded px-2 py-1 hover:bg-control"
          onClick={async () => setCopyState((await copyText(content)) ? 'copied' : 'failed')}
        >
          {copyLabel}
        </button>
        <button type="button" className="rounded px-2 py-1 hover:bg-control" onClick={downloadCode}>
          {zh ? '下载' : 'Download'}
        </button>
      </div>
      <pre
        className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5 text-text-200"
        tabIndex={0}
      >
        <code>
          {lines.map((line, index) => {
            const tokens = highlighted?.theme === resolved ? highlighted.lines[index] : undefined;
            return (
              <span key={index} className="flex min-w-max">
                <span
                  data-artifact-line-number
                  aria-hidden="true"
                  className="mr-3 shrink-0 select-none text-right text-text-500"
                  style={{ width: `${String(lines.length).length}ch` }}
                >
                  {index + 1}
                </span>
                <span>
                  {tokens?.length
                    ? tokens.map((token, tokenIndex) => (
                        <span key={tokenIndex} style={{ color: token.color }}>
                          {token.content}
                        </span>
                      ))
                    : line}
                </span>
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}

function explorerStateForTab(tab: OriaCoreWorkspaceTab) {
  if (!tab.state || typeof tab.state !== 'object') {
    return {} as {
      selectedItemId?: string;
      selectedEventKey?: string;
      focusRequest?: number;
    };
  }
  const state = tab.state as Record<string, unknown>;
  return {
    selectedItemId: typeof state.selectedItemId === 'string' ? state.selectedItemId : undefined,
    selectedEventKey:
      typeof state.selectedEventKey === 'string' ? state.selectedEventKey : undefined,
    focusRequest: typeof state.focusRequest === 'number' ? state.focusRequest : undefined,
  };
}
