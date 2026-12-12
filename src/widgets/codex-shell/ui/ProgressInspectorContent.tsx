import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AppSettings } from '../../../types';
import type { AgentRunEvent, RunContextItem } from '../../../entities/run';
import { type RunStatusDigest, type TaskProgressList } from '../../../features/run-activity';
import { shellCopy } from './shell.utils';
import {
  buildProgressPopoverSections,
  buildSourceActivityRows,
  progressPopoverCopy,
  type ActiveToolCall,
  type ArtifactCreateKind,
  type ProgressPopoverActivityAction,
  type ProgressProcessSummary,
  type ProgressPopoverSection,
  type ProgressPopoverSectionId,
  type SummaryComputerUseState,
  type SummaryCreatedTask,
  type SummarySideChatTab,
} from './ProgressSteps';
import { ProgressPopoverSectionView, SubagentDetailView } from './ProgressPopoverSectionView';
import {
  ActivityEventDetailView,
  buildActivityDetailRows,
  ProgressPopoverActivityDetails,
  type ProgressPopoverActivityDetailRow,
} from './ProgressTimeline';
import { resolveActionLabel } from './progress-row-builders';
import {
  readSummaryPanelCollapsedSections,
  type ProgressSubagentSummary,
  writeSummaryPanelCollapsedSections,
} from '../model/summary-panel-state';
import { useSummaryPanelRuntime } from '../model/useSummaryPanelRuntime';
import { useSummarySubagents } from '../model/useSummarySubagents';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import type { TurnOutcomeIndex } from '../../../entities/run';
import {
  EnvironmentSummarySection,
  type EnvironmentPullRequestInfo,
} from './EnvironmentSummarySection';
import { PullRequestChecksDetail } from './PullRequestChecksDetail';
import { ChevronLeft, FileText, Radar } from 'lucide-react';
import {
  SummaryPanelItem,
  SummaryPanelItemButton,
  SummaryPanelItemLabel,
  SummaryPanelItemLeading,
} from './SummaryPanelPrimitives';
import { COMPOSER_ADD_SOURCES_EVENT } from '../../../shared/events/composerEvents';
import type { SummaryBrowserTab } from '../model/summary-browser-tabs';

export interface ProgressInspectorContentProps {
  language: AppSettings['language'];
  activeToolCall?: ActiveToolCall | null;
  statusDigest: RunStatusDigest;
  taskProgress?: TaskProgressList;
  runEvents?: AgentRunEvent[];
  outcomeIndex?: TurnOutcomeIndex;
  activeEventId?: string;
  sessionId?: string;
  processes?: ProgressProcessSummary[];
  /**
   * Hermes 实时子智能体行（生产运行时）。提供时优先于 legacy
   * `useSummarySubagents` 轮询（hermes authority 下该通道 fail-closed 恒空）。
   */
  subagents?: ProgressSubagentSummary[];
  /**
   * 会话工作区类型（Codex 对齐门控，bundle Sw/bw：
   * `X(xf, conversationId) === 'projectless'` → 环境信息节整体不渲染）。
   * 未提供时按 project 处理（legacy 会话经数据库 lease 照常显示）。
   */
  workspaceKind?: 'project' | 'projectless';
  containerClassName?: string;
  activityDefaultOpen?: boolean;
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
  /** 侧边聊天 workspace 标签（Oria Core 拓扑投影；未提供 = 分区不渲染）。 */
  sideChats?: SummarySideChatTab[];
  /** 当前会话绑定的自动化任务（AutomationItem.threadId 投影）。 */
  createdTasks?: SummaryCreatedTask[];
  /** 打开自动化任务详情（已创建的任务行点击；未提供 = 行不可点）。 */
  onOpenAutomation?: (automationId: string) => void;
  onActionClose?: () => void;
}

interface ActivityDetailSelection {
  sessionId: string;
  rowId: string;
}

export function resolveActivityDetailSelection(
  selection: ActivityDetailSelection | undefined,
  sessionId: string,
  activityRows: ProgressPopoverActivityDetailRow[]
) {
  if (!selection || selection.sessionId !== sessionId) return undefined;
  return [...activityRows]
    .reverse()
    .find((row) => row.id === selection.rowId || row.stepIds.includes(selection.rowId));
}

export function resolveProgressSectionOpen(
  section: ProgressPopoverSection,
  collapsed: boolean | undefined
): boolean {
  if (section.id === 'progress') return true;
  const autoCollapsed =
    section.id === 'agents'
      ? section.rows.every(
          (row) => row.tone !== 'running' && row.tone !== 'waiting' && row.tone !== 'error'
        )
      : section.id === 'processes'
        ? section.rows.every((row) => row.tone !== 'running' && row.tone !== 'waiting')
        : false;
  return !(collapsed ?? autoCollapsed);
}

/**
 * The shared inner body of the progress inspector — section list + activity log.
 * Rendered both inside the floating popover and the docked column.
 */
export function ProgressInspectorContent({
  language,
  activeToolCall,
  statusDigest,
  taskProgress,
  runEvents = [],
  outcomeIndex,
  activeEventId,
  sessionId = '',
  processes = [],
  subagents: subagentsFeed,
  workspaceKind,
  containerClassName = 'max-h-[min(440px,calc(100vh-76px))] overflow-y-auto p-1.5',
  activityDefaultOpen = false,
  onOpenChanges,
  onOpenTerminal,
  onOpenProcess,
  onOpenPreview,
  onOpenFile,
  onOpenArtifact,
  onOpenContextItem,
  onFocusRunSteps,
  onCreateArtifact,
  browserTabs,
  onActivateWorkspaceTab,
  sideChats,
  createdTasks,
  onOpenAutomation,
  onActionClose,
}: ProgressInspectorContentProps) {
  const [isActivityOpen, setIsActivityOpen] = useState(activityDefaultOpen);
  const [selectedSubagent, setSelectedSubagent] = useState<{
    sessionId: string;
    taskId: string;
  }>();
  const [activitySelection, setActivitySelection] = useState<ActivityDetailSelection>();
  const [detailView, setDetailView] = useState<'sources' | 'pr-checks'>();
  const [prDetail, setPrDetail] = useState<EnvironmentPullRequestInfo>();
  const inspectorRef = useRef<HTMLDivElement | null>(null);
  const detailFocusRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRowIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    setSelectedSubagent(undefined);
    setActivitySelection(undefined);
    setDetailView(undefined);
    setPrDetail(undefined);
    returnFocusRowIdRef.current = undefined;
  }, [sessionId]);
  const storedCollapsedSections = useMemo<
    Partial<Record<ProgressPopoverSectionId, boolean>>
  >(() => {
    const stored: Partial<Record<ProgressPopoverSectionId, boolean>> = {
      context: true,
      usage: true,
      browser: true,
      ...readSummaryPanelCollapsedSections(sessionId),
    };
    return stored;
  }, [sessionId]);
  const [collapseState, setCollapseState] = useState<{
    sessionId: string;
    sections: Partial<Record<ProgressPopoverSectionId, boolean>>;
  }>(() => ({ sessionId, sections: storedCollapsedSections }));
  const collapsedSections =
    collapseState.sessionId === sessionId ? collapseState.sections : storedCollapsedSections;
  useEffect(() => {
    if (collapseState.sessionId === sessionId) return;
    setCollapseState({ sessionId, sections: storedCollapsedSections });
  }, [collapseState.sessionId, sessionId, storedCollapsedSections]);
  useEffect(() => {
    if (!sessionId || collapseState.sessionId !== sessionId) return;
    writeSummaryPanelCollapsedSections(sessionId, collapseState.sections);
  }, [collapseState, sessionId]);
  const toggleSection = (id: ProgressPopoverSectionId, isOpen: boolean) =>
    setCollapseState((current) => {
      const sections = current.sessionId === sessionId ? current.sections : storedCollapsedSections;
      return { sessionId, sections: { ...sections, [id]: isOpen } };
    });
  const t = shellCopy[language === 'zh' ? 'zh' : 'en'];
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  // 竞态守卫：会话进行中 / 工具调用活跃时禁用创建菜单（动作提交会打断进行中会话；
  // 不假绑定：不做静默排队）。
  const createArtifactDisabled = statusDigest.tone === 'running' || Boolean(activeToolCall);
  const activityRows = useMemo(
    () =>
      buildActivityDetailRows({
        activeEventId,
        language,
        runEvents,
        statusDigest,
        taskProgress,
      }),
    [activeEventId, language, runEvents, statusDigest, taskProgress]
  );
  const title = language === 'zh' ? '会话雷达' : 'Session radar';
  const usage = useSummaryPanelRuntime(sessionId);
  // 电脑操控真实桥状态（Codex VT computerUse 同位；仅 Electron 桥在时订阅，
  // isActive 才入列 = 能力探针同构）。
  const [computerUseState, setComputerUseState] = useState<SummaryComputerUseState | null>(null);
  useEffect(() => {
    const api = typeof window === 'undefined' ? undefined : window.electronAPI?.computerUse;
    if (!api || typeof api.getState !== 'function') return;
    let cancelled = false;
    void api
      .getState()
      .then((next) => {
        if (!cancelled) setComputerUseState(next ?? null);
      })
      .catch(() => {});
    const unsubscribe =
      typeof api.onStateChanged === 'function'
        ? api.onStateChanged((next) => setComputerUseState(next ?? null))
        : undefined;
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);
  // 契约勘误三（A2/D2）：存在外部馈送（hermes 投影）时，legacy 子任务通道
  // （agent:get-session-sub-tasks / agent:cancel-sub-task）对 hermes 会话恒空/
  // 恒 {cancelled:false} —— 跳过轮询，且行不渲染停止钮、详情页无取消（契约 §2.5
  // 显式缺口：Oria Core 协议无单子代理取消通道，不假绑定）。
  const hasSubagentsFeed = Boolean(subagentsFeed);
  const {
    subagents: storedSubagents,
    cancellingTaskId,
    cancelTask,
  } = useSummarySubagents(sessionId, !hasSubagentsFeed);
  const subagents = subagentsFeed ?? storedSubagents;
  const resolvedCancellingTaskId = hasSubagentsFeed ? undefined : cancellingTaskId;
  const resolvedCancelTask = hasSubagentsFeed ? undefined : cancelTask;
  const selectedSubagentTask =
    selectedSubagent?.sessionId === sessionId
      ? subagents.find((agent) => agent.id === selectedSubagent.taskId)
      : undefined;
  const selectedActivityRow = resolveActivityDetailSelection(
    activitySelection,
    sessionId,
    activityRows
  );
  const selectedActivityRowId = selectedActivityRow?.id;
  const selectedActivityFocusKey =
    activitySelection?.sessionId === sessionId ? activitySelection.rowId : undefined;
  const selectedSubagentTaskId = selectedSubagentTask?.id;
  const sections = buildProgressPopoverSections({
    activeToolCall,
    language,
    runEvents,
    outcomeIndex,
    statusDigest,
    taskProgress,
    subagents,
    processes,
    usage,
    browserTabs,
    sideChats,
    createdTasks,
    computerUse: computerUseState,
  }).filter((section) => section.id !== 'progress');
  const sourceSection = sections.find((section) => section.id === 'context');
  const sourceRows = sourceSection
    ? [...sourceSection.rows, ...(sourceSection.hiddenRows ?? [])]
    : [];
  const sourceItems = sourceRows
    .map((row) => row.contextItem)
    .filter((item): item is RunContextItem => Boolean(item));
  const sourceActivityRows = buildSourceActivityRows(runEvents, sourceItems, language);
  const detailSourceRows = [...sourceActivityRows, ...sourceRows];
  const hasMaterialActivity = activityRows.some((row) => row.id !== 'activity-empty');
  const isEmpty = sections.length === 0 && !hasMaterialActivity;
  const handlerForAction = (row: {
    action?: ProgressPopoverActivityAction;
    target?: string;
    processId?: string;
  }) => {
    if (row.processId) {
      const processId = row.processId;
      if (!onOpenProcess && !onOpenTerminal) return undefined;
      return () => {
        if (onOpenProcess) onOpenProcess(processId);
        else onOpenTerminal?.();
        onActionClose?.();
      };
    }
    const action = row.action;
    if (!action) return undefined;
    const handler =
      action === 'changes'
        ? onOpenChanges
        : action === 'terminal'
          ? () => onOpenTerminal?.(row.target)
          : action === 'file'
            ? () => row.target && onOpenFile?.(row.target)
            : action === 'artifact'
              ? () => row.target && onOpenArtifact?.(row.target)
              : () => onOpenPreview?.(row.target);
    if (!handler) return undefined;
    return () => {
      handler();
      onActionClose?.();
    };
  };
  const actionLabelFor = (action: ProgressPopoverActivityAction) =>
    resolveActionLabel(action, {
      changes: t.changes,
      terminal: t.terminal,
      preview: t.preview,
      file: t.files,
      artifact: t.preview,
    });

  useEffect(() => {
    if (!selectedActivityFocusKey && !selectedSubagentTaskId && !prDetail) return;
    detailFocusRef.current?.focus();
  }, [selectedActivityFocusKey, selectedSubagentTaskId, prDetail]);

  useEffect(() => {
    if (!selectedActivityFocusKey || !selectedActivityRowId) return;
    returnFocusRowIdRef.current = selectedActivityRowId;
  }, [selectedActivityFocusKey, selectedActivityRowId]);

  const restoreSummary = useCallback(() => {
    const returnFocusRowId = returnFocusRowIdRef.current;
    returnFocusRowIdRef.current = undefined;
    setSelectedSubagent(undefined);
    setActivitySelection(undefined);
    setDetailView(undefined);
    setPrDetail(undefined);
    if (!returnFocusRowId || typeof window === 'undefined') return;
    const restore = () => {
      const target = Array.from(
        inspectorRef.current?.querySelectorAll<HTMLButtonElement>(
          '[data-status-inspector-focus-row]'
        ) ?? []
      ).find((element) => element.dataset.statusInspectorFocusRow === returnFocusRowId);
      target?.focus();
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(restore);
    else window.setTimeout(restore, 0);
  }, []);

  useEscapeDismissLayer({
    enabled: Boolean(selectedActivityRow || selectedSubagentTask || detailView),
    onDismiss: restoreSummary,
    priority: 10000,
  });
  const handleDetailKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    restoreSummary();
  };

  if (selectedActivityRow) {
    return (
      <div
        ref={inspectorRef}
        data-status-inspector
        role="region"
        aria-label={title}
        className={containerClassName}
      >
        <div ref={detailFocusRef} tabIndex={-1} onKeyDown={handleDetailKeyDown}>
          <ActivityEventDetailView
            language={language}
            row={selectedActivityRow}
            onBack={restoreSummary}
            onOpenContextItem={onOpenContextItem}
          />
        </div>
      </div>
    );
  }

  if (selectedSubagentTask) {
    return (
      <div
        ref={inspectorRef}
        data-status-inspector
        role="region"
        aria-label={title}
        className={containerClassName}
      >
        <div ref={detailFocusRef} tabIndex={-1} onKeyDown={handleDetailKeyDown}>
          <SubagentDetailView
            language={language}
            agent={selectedSubagentTask}
            cancelling={resolvedCancellingTaskId === selectedSubagentTask.id}
            onBack={restoreSummary}
            onCancel={
              resolvedCancelTask &&
              (selectedSubagentTask.status === 'pending' ||
                selectedSubagentTask.status === 'running')
                ? () => resolvedCancelTask(selectedSubagentTask.id)
                : undefined
            }
          />
        </div>
      </div>
    );
  }

  if (detailView === 'sources') {
    return (
      <div
        ref={inspectorRef}
        data-status-inspector
        data-summary-sources-detail
        role="region"
        aria-label={language === 'zh' ? '来源' : 'Sources'}
        className={containerClassName}
      >
        <div ref={detailFocusRef} tabIndex={-1} onKeyDown={handleDetailKeyDown}>
          <header className="flex min-h-12 items-center gap-2 border-b border-border-subtle px-3.5 py-2">
            <button
              type="button"
              onClick={restoreSummary}
              data-summary-sources-back
              aria-label={language === 'zh' ? '返回摘要' : 'Back to summary'}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="min-w-0 flex-1 truncate text-base font-medium text-text-100">
              {language === 'zh' ? '来源' : 'Sources'}
            </span>
            <span className="text-base tabular-nums text-text-500">{sourceRows.length}</span>
          </header>
          <div role="list" className="px-3.5 py-2.5">
            {detailSourceRows.map((row) => (
              <div key={row.id} role="listitem">
                {row.contextItem ? (
                  <SummaryPanelItemButton
                    disabled={!onOpenContextItem}
                    onClick={() => {
                      if (!row.contextItem || !onOpenContextItem) return;
                      onOpenContextItem(row.contextItem);
                      onActionClose?.();
                    }}
                  >
                    <SummaryPanelItemLeading>
                      <FileText size={16} />
                    </SummaryPanelItemLeading>
                    <SummaryPanelItemLabel className="text-text-100">
                      {row.title}
                    </SummaryPanelItemLabel>
                  </SummaryPanelItemButton>
                ) : (
                  <SummaryPanelItem>
                    <SummaryPanelItemLeading>
                      <FileText size={16} />
                    </SummaryPanelItemLeading>
                    <SummaryPanelItemLabel className="text-text-300">
                      {row.title}
                    </SummaryPanelItemLabel>
                  </SummaryPanelItem>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (detailView === 'pr-checks' && prDetail) {
    return (
      <div
        ref={inspectorRef}
        data-status-inspector
        data-pr-checks-inspector
        role="region"
        aria-label={language === 'zh' ? '拉取请求' : 'Pull request'}
        className={containerClassName}
      >
        <div ref={detailFocusRef} tabIndex={-1} onKeyDown={handleDetailKeyDown}>
          <PullRequestChecksDetail
            language={language}
            pullRequest={prDetail}
            onBack={restoreSummary}
            onOpenExternal={(url) => void window.electronAPI?.openExternalUrl?.(url)}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={inspectorRef}
      data-status-inspector
      data-session-radar
      data-status-inspector-empty={isEmpty ? 'true' : undefined}
      role="region"
      aria-label={title}
      className={containerClassName}
    >
      <header className="flex items-center gap-2 px-3.5 pb-1 text-xs font-medium text-text-400">
        <Radar size={14} className="text-text-500" />
        <span>{title}</span>
      </header>
      {/* Codex 对齐：projectless（最近分区，无 git 工作区）会话不渲染环境信息节
          （Sw/bw 门控 return null）——无错误行、无降级文案；其余节不受影响。 */}
      {workspaceKind !== 'projectless' ? (
        <EnvironmentSummarySection
          language={language}
          sessionId={sessionId}
          onOpenChanges={onOpenChanges}
          onOpenTerminal={() => onOpenTerminal?.()}
          onPullRequestDetail={(pullRequest) => {
            returnFocusRowIdRef.current = `pr:${pullRequest.number}`;
            setPrDetail(pullRequest);
            setDetailView('pr-checks');
          }}
        />
      ) : null}
      {sections.map((section, index) => {
        const collapsible = section.id !== 'progress' && section.id !== 'context';
        const isOpen =
          section.id === 'context'
            ? true
            : resolveProgressSectionOpen(section, collapsedSections[section.id]);
        return (
          <ProgressPopoverSectionView
            key={`${sessionId}:${section.id}`}
            section={section}
            showDivider={index > 0}
            language={language}
            collapsible={collapsible}
            isOpen={isOpen}
            onToggle={() => toggleSection(section.id, isOpen)}
            actionLabelFor={actionLabelFor}
            handlerForAction={handlerForAction}
            cancellingTaskId={resolvedCancellingTaskId}
            onCancelSubagent={resolvedCancelTask}
            onSelectSubagent={(taskId, rowId) => {
              returnFocusRowIdRef.current = rowId ?? `agent:${taskId}`;
              setSelectedSubagent({ sessionId, taskId });
            }}
            onOpenContextItem={onOpenContextItem}
            onActivateBrowserTab={
              onActivateWorkspaceTab
                ? (tabId) => {
                    onActivateWorkspaceTab(tabId);
                    onActionClose?.();
                  }
                : undefined
            }
            onOpenSideChat={
              onActivateWorkspaceTab
                ? (tabId) => {
                    onActivateWorkspaceTab(tabId);
                    onActionClose?.();
                  }
                : undefined
            }
            onOpenAutomation={
              onOpenAutomation
                ? (automationId) => {
                    onOpenAutomation(automationId);
                    onActionClose?.();
                  }
                : undefined
            }
            onViewAllSources={
              section.id === 'context'
                ? () => {
                    setDetailView('sources');
                  }
                : undefined
            }
            onAddSources={
              section.id === 'context' && sessionId
                ? () => {
                    window.dispatchEvent(
                      new CustomEvent(COMPOSER_ADD_SOURCES_EVENT, { detail: { sessionId } })
                    );
                  }
                : undefined
            }
            onCreateArtifact={
              onCreateArtifact
                ? (kind) => {
                    onCreateArtifact(kind);
                    onActionClose?.();
                  }
                : undefined
            }
            createArtifactDisabled={createArtifactDisabled}
          />
        );
      })}

      {!isEmpty ? (
        <ProgressPopoverActivityDetails
          hideLabel={copy.hideActivity as string}
          isOpen={isActivityOpen}
          onToggle={() => setIsActivityOpen((value) => !value)}
          rows={activityRows}
          showLabel={copy.showActivity as string}
          title={copy.fullActivity as string}
          onSelectRow={(row) => {
            returnFocusRowIdRef.current = row.id;
            setActivitySelection({ sessionId, rowId: row.stepIds[0] ?? row.id });
            if (row.stepIds.length > 0) onFocusRunSteps?.(row.stepIds, { openTimeline: true });
          }}
        />
      ) : null}
    </div>
  );
}
