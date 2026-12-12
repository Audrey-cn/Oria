import type { AppSettings } from '../../../types';
import type { AgentRunEvent, AgentTurnItemTarget, RunContextItem } from '../../../entities/run';
import {
  compactHumanRunSummary,
  formatRunDiffSummary,
  classifyToolAction,
  type RunStatusDigest,
  type RunStatusDigestItem,
  type RunStatusDigestTone,
  type TaskProgressList,
  type TaskProgressStep,
} from '../../../features/run-activity';
import { displayText } from '../../../shared/utils';
import { redactRunActivityText } from '../../../features/run-activity';
import { sortSubagentTasks } from '../model/sidebar-types';
import type { SummaryBrowserTab } from '../model/summary-browser-tabs';
import { compactSummary, digestDisplayText, shellCopy } from './shell.utils';
import { tLang } from '../../../shared/i18n';
import type {
  ProgressProcessSummary,
  ProgressSubagentSummary,
  ProgressUsageSummary,
} from '../model/summary-panel-state';
import type { OutcomeArtifact, TurnOutcomeIndex } from '../../../entities/run';

export type {
  ProgressProcessSummary,
  ProgressSubagentSummary,
  ProgressUsageSummary,
} from '../model/summary-panel-state';

export interface ActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

export type ProgressPopoverActivityAction =
  'changes' | 'terminal' | 'preview' | 'file' | 'artifact';

export type ProgressPopoverActionItem = {
  kind?: string;
  action?: string;
  targets?: string[];
  diffSummary?: { hasChanges: boolean };
};

export type ProgressPopoverRowIcon =
  | 'attention'
  | 'browser'
  | 'check'
  | 'clock'
  | 'context'
  | 'file'
  | 'agents'
  | 'usage'
  | 'inspect'
  | 'pending'
  | 'running'
  | 'terminal'
  | 'tool';

export type ProgressPopoverSectionId =
  | 'progress'
  | 'side-chats'
  | 'created-tasks'
  | 'agents'
  | 'usage'
  | 'processes'
  | 'computer-use'
  | 'output'
  | 'browser'
  | 'context';

export interface ProgressPopoverRow {
  id: string;
  title: string;
  subtitle?: string;
  icon: ProgressPopoverRowIcon;
  action?: ProgressPopoverActivityAction;
  tone?: RunStatusDigestTone | 'muted';
  disabled?: boolean;
  meta?: string;
  avatarSeed?: string;
  cancelTaskId?: string;
  subagentId?: string;
  processId?: string;
  detail?: string;
  contextItem?: RunContextItem;
  target?: string;
  /** 浏览器标签行：点击经 onActivateBrowserTab 聚焦 workspace 标签。 */
  browserTabId?: string;
  /** 侧边聊天行：点击经 onActivateWorkspaceTab 聚焦 side-chat workspace 标签。 */
  sideChatTabId?: string;
  /** 已创建的任务行：点击打开自动化中心详情。 */
  automationId?: string;
}

/** 侧边聊天分区行数据（NC 域 = workspace side-chat tab，Codex sideChats.title 同位）。 */
export interface SummarySideChatTab {
  id: string;
  title: string;
}

/** 已创建的任务分区行数据（Codex createdTasks.title；NC 域 = AutomationItem.threadId 绑定）。 */
export interface SummaryCreatedTask {
  id: string;
  name: string;
  schedule: string;
  status: 'running' | 'paused' | 'error';
}

/** 电脑操控分区行数据（Codex VT computerUse 同位；NC 域 = computerUse 桥真实状态）。 */
export interface SummaryComputerUseState {
  isActive: boolean;
  action: string | null;
  startedAt: number | null;
}

export interface ProgressPopoverSection {
  id: ProgressPopoverSectionId;
  title: string;
  rows: ProgressPopoverRow[];
  hiddenRows?: ProgressPopoverRow[];
  hiddenCount?: number;
  summary?: string;
  /** Renders the artifact-create menu in the section header actions slot. */
  createArtifactMenu?: boolean;
  agentCounts?: {
    working: number;
    done: number;
    failed: number;
    stopped: number;
  };
}

export interface BuildProgressPopoverSectionsInput {
  activeToolCall?: ActiveToolCall | null;
  language: AppSettings['language'];
  runEvents?: AgentRunEvent[];
  statusDigest: RunStatusDigest;
  taskProgress?: TaskProgressList;
  subagents?: ProgressSubagentSummary[];
  processes?: ProgressProcessSummary[];
  usage?: ProgressUsageSummary | null;
  outcomeIndex?: TurnOutcomeIndex;
  browserTabs?: SummaryBrowserTab[];
  /** 侧边聊天 workspace 标签（NC 域；未提供时分区不渲染 = Codex gate 同构）。 */
  sideChats?: SummarySideChatTab[];
  /** 当前会话绑定的自动化任务（AutomationItem.threadId === sessionId 投影）。 */
  createdTasks?: SummaryCreatedTask[];
  /** 电脑操控真实桥状态（仅 isActive 时入列）。 */
  computerUse?: SummaryComputerUseState | null;
}

const MAX_PROGRESS_ROWS = 7;
const MAX_OUTPUT_ROWS = 6;
const MAX_CONTEXT_ITEM_ROWS = 3;
const MAX_AGENT_ROWS = 5;
const MAX_PROCESS_ROWS = 4;

/**
 * The backend emits an outcome summary of `${length} characters` per turn. That's
 * meta noise (the reply text is already in the thread), and one row per turn is what
 * made the inspector overflow — drop char-count-only summaries from the output list.
 */
function isCharCountSummary(value: string | undefined): boolean {
  if (!value) return false;
  return /^\s*~?\d[\d,]*\s+characters?\.?\s*$/i.test(value.trim());
}

export const progressPopoverCopy = {
  zh: {
    browser: '浏览器',
    untitledTab: '新标签页',
    agents: '子智能体',
    processes: '后台进程',
    usage: '当前任务使用情况',
    // Codex R1 分区标题（VT 顺序映射）：plan.title=计划 / outputs.title.v2=输出内容 /
    // sideChats.title=侧边聊天 / createdTasks.title=已创建的任务 / computerUse.label=电脑操控。
    planTitle: '计划',
    outputTitle: '输出内容',
    sideChats: '侧边聊天',
    createdTasks: '已创建的任务',
    computerUse: '电脑操控',
    computerUseIdle: '空闲',
    computerUseActive: '操控中',
    taskStatus: {
      running: '运行中',
      paused: '已暂停',
      error: '出错',
    },
    requestCount: (count: number) => `${count} 次请求`,
    usageTokens: (used: number, budget?: number | null) =>
      budget
        ? `${used.toLocaleString()} / ${budget.toLocaleString()} tokens`
        : `${used.toLocaleString()} tokens`,
    usageBreakdown: (input: number, output: number, cache: number, cost: number) =>
      `输入 ${input.toLocaleString()} · 输出 ${output.toLocaleString()} · 缓存 ${cache.toLocaleString()}${cost > 0 ? ` · $${cost.toFixed(4)}` : ''}`,
    compacted: '上下文已压缩',
    context: '来源',
    contextLoaded: (count: number) => `已加载 ${count} 项上下文`,
    sourcesActivity: {
      providedCount: (count: number) => `在对话中提供 ${count} 项`,
      searchedCount: (count: number) => `已搜索 ${count} 次`,
    },
    tokenUsage: (estimated: number, budget: number) => `~${estimated}/${budget} tokens`,
    latestOutput: '最新输出',
    noProgress: '暂无运行进度',
    output: '输出',
    progress: '进度',
    summary: '摘要',
    progressPending: '正在梳理任务进度',
    runningTool: '正在调用工具',
    stepPosition: (index: number, total: number) => `第 ${index}/${total} 步`,
    fullActivity: '完整运行日志',
    hideActivity: '收起完整运行日志',
    showActivity: '查看完整运行日志',
    showMore: (count: number) => `再显示 ${count} 个`,
    showLess: '收起',
    planStatus: {
      complete: '已完成',
      running: '进行中',
      pending: '待处理',
      error: '失败',
    },
    agentStatus: {
      pending: '等待中',
      running: '运行中',
      complete: '已完成',
      error: '失败',
      cancelled: '已取消',
      timeout: '已超时',
    },
    stopAgent: (name: string) => `停止 ${name}`,
    agentCounts: (working: number, done: number, failed: number, stopped: number) =>
      [
        working > 0 ? `${working} 个运行中` : '',
        done > 0 ? `${done} 完成` : '',
        failed > 0 ? `${failed} 个失败` : '',
        stopped > 0 ? `${stopped} 个已停止` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    artifacts: {
      create: '创建文件或站点',
      document: '创建文档',
      presentation: '创建演示文稿',
      spreadsheet: '创建电子表格',
      site: '创建网站',
    },
  },
  en: {
    browser: 'Browser',
    untitledTab: 'New tab',
    agents: 'Subagents',
    processes: 'Background processes',
    usage: 'Current task usage',
    planTitle: 'Plan',
    outputTitle: 'Outputs',
    sideChats: 'Side chats',
    createdTasks: 'Created tasks',
    computerUse: 'Computer use',
    computerUseIdle: 'Idle',
    computerUseActive: 'Controlling',
    taskStatus: {
      running: 'Running',
      paused: 'Paused',
      error: 'Error',
    },
    requestCount: (count: number) => `${count} request${count === 1 ? '' : 's'}`,
    usageTokens: (used: number, budget?: number | null) =>
      budget
        ? `${used.toLocaleString()} / ${budget.toLocaleString()} tokens`
        : `${used.toLocaleString()} tokens`,
    usageBreakdown: (input: number, output: number, cache: number, cost: number) =>
      `Input ${input.toLocaleString()} · output ${output.toLocaleString()} · cache ${cache.toLocaleString()}${cost > 0 ? ` · $${cost.toFixed(4)}` : ''}`,
    compacted: 'Context compacted',
    context: 'Sources',
    contextLoaded: (count: number) => `Loaded ${count} context item${count === 1 ? '' : 's'}`,
    sourcesActivity: {
      providedCount: (count: number) =>
        `Provided ${count} item${count === 1 ? '' : 's'} in conversation`,
      searchedCount: (count: number) => `Searched ${count} time${count === 1 ? '' : 's'}`,
    },
    tokenUsage: (estimated: number, budget: number) => `~${estimated}/${budget} tokens`,
    latestOutput: 'Latest output',
    noProgress: 'No active progress',
    output: 'Output',
    progress: 'Progress',
    summary: 'Summary',
    progressPending: 'Preparing task progress',
    runningTool: 'Calling tool',
    stepPosition: (index: number, total: number) => `Step ${index}/${total}`,
    fullActivity: 'Full run log',
    hideActivity: 'Hide full run log',
    showActivity: 'View full run log',
    showMore: (count: number) => `Show ${count} more`,
    showLess: 'Show less',
    planStatus: {
      complete: 'Done',
      running: 'In progress',
      pending: 'Pending',
      error: 'Failed',
    },
    agentStatus: {
      pending: 'Waiting',
      running: 'Running',
      complete: 'Done',
      error: 'Failed',
      cancelled: 'Cancelled',
      timeout: 'Timed out',
    },
    stopAgent: (name: string) => `Stop ${name}`,
    agentCounts: (working: number, done: number, failed: number, stopped: number) =>
      [
        working > 0 ? `${working} running` : '',
        done > 0 ? `${done} done` : '',
        failed > 0 ? `${failed} failed` : '',
        stopped > 0 ? `${stopped} stopped` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    artifacts: {
      create: 'Create file or site',
      document: 'Create document',
      presentation: 'Create presentation',
      spreadsheet: 'Create spreadsheet',
      site: 'Create website',
    },
  },
} as const;

export type ArtifactCreateKind = 'document' | 'presentation' | 'spreadsheet' | 'site';

export const ARTIFACT_CREATE_KINDS: ArtifactCreateKind[] = [
  'document',
  'presentation',
  'spreadsheet',
  'site',
];

/** 菜单点击提交的预设提示词为本仓库特有：Codex 侧提示词在其 Rust 源码，bundle 无。 */
export const ARTIFACT_CREATE_PRESET_PROMPTS: Record<
  ArtifactCreateKind,
  { zh: string; en: string }
> = {
  document: {
    zh: '请创建一份文档，并将其保存到工作区。',
    en: 'Please create a document and save it to the workspace.',
  },
  presentation: {
    zh: '请创建一份演示文稿，并将其保存到工作区。',
    en: 'Please create a presentation and save it to the workspace.',
  },
  spreadsheet: {
    zh: '请创建一个电子表格，并将其保存到工作区。',
    en: 'Please create a spreadsheet and save it to the workspace.',
  },
  site: {
    zh: '请创建一个网站，并将其保存到工作区。',
    en: 'Please create a website and save it to the workspace.',
  },
};

export function resolveProgressPopoverAction(
  item?: ProgressPopoverActionItem
): ProgressPopoverActivityAction | undefined {
  if (!item) return undefined;
  if (item.diffSummary?.hasChanges || item.kind === 'changes' || item.kind === 'edit') {
    return 'changes';
  }
  if (item.kind === 'command') return 'terminal';
  if (
    item.kind === 'preview' ||
    item.targets?.some((target) => /^https?:\/\//i.test(target.trim()))
  ) {
    return 'preview';
  }
  return undefined;
}

/**
 * 来源区活动标注行（C 批，R3 镜像 Codex sources.panel 数据结构）：
 * `在对话中提供 N 项` = context 项 source==='current-turn' 计数；
 * `已搜索 N 次` = 工具事件经 classifyToolAction 归入 tool.search 计数。
 * read/created/updated 为显式缺口（无 createdAt 时间窗，不渲染 —— 见契约 §4）。
 */
export function buildSourceActivityRows(
  runEvents: AgentRunEvent[],
  items: RunContextItem[],
  language: AppSettings['language']
): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const rows: ProgressPopoverRow[] = [];
  const providedCount = items.filter((item) => item.source === 'current-turn').length;
  if (providedCount > 0) {
    rows.push({
      id: 'source-activity:provided',
      title: (copy.sourcesActivity.providedCount as (count: number) => string)(providedCount),
      icon: 'context',
      tone: 'muted',
    });
  }
  const searchedCount = runEvents.filter(
    (event) =>
      event.kind === 'tool' &&
      classifyToolAction((event.toolName || event.title || 'tool').toLowerCase()).runningKey ===
        'tool.search.running'
  ).length;
  if (searchedCount > 0) {
    rows.push({
      id: 'source-activity:searched',
      title: (copy.sourcesActivity.searchedCount as (count: number) => string)(searchedCount),
      icon: 'browser',
      tone: 'muted',
    });
  }
  return rows;
}

export function buildBrowserTabRows(
  tabs: SummaryBrowserTab[],
  language: AppSettings['language']
): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  return tabs.map((tab) => ({
    id: tab.id,
    title: tab.title || (copy.untitledTab as string),
    icon: 'browser',
    browserTabId: tab.id,
  }));
}

export function buildProgressPopoverSections({
  language,
  runEvents = [],
  statusDigest,
  taskProgress,
  subagents = [],
  processes = [],
  usage,
  outcomeIndex,
  browserTabs = [],
  sideChats,
  createdTasks,
  computerUse,
}: BuildProgressPopoverSectionsInput): ProgressPopoverSection[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const progressRows = buildProgressRows({
    language,
    taskProgress,
  });
  const outputRows = outcomeIndex
    ? buildOutcomeRows(outcomeIndex, language)
    : buildOutputRows({ language, runEvents, statusDigest });
  const contextRows = buildContextRows({ language, runEvents });
  const agentRows = buildSubagentRows(subagents, language);
  const processRows = buildProcessRows(processes);
  const resolvedUsage = resolveUsageSummary(usage, runEvents);
  const usageRows = resolvedUsage ? buildUsageRows(resolvedUsage, language) : [];
  const visibleOutputRows = outputRows.slice(0, MAX_OUTPUT_ROWS);

  const sections: ProgressPopoverSection[] = [];

  if (progressRows.length > 0) {
    sections.push({
      id: 'progress',
      title: copy.planTitle as string,
      rows: progressRows.slice(0, MAX_PROGRESS_ROWS),
      hiddenRows: progressRows.slice(MAX_PROGRESS_ROWS),
      hiddenCount: Math.max(0, progressRows.length - MAX_PROGRESS_ROWS),
      summary: `${taskProgress?.completedCount ?? 0}/${taskProgress?.totalCount ?? progressRows.length}`,
    });
  }

  // 侧边聊天（Codex VT #4 sideChats）：仅在宿主提供 side-chat workspace 标签时渲染
  //（legacy 挂载点无拓扑数据源 → 不传 = 不渲染，Codex 可见性 gate 同构）。
  if (sideChats && sideChats.length > 0) {
    sections.push({
      id: 'side-chats',
      title: copy.sideChats as string,
      rows: sideChats.map((tab) => ({
        id: `side-chat:${tab.id}`,
        title: tab.title || (copy.sideChats as string),
        icon: 'inspect',
        tone: 'muted',
        sideChatTabId: tab.id,
      })),
    });
  }

  // 已创建的任务（Codex VT #5 createdTasks）：仅显示绑定当前会话的自动化任务。
  if (createdTasks && createdTasks.length > 0) {
    sections.push({
      id: 'created-tasks',
      title: copy.createdTasks as string,
      rows: createdTasks.map((task) => ({
        id: `created-task:${task.id}`,
        title: task.name,
        icon:
          task.status === 'running' ? 'running' : task.status === 'error' ? 'attention' : 'clock',
        tone: task.status === 'running' ? 'running' : task.status === 'error' ? 'error' : 'muted',
        meta: task.schedule,
        detail: (copy.taskStatus as Record<string, string>)[task.status],
        automationId: task.id,
      })),
    });
  }

  if (visibleOutputRows.length > 0) {
    sections.push({
      id: 'output',
      title: copy.outputTitle as string,
      rows: visibleOutputRows,
      hiddenRows: outputRows.slice(MAX_OUTPUT_ROWS),
      hiddenCount: Math.max(0, outputRows.length - MAX_OUTPUT_ROWS),
      createArtifactMenu: true,
    });
  }

  if (agentRows.length > 0) {
    sections.push({
      id: 'agents',
      title: copy.agents as string,
      rows: agentRows.slice(0, MAX_AGENT_ROWS),
      hiddenRows: agentRows.slice(MAX_AGENT_ROWS),
      hiddenCount: Math.max(0, agentRows.length - MAX_AGENT_ROWS),
      agentCounts: buildAgentCounts(subagents, agentRows),
    });
  }

  if (processRows.length > 0) {
    sections.push({
      id: 'processes',
      title: copy.processes as string,
      rows: processRows.slice(0, MAX_PROCESS_ROWS),
      hiddenRows: processRows.slice(MAX_PROCESS_ROWS),
      hiddenCount: Math.max(0, processRows.length - MAX_PROCESS_ROWS),
    });
  }

  if (contextRows.length > 0) {
    const contextMetadataRows = contextRows.filter((row) => !row.id.startsWith('context-item:'));
    const contextItemRows = contextRows.filter((row) => row.id.startsWith('context-item:'));
    const hiddenContextRows = contextItemRows.slice(MAX_CONTEXT_ITEM_ROWS);
    sections.push({
      id: 'context',
      title: copy.context as string,
      rows: [...contextMetadataRows, ...contextItemRows.slice(0, MAX_CONTEXT_ITEM_ROWS)],
      hiddenRows: hiddenContextRows,
      hiddenCount: hiddenContextRows.length,
    });
  }

  if (usageRows.length > 0) {
    sections.push({ id: 'usage', title: copy.usage as string, rows: usageRows });
  }

  // 电脑操控（Codex VT #9 computerUse）：仅在真实桥报告活跃时入列（能力探针同构）。
  if (computerUse?.isActive) {
    sections.push({
      id: 'computer-use',
      title: copy.computerUse as string,
      rows: [
        {
          id: 'computer-use:state',
          title: computerUse.action
            ? `${copy.computerUseActive as string} · ${computerUse.action}`
            : (copy.computerUseActive as string),
          icon: 'inspect',
          tone: 'running',
        },
      ],
    });
  }

  if (browserTabs && browserTabs.length > 0) {
    sections.push({
      id: 'browser',
      title: copy.browser as string,
      rows: buildBrowserTabRows(browserTabs, language),
    });
  }

  // Codex VT 构建顺序（local-conversation-thread CLsrLO9f `VT`）映射：
  // plan → outputs → side-chats → created-tasks → background-subagents → usage →
  // background-tasks → computerUse → chrome-tabs → sources。
  const codexPrimaryOrder: ProgressPopoverSectionId[] = [
    'progress',
    'output',
    'side-chats',
    'created-tasks',
    'agents',
    'usage',
    'processes',
    'computer-use',
    'browser',
    'context',
  ];
  return sections.sort(
    (left, right) => codexPrimaryOrder.indexOf(left.id) - codexPrimaryOrder.indexOf(right.id)
  );
}

function buildOutcomeRows(
  outcomeIndex: TurnOutcomeIndex,
  language: AppSettings['language']
): ProgressPopoverRow[] {
  const outcome = outcomeIndex.latest;
  if (!outcome) return [];
  const rows: ProgressPopoverRow[] = [];

  if (outcome.changes?.hasChanges) {
    rows.push({
      id: `outcome:change:${outcome.id}`,
      title: formatRunDiffSummary(outcome.changes, language),
      icon: 'file',
      action: 'changes',
      tone: outcome.status === 'running' ? 'running' : 'muted',
    });
  }

  outcome.outputs.forEach((artifact) => {
    rows.push(outcomeArtifactToRow(artifact, outcome.status));
  });
  return rows;
}

function outcomeArtifactToRow(
  artifact: OutcomeArtifact,
  status: 'running' | 'complete' | 'error' | 'cancelled'
): ProgressPopoverRow {
  const action: ProgressPopoverActivityAction =
    artifact.kind === 'file' || artifact.kind === 'image'
      ? 'file'
      : artifact.kind === 'code'
        ? 'artifact'
        : artifact.kind === 'terminal'
          ? 'terminal'
          : 'preview';
  const icon: ProgressPopoverRowIcon =
    action === 'terminal' ? 'terminal' : action === 'preview' ? 'browser' : 'file';
  return {
    id: `outcome:${artifact.id}`,
    title: artifact.title,
    ...(artifact.title !== artifact.value || artifact.summary
      ? { subtitle: artifact.summary || artifact.value }
      : {}),
    icon,
    action,
    target: artifact.value,
    tone: status === 'running' ? 'running' : 'muted',
  };
}

function buildAgentCounts(
  subagents: ProgressSubagentSummary[],
  fallbackRows: ProgressPopoverRow[]
): NonNullable<ProgressPopoverSection['agentCounts']> {
  if (subagents.length > 0) {
    return subagents.reduce(
      (counts, agent) => {
        if (agent.status === 'running' || agent.status === 'pending') counts.working += 1;
        else if (agent.status === 'complete') counts.done += 1;
        else if (agent.status === 'error' || agent.status === 'timeout') counts.failed += 1;
        else counts.stopped += 1;
        return counts;
      },
      { working: 0, done: 0, failed: 0, stopped: 0 }
    );
  }

  return fallbackRows.reduce(
    (counts, row) => {
      if (row.tone === 'running' || row.tone === 'waiting') counts.working += 1;
      else if (row.tone === 'error') counts.failed += 1;
      else if (row.tone === 'complete') counts.done += 1;
      else counts.stopped += 1;
      return counts;
    },
    { working: 0, done: 0, failed: 0, stopped: 0 }
  );
}

function resolveUsageSummary(
  trackedUsage: ProgressUsageSummary | null | undefined,
  runEvents: AgentRunEvent[]
): ProgressUsageSummary | null {
  const trackedTokens = (trackedUsage?.inputTokens ?? 0) + (trackedUsage?.outputTokens ?? 0);
  if (trackedTokens > 0) return trackedUsage ?? null;

  const usageEvents = runEvents.filter(
    (event) => event.kind === 'usage' && event.status === 'complete'
  );
  if (usageEvents.length === 0) return trackedUsage ?? null;

  const fromEvents = usageEvents.reduce(
    (summary, event) => ({
      inputTokens: summary.inputTokens + numericInput(event.input?.inputTokens),
      outputTokens: summary.outputTokens + numericInput(event.input?.outputTokens),
      cacheReadTokens: summary.cacheReadTokens + numericInput(event.input?.cacheReadTokens),
    }),
    { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 }
  );
  const eventTokens = fromEvents.inputTokens + fromEvents.outputTokens;
  if (eventTokens <= 0) return trackedUsage ?? null;

  return {
    ...fromEvents,
    requestCount: usageEvents.length,
    costUsd: trackedUsage?.costUsd ?? 0,
    tokenBudget: trackedUsage?.tokenBudget,
    tokensUsed:
      trackedUsage?.tokensUsed && trackedUsage.tokensUsed > 0
        ? trackedUsage.tokensUsed
        : eventTokens,
  };
}

function numericInput(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function buildSubagentRows(
  subagents: ProgressSubagentSummary[],
  language: AppSettings['language']
): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  if (subagents.length > 0) {
    return sortSubagentTasks(subagents).map((agent) => {
      const active = agent.status === 'running' || agent.status === 'pending';
      const fullDetail = agent.error || agent.result;
      return {
        id: `agent:${agent.id}`,
        title: agent.displayName,
        subtitle: agent.objective || summarizeSubagentText(fullDetail),
        detail: fullDetail,
        meta: copy.agentStatus[agent.status],
        avatarSeed: agent.id,
        subagentId: agent.id,
        cancelTaskId: active ? agent.id : undefined,
        icon:
          agent.status === 'running'
            ? 'running'
            : agent.status === 'error' || agent.status === 'timeout'
              ? 'attention'
              : agent.status === 'complete'
                ? 'check'
                : 'agents',
        tone:
          agent.status === 'running'
            ? 'running'
            : agent.status === 'pending'
              ? 'waiting'
              : agent.status === 'error' || agent.status === 'timeout'
                ? 'error'
                : agent.status === 'complete'
                  ? 'complete'
                  : 'muted',
      } satisfies ProgressPopoverRow;
    });
  }
  return [];
}

export function summarizeSubagentText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const firstLine = value
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s*/, '').trim())
    .find(Boolean);
  if (!firstLine) return undefined;
  return firstLine.length > 160 ? `${firstLine.slice(0, 159)}…` : firstLine;
}

function buildProcessRows(processes: ProgressProcessSummary[]): ProgressPopoverRow[] {
  return processes
    .filter(
      (process) =>
        process.status !== 'unavailable' &&
        (process.status !== 'idle' || Boolean(process.name) || (process.lineCount ?? 0) > 0)
    )
    .sort((left, right) => {
      const leftActive = left.status === 'running' || left.status === 'starting';
      const rightActive = right.status === 'running' || right.status === 'starting';
      return Number(rightActive) - Number(leftActive);
    })
    .map((process) => ({
      id: `process:${process.id}`,
      processId: process.id,
      title: process.name || 'Terminal',
      subtitle: process.cwd,
      icon: process.status === 'starting' ? 'running' : 'terminal',
      action: 'terminal',
      tone:
        process.status === 'running' || process.status === 'starting'
          ? 'running'
          : process.status === 'error'
            ? 'error'
            : process.status === 'exited'
              ? 'complete'
              : 'muted',
    }));
}

function buildUsageRows(
  usage: ProgressUsageSummary,
  language: AppSettings['language']
): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const used = usage.tokensUsed ?? usage.inputTokens + usage.outputTokens;
  if (used <= 0 && usage.requestCount <= 0) return [];
  return [
    {
      id: 'usage:current-task',
      title: (copy.requestCount as (count: number) => string)(usage.requestCount),
      subtitle: [
        (copy.usageTokens as (used: number, budget?: number | null) => string)(
          used,
          usage.tokenBudget
        ),
        (
          copy.usageBreakdown as (
            input: number,
            output: number,
            cache: number,
            cost: number
          ) => string
        )(usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.costUsd),
      ].join(' · '),
      icon: 'usage',
      tone:
        usage.tokenBudget && used >= usage.tokenBudget
          ? 'error'
          : usage.tokenBudget && used / usage.tokenBudget >= 0.8
            ? 'waiting'
            : 'muted',
    },
  ];
}

function buildContextRows({
  language,
  runEvents,
}: {
  language: AppSettings['language'];
  runEvents: AgentRunEvent[];
}): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const contextPack = [...runEvents].reverse().find((event) => event.contextPack)?.contextPack;
  if (!contextPack) return [];

  const { budget } = contextPack;
  const isCritical = budget.pressure === 'critical' || budget.pressure === 'over-limit';
  const rows: ProgressPopoverRow[] = [
    {
      id: `context:${contextPack.createdAt}`,
      title: (copy.contextLoaded as (count: number) => string)(budget.itemCount),
      subtitle:
        redactProgressInspectorText(contextPack.summary) ||
        (copy.tokenUsage as (estimated: number, budget: number) => string)(
          budget.estimatedTokens,
          budget.budgetTokens
        ),
      icon: 'context',
      tone: isCritical ? 'error' : budget.pressure === 'warning' ? 'waiting' : 'muted',
    },
  ];

  const compaction = contextPack.compaction;
  if (compaction && compaction.status !== 'skipped') {
    const tokenDelta =
      compaction.tokensBefore !== undefined && compaction.tokensAfter !== undefined
        ? `${compaction.tokensBefore}->${compaction.tokensAfter} tokens`
        : undefined;
    rows.push({
      id: `context-compaction:${compaction.summaryId ?? contextPack.createdAt}`,
      title: copy.compacted as string,
      subtitle: tokenDelta,
      icon: compaction.status === 'error' ? 'attention' : 'check',
      tone: compaction.status === 'error' ? 'error' : 'complete',
    });
  }

  contextPack.items.forEach((item) => {
    rows.push({
      id: `context-item:${item.id}`,
      title: redactProgressInspectorText(item.title || item.kind),
      subtitle: contextItemSubtitle(item, language),
      detail: contextItemDetail(item, language),
      contextItem: item,
      icon: item.target?.type === 'file' || item.kind === 'attachment' ? 'file' : 'context',
      tone: item.truncated ? 'waiting' : 'muted',
    });
  });

  return rows;
}

function contextItemSubtitle(item: RunContextItem, language: AppSettings['language']) {
  const path = item.target?.relativePath ?? item.target?.path ?? item.target?.rootPath;
  const t = shellCopy[language === 'zh' ? 'zh' : 'en'];
  const truncated = item.truncated ? t.truncated : undefined;
  return [
    contextItemSourceLabel(item.source, language),
    contextItemTargetLabel(item.target?.type, language),
    path,
    truncated,
    `~${item.estimatedTokens} tokens`,
  ]
    .filter((part): part is string => Boolean(part))
    .map((part) => redactProgressInspectorText(part))
    .join(' · ');
}

export function redactProgressInspectorText(value: unknown) {
  return redactRunActivityText(value);
}

export function contextItemDetail(item: RunContextItem, language: AppSettings['language']) {
  const isZh = language === 'zh';
  const target = item.target;
  const targetPath = target?.relativePath ?? target?.path ?? target?.rootPath;
  const targetParts = [
    contextItemTargetLabel(target?.type, language),
    targetPath,
    target?.sessionId,
    target?.rangeStartMessageId && target?.rangeEndMessageId
      ? `${target.rangeStartMessageId} → ${target.rangeEndMessageId}`
      : (target?.rangeStartMessageId ?? target?.rangeEndMessageId),
    target?.toolDigestId,
  ].filter((part): part is string => Boolean(part));
  const controlParts = [
    item.control?.pinned ? (isZh ? '已固定' : 'Pinned') : undefined,
    item.control?.locked ? (isZh ? '已锁定' : 'Locked') : undefined,
    item.control?.reason,
  ].filter((part): part is string => Boolean(part));
  const lines = [
    `ID: ${item.id}`,
    `${isZh ? '类型' : 'Kind'}: ${item.kind}`,
    item.source
      ? `${isZh ? '来源' : 'Source'}: ${contextItemSourceLabel(item.source, language)}`
      : undefined,
    targetParts.length ? `${isZh ? '目标' : 'Target'}: ${targetParts.join(' · ')}` : undefined,
    target?.runId ? `${isZh ? '运行' : 'Run'}: ${target.runId}` : undefined,
    target?.stepId ? `${isZh ? '步骤' : 'Step'}: ${target.stepId}` : undefined,
    `${isZh ? '预估' : 'Estimated'}: ~${item.estimatedTokens} tokens`,
    item.truncated ? (isZh ? '已截断: 是' : 'Truncated: Yes') : undefined,
    controlParts.length ? `${isZh ? '控制' : 'Control'}: ${controlParts.join(' · ')}` : undefined,
  ].filter((line): line is string => Boolean(line));
  return lines.map((line) => redactProgressInspectorText(line)).join('\n');
}

function contextItemSourceLabel(source: string | undefined, language: AppSettings['language']) {
  if (!source) return undefined;
  const labels: Record<string, string> = {
    'explicit-path': tLang(language, 'shell.progress.sourceExplicitPath'),
    'recent-open-file': tLang(language, 'shell.progress.sourceRecentFile'),
    tool_digests: tLang(language, 'shell.progress.sourceToolDigest'),
    'current-turn': tLang(language, 'shell.progress.sourceCurrentTurn'),
    'new-cc/context-engine': tLang(language, 'shell.progress.sourceContextEngine'),
  };
  return labels[source] ?? source;
}

function contextItemTargetLabel(
  targetType: NonNullable<RunContextItem['target']>['type'] | undefined,
  language: AppSettings['language']
) {
  if (!targetType) return undefined;
  const labels: Record<string, string> = {
    file: tLang(language, 'shell.progress.targetFile'),
    workspace: tLang(language, 'shell.progress.targetWorkspace'),
    session: tLang(language, 'shell.progress.targetSession'),
    'message-range': tLang(language, 'shell.progress.targetMessageRange'),
    tool: tLang(language, 'shell.progress.targetTool'),
    'current-turn': tLang(language, 'shell.progress.sourceCurrentTurn'),
  };
  return labels[targetType] ?? String(targetType);
}

interface BuildProgressRowsInput {
  language: AppSettings['language'];
  taskProgress?: TaskProgressList;
}

function buildProgressRows({
  language,
  taskProgress,
}: BuildProgressRowsInput): ProgressPopoverRow[] {
  if (!taskProgress?.steps.length) return [];
  return taskProgress.steps.map((step) => rowFromTaskProgressStep(step, language));
}

function rowFromTaskProgressStep(
  step: TaskProgressStep,
  language: AppSettings['language']
): ProgressPopoverRow {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  return {
    id: `task:${step.id}`,
    title: step.title,
    meta: copy.planStatus[step.status],
    icon:
      step.status === 'running'
        ? 'running'
        : step.status === 'complete'
          ? 'check'
          : step.status === 'error'
            ? 'attention'
            : 'pending',
    tone:
      step.status === 'running'
        ? 'running'
        : step.status === 'complete'
          ? 'complete'
          : step.status === 'error'
            ? 'error'
            : 'muted',
  };
}

interface BuildOutputRowsInput {
  language: AppSettings['language'];
  runEvents: AgentRunEvent[];
  statusDigest: RunStatusDigest;
}

function buildOutputRows({
  language,
  runEvents,
  statusDigest,
}: BuildOutputRowsInput): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const rows: ProgressPopoverRow[] = [];
  const structuredRows = buildStructuredOutputRows(runEvents, language);
  if (structuredRows.length > 0) return dedupeRows(structuredRows);

  const items = [statusDigest.attention, ...statusDigest.highlights, statusDigest.outcome].filter(
    (item): item is RunStatusDigestItem => Boolean(item)
  );

  items.forEach((item) => {
    if (item.diffSummary?.hasChanges) {
      rows.push({
        id: `diff:${item.id}`,
        title: formatRunDiffSummary(item.diffSummary, language),
        subtitle: digestDisplayText(item.titleKey, item.title, language),
        icon: 'file',
        action: 'changes',
        tone: 'muted',
      });
    }

    item.targets?.forEach((target, index) => {
      const row = targetToOutputRow(target, `${item.id}:${index}`, item);
      if (row) rows.push(row);
    });
  });

  if (
    rows.length === 0 &&
    statusDigest.outcome?.summary &&
    !isCharCountSummary(statusDigest.outcome.summary)
  ) {
    const summary = compactHumanRunSummary(statusDigest.outcome.summary);
    if (summary) {
      rows.push({
        id: 'outcome-summary',
        title: copy.latestOutput as string,
        subtitle: summary,
        icon: 'file',
        action: resolveProgressPopoverAction(statusDigest.outcome),
        tone: 'muted',
      });
    }
  }

  return dedupeRows(rows);
}

function buildStructuredOutputRows(
  runEvents: AgentRunEvent[],
  language: AppSettings['language']
): ProgressPopoverRow[] {
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const rows: ProgressPopoverRow[] = [];

  runEvents.forEach((event) => {
    const item = event.turnItem;
    if (!item || item.type === 'task-plan') return;

    const diffSummary = item.diffSummary ?? event.diffSummary;
    if (diffSummary?.hasChanges) {
      rows.push({
        id: `turn-diff:${item.itemId}`,
        title: formatRunDiffSummary(diffSummary, language),
        subtitle: displayText(item.title || event.title),
        icon: 'file',
        action: 'changes',
        tone: 'muted',
      });
    }

    item.artifacts?.forEach((artifact, index) => {
      const row = turnTargetToOutputRow(artifact.target, `${item.itemId}:artifact:${index}`, {
        fallbackTitle: artifact.title,
        subtitle: artifact.summary,
      });
      if (row) rows.push(row);
    });

    const targets = [item.target, ...(item.targets ?? [])].filter(
      (target): target is AgentTurnItemTarget => Boolean(target)
    );
    targets.forEach((target, index) => {
      const row = turnTargetToOutputRow(target, `${item.itemId}:target:${index}`);
      if (row) rows.push(row);
    });

    if (
      item.type === 'outcome' &&
      item.summary &&
      !diffSummary?.hasChanges &&
      !isCharCountSummary(item.summary)
    ) {
      const summary = compactHumanRunSummary(item.summary);
      if (summary) {
        rows.push({
          id: `turn-outcome:${item.itemId}`,
          title: copy.latestOutput as string,
          subtitle: summary,
          icon: 'file',
          tone: 'muted',
        });
      }
    }
  });

  return rows;
}

function turnTargetToOutputRow(
  target: AgentTurnItemTarget,
  id: string,
  options: { fallbackTitle?: string; subtitle?: string } = {}
): ProgressPopoverRow | undefined {
  if (target.type === 'text' || target.type === 'progress') return undefined;

  const title = compactSummary(options.fallbackTitle || target.title || target.value);
  if (!title) return undefined;
  const subtitle =
    options.subtitle ||
    (target.title && target.title !== target.value ? compactSummary(target.value) : undefined);

  if (target.type === 'url' || target.type === 'preview') {
    return {
      id: `turn-output:${id}:${title}`,
      title,
      subtitle,
      icon: 'browser',
      action: 'preview',
      tone: 'muted',
    };
  }

  if (target.type === 'terminal') {
    return {
      id: `turn-output:${id}:${title}`,
      title,
      subtitle,
      icon: 'terminal',
      action: 'terminal',
      tone: 'muted',
    };
  }

  return {
    id: `turn-output:${id}:${title}`,
    title,
    subtitle,
    icon: 'file',
    action: 'changes',
    tone: 'muted',
  };
}

function targetToOutputRow(
  target: string,
  id: string,
  sourceItem?: Pick<RunStatusDigestItem, 'kind' | 'diffSummary' | 'targets'>
): ProgressPopoverRow | undefined {
  const value = compactSummary(target);
  if (!value) return undefined;
  const isUrl = /^https?:\/\//i.test(value);
  const isCommand = sourceItem?.kind === 'command';

  return {
    id: `output:${id}:${value}`,
    title: value,
    icon: isUrl ? 'browser' : isCommand ? 'terminal' : 'file',
    action: isUrl ? 'preview' : isCommand ? 'terminal' : resolveProgressPopoverAction(sourceItem),
    tone: 'muted',
  };
}

function dedupeRows(rows: ProgressPopoverRow[]): ProgressPopoverRow[] {
  const seen = new Set<string>();
  const result: ProgressPopoverRow[] = [];

  rows.forEach((row) => {
    const key = `${row.title.toLowerCase()}|${row.subtitle?.toLowerCase() ?? ''}|${row.icon}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(row);
  });

  return result;
}
