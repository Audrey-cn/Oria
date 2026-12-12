import { useEffect, useRef, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { AgentRunEvent, RunContextItem } from '../../../entities/run';
import {
  compactHumanRunSummary,
  describeEvent,
  getRunEventStepKey,
  type RunStatusDigest,
  type RunStatusDigestItem,
  type TaskProgressList,
} from '../../../features/run-activity';
import { displayText } from '../../../shared/utils';
import { digestDisplayText, shellCopy } from './shell.utils';
import {
  contextItemDetail,
  progressPopoverCopy,
  redactProgressInspectorText,
} from './ProgressSteps';
import {
  SummaryPanelItemButton,
  SummaryPanelItemLabel,
  SummaryPanelItemLeading,
  SummaryPanelItemMeta,
  SummaryPanelSection,
} from './SummaryPanelPrimitives';

export interface ProgressActivityEventDetail {
  kind?: string;
  eventType?: AgentRunEvent['eventType'];
  runId?: string;
  stepId?: string;
  toolName?: string;
  detail?: string;
  targets: string[];
  contextItems: RunContextItem[];
}

export interface ProgressPopoverActivityDetailRow {
  id: string;
  title: string;
  subtitle?: string;
  time: string;
  status: AgentRunEvent['status'] | 'pending';
  selected: boolean;
  stepIds: string[];
  detail?: ProgressActivityEventDetail;
}

export function buildActivityDetailRows({
  activeEventId,
  language,
  runEvents,
  statusDigest,
  taskProgress,
}: {
  activeEventId?: string;
  language: AppSettings['language'];
  runEvents: AgentRunEvent[];
  statusDigest: RunStatusDigest;
  taskProgress?: TaskProgressList;
}): ProgressPopoverActivityDetailRow[] {
  const compactedEvents = compactProgressActivityEvents(runEvents);
  const visibleEvents = compactedEvents;
  const resolvedActiveEvent = resolveActiveEvent(compactedEvents, runEvents, activeEventId);
  const rows =
    resolvedActiveEvent && !visibleEvents.some((event) => event.id === resolvedActiveEvent.id)
      ? [resolvedActiveEvent, ...visibleEvents]
      : visibleEvents;

  const eventRows = rows.map((event) => {
    const readable = describeEvent(event, event.status);
    const targets = [event.turnItem?.target, ...(event.turnItem?.targets ?? [])]
      .filter((target): target is NonNullable<typeof target> => Boolean(target))
      .map((target) => redactProgressInspectorText(target.title || target.value));
    return {
      id: event.id,
      title: redactProgressInspectorText(
        digestDisplayText(readable.titleKey, readable.title, language)
      ),
      subtitle: redactProgressInspectorText(
        compactHumanRunSummary(digestDisplayText(readable.summaryKey, readable.summary, language))
      ),
      time: formatActivityTime(event.timestamp),
      status: event.status,
      selected: event.id === resolvedActiveEvent?.id,
      stepIds: [getRunEventStepKey(event)],
      detail: {
        kind: event.kind,
        eventType: event.eventType,
        runId: event.runId,
        stepId: event.stepId,
        toolName: event.toolName,
        detail: redactProgressInspectorText(event.error ?? event.detail ?? event.result),
        targets,
        contextItems: event.contextPack?.items ?? [],
      },
    };
  });

  if (eventRows.length > 0) return eventRows;

  if (taskProgress?.steps.length) {
    return taskProgress.steps.map((step) => ({
      id: `task:${step.id}`,
      title: redactProgressInspectorText(step.title),
      time: '',
      status: step.status,
      selected: false,
      stepIds: [step.id],
      detail: {
        kind: 'plan',
        stepId: step.id,
        targets: [],
        contextItems: [],
      },
    }));
  }

  const digestRows = [statusDigest.current, ...statusDigest.highlights, statusDigest.outcome]
    .filter((item): item is RunStatusDigestItem => Boolean(item))
    .map((item) => ({
      id: `digest:${item.id}`,
      title: redactProgressInspectorText(digestDisplayText(item.titleKey, item.title, language)),
      subtitle: redactProgressInspectorText(
        compactHumanRunSummary(digestDisplayText(item.summaryKey, item.summary, language))
      ),
      time: '',
      status: item.status,
      selected: false,
      stepIds: [],
      detail: {
        kind: item.kind,
        targets: (item.targets ?? []).map((target) => redactProgressInspectorText(target)),
        contextItems: [],
      },
    }));

  if (digestRows.length > 0) return digestRows;

  return [
    {
      id: 'activity-empty',
      title: shellCopy[language === 'zh' ? 'zh' : 'en'].noActivity,
      subtitle: shellCopy[language === 'zh' ? 'zh' : 'en'].noActivityDesc,
      time: '',
      status: 'pending' as const,
      selected: false,
      stepIds: [],
    },
  ];
}

function resolveActiveEvent(
  compactedEvents: AgentRunEvent[],
  runEvents: AgentRunEvent[],
  activeEventId?: string
) {
  if (!activeEventId) return undefined;
  return (
    compactedEvents.find((event) => event.id === activeEventId) ??
    runEvents.find((event) => event.id === activeEventId) ??
    [...compactedEvents]
      .reverse()
      .find((event) => event.stepId === activeEventId || event.runId === activeEventId)
  );
}

export function compactProgressActivityEvents(runEvents: AgentRunEvent[]): AgentRunEvent[] {
  const rows = new Map<string, AgentRunEvent>();
  const order: string[] = [];

  runEvents.forEach((event) => {
    const key = activityEventKey(event);
    if (!rows.has(key)) order.push(key);
    rows.set(key, event);
  });

  return order
    .map((key) => rows.get(key))
    .filter((event): event is AgentRunEvent => Boolean(event));
}

function activityEventKey(event: AgentRunEvent): string {
  const itemId = event.turnItem?.itemId;
  if (itemId) return `item:${itemId}`;
  if (event.stepId) return `step:${event.stepId}`;
  if (event.toolUseId) return `tool:${event.toolUseId}`;
  return event.id;
}

function formatActivityTime(value?: Date | string) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

interface ProgressPopoverActivityDetailsProps {
  hideLabel: string;
  isOpen: boolean;
  onToggle: () => void;
  rows: ProgressPopoverActivityDetailRow[];
  showLabel: string;
  title: string;
  onSelectRow?: (row: ProgressPopoverActivityDetailRow) => void;
}

export function ProgressPopoverActivityDetails({
  hideLabel,
  isOpen,
  onToggle,
  rows,
  showLabel,
  title,
  onSelectRow,
}: ProgressPopoverActivityDetailsProps) {
  const detailRef = useRef<HTMLDivElement | null>(null);
  const lastRowId = rows.at(-1)?.id;

  useEffect(() => {
    if (!isOpen || !detailRef.current) return;
    detailRef.current.scrollTop = detailRef.current.scrollHeight;
  }, [isOpen, lastRowId, rows.length]);

  return (
    <SummaryPanelSection data-status-inspector-activity>
      <SummaryPanelItemButton
        onClick={onToggle}
        aria-expanded={isOpen}
        data-status-inspector-activity-toggle
      >
        <SummaryPanelItemLeading>
          <Clock size={16} />
        </SummaryPanelItemLeading>
        <SummaryPanelItemLabel className="text-text-100">
          {isOpen ? hideLabel : showLabel}
        </SummaryPanelItemLabel>
        <SummaryPanelItemMeta className="gap-2">
          <span className="flex size-5 items-center justify-center rounded-full border border-border-subtle text-[11px] tabular-nums">
            {rows.length}
          </span>
          <ChevronRight size={12} className={`transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        </SummaryPanelItemMeta>
      </SummaryPanelItemButton>
      {isOpen ? (
        <div
          ref={detailRef}
          className="mt-1 space-y-0.5 pb-1"
          data-status-inspector-activity-detail
        >
          <div className="px-1 py-1 text-[11px] font-medium uppercase tracking-wider text-text-500">
            {title}
          </div>
          <div role="list" className="space-y-0.5">
            {rows.map((row) => (
              <div key={row.id} role="listitem">
                <button
                  type="button"
                  onClick={() => onSelectRow?.(row)}
                  aria-current={row.selected ? 'true' : undefined}
                  data-status-inspector-activity-row={row.id}
                  data-status-inspector-activity-selected={row.selected ? 'true' : 'false'}
                  data-status-inspector-focus-row={row.id}
                  className={`grid w-full grid-cols-[14px_1fr_auto] items-start gap-2 rounded-md px-1.5 py-1.5 text-left text-xs leading-4 transition-colors hover:bg-control-hover/70 focus-visible:outline-2 focus-visible:outline-offset-1 ${
                    row.selected ? 'bg-control/45 text-text-100' : 'text-text-300'
                  }`}
                >
                  <span className="mt-1.5 flex h-1.5 w-1.5 rounded-full">
                    <span className={`h-1.5 w-1.5 rounded-full ${activityStatusDot(row.status)}`} />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{displayText(row.title)}</span>
                    {row.subtitle ? (
                      <span className="mt-0.5 block truncate text-[11px] text-text-500">
                        {displayText(row.subtitle)}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-[11px] text-text-500">{row.time}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </SummaryPanelSection>
  );
}

const activityKindLabels: Record<string, { zh: string; en: string }> = {
  approval: { zh: '审批', en: 'Approval' },
  artifact: { zh: '产物', en: 'Artifact' },
  attention: { zh: '需要处理', en: 'Needs attention' },
  browser: { zh: '浏览器', en: 'Browser' },
  cancelled: { zh: '取消', en: 'Cancellation' },
  changes: { zh: '文件变更', en: 'File changes' },
  command: { zh: '命令', en: 'Command' },
  complete: { zh: '完成', en: 'Completion' },
  current: { zh: '当前步骤', en: 'Current step' },
  diff: { zh: '文件变更', en: 'File changes' },
  done: { zh: '完成', en: 'Completion' },
  edit: { zh: '编辑', en: 'Edit' },
  error: { zh: '错误', en: 'Error' },
  evidence: { zh: '证据', en: 'Evidence' },
  fallback: { zh: '备用模型', en: 'Fallback model' },
  guardrail: { zh: '安全检查', en: 'Safety check' },
  inspect: { zh: '检查', en: 'Inspection' },
  memory: { zh: '记忆', en: 'Memory' },
  model: { zh: '模型', en: 'Model' },
  'model-call': { zh: '模型调用', en: 'Model call' },
  outcome: { zh: '运行结果', en: 'Outcome' },
  plan: { zh: '计划', en: 'Plan' },
  preview: { zh: '预览', en: 'Preview' },
  proposal: { zh: '提案', en: 'Proposal' },
  review: { zh: '审查', en: 'Review' },
  'session-end': { zh: '会话结束', en: 'Session end' },
  skill: { zh: '技能', en: 'Skill' },
  subagent: { zh: '子代理', en: 'Subagent' },
  summary: { zh: '摘要', en: 'Summary' },
  terminal: { zh: '终端', en: 'Terminal' },
  thinking: { zh: '思考', en: 'Thinking' },
  tool: { zh: '工具', en: 'Tool' },
  'tool-gateway': { zh: '工具网关', en: 'Tool gateway' },
  usage: { zh: '用量', en: 'Usage' },
};

function activityStatusLabel(status: string, locale: 'zh' | 'en'): string {
  const { planStatus } = progressPopoverCopy[locale];
  switch (status) {
    case 'running':
    case 'pending':
      return planStatus[status];
    case 'complete':
    case 'completed':
    case 'done':
      return planStatus.complete;
    case 'error':
    case 'failed':
      return planStatus.error;
    default:
      return locale === 'zh' ? '未知状态' : 'Unknown status';
  }
}

export function ActivityEventDetailView({
  language,
  row,
  onBack,
  onOpenContextItem,
}: {
  language: AppSettings['language'];
  row: ProgressPopoverActivityDetailRow;
  onBack: () => void;
  onOpenContextItem?: (item: RunContextItem) => void;
}) {
  const isZh = language === 'zh';
  const locale = isZh ? 'zh' : 'en';
  const detail = row.detail;
  const kind = detail?.kind;
  const statusLabel = activityStatusLabel(row.status, locale);
  const otherKindLabel = isZh ? '其他' : 'Other';
  const kindLabel =
    kind && Object.hasOwn(activityKindLabels, kind)
      ? activityKindLabels[kind][locale]
      : otherKindLabel;
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onBack();
  };

  return (
    <section
      data-status-inspector-event-detail
      className="min-h-full text-[13px] leading-5 text-text-300"
      onKeyDown={handleKeyDown}
    >
      <header className="flex min-h-12 items-center gap-2 border-b border-border-subtle px-2 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={isZh ? '返回摘要' : 'Back to summary'}
          title={isZh ? '返回摘要' : 'Back to summary'}
          data-status-inspector-action="back-to-summary"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-2 focus-visible:outline-offset-1"
        >
          <ChevronLeft size={14} />
        </button>
        <span className="min-w-0 flex-1 truncate font-medium text-text-100">
          {displayText(row.title)}
        </span>
        <span className="shrink-0 text-[11px] text-text-500">{row.time}</span>
      </header>

      <div className="space-y-4 px-2 py-3">
        {row.subtitle ? (
          <p className="whitespace-pre-wrap break-words text-text-300">
            {displayText(row.subtitle)}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-500">
          <span>{isZh ? `状态: ${statusLabel}` : `Status: ${statusLabel}`}</span>
          {kind ? <span>{isZh ? `类型: ${kindLabel}` : `Kind: ${kindLabel}`}</span> : null}
          {detail?.eventType ? <span>{detail.eventType}</span> : null}
        </div>

        {detail?.toolName ? (
          <p className="whitespace-pre-wrap break-words text-xs text-text-400">
            {isZh ? `工具: ${detail.toolName}` : `Tool: ${detail.toolName}`}
          </p>
        ) : null}

        {detail?.runId || detail?.stepId ? (
          <details key={row.id}>
            <summary className="cursor-pointer text-xs font-medium text-text-500 hover:text-text-200">
              {isZh ? '技术详情' : 'Technical details'}
            </summary>
            <div className="mt-1 space-y-1 whitespace-pre-wrap break-words text-xs text-text-400">
              {detail.runId ? (
                <div>{isZh ? `运行: ${detail.runId}` : `Run: ${detail.runId}`}</div>
              ) : null}
              {detail.stepId ? (
                <div>{isZh ? `步骤: ${detail.stepId}` : `Step: ${detail.stepId}`}</div>
              ) : null}
            </div>
          </details>
        ) : null}

        {detail?.targets?.length ? (
          <section>
            <h3 className="mb-1 text-xs font-medium text-text-500">{isZh ? '目标' : 'Targets'}</h3>
            <p className="whitespace-pre-wrap break-words text-xs text-text-400">
              {detail.targets.join('\n')}
            </p>
          </section>
        ) : null}

        {detail?.detail ? (
          <section>
            <h3 className="mb-1 text-xs font-medium text-text-500">
              {isZh ? '事件详情' : 'Event detail'}
            </h3>
            <p className="whitespace-pre-wrap break-words text-xs text-text-400">{detail.detail}</p>
          </section>
        ) : null}

        {detail?.contextItems?.length ? (
          <section>
            <h3 className="mb-1 text-xs font-medium text-text-500">
              {isZh ? '上下文' : 'Context'}
            </h3>
            <div role="list" className="space-y-1">
              {detail.contextItems.map((item) => {
                const content = (
                  <>
                    <span className="block font-medium text-text-300">
                      {redactProgressInspectorText(item.title || item.kind)}
                    </span>
                    <span className="mt-0.5 block whitespace-pre-wrap break-words text-[11px] text-text-500">
                      {contextItemDetail(item, language)}
                    </span>
                  </>
                );
                return (
                  <div key={item.id} role="listitem">
                    {onOpenContextItem ? (
                      <button
                        type="button"
                        onClick={() => onOpenContextItem(item)}
                        data-status-inspector-action="open-context-item"
                        className="w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-control-hover/70 focus-visible:outline-2 focus-visible:outline-offset-1"
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="px-2 py-1.5">{content}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </section>
  );
}

function activityStatusDot(status: AgentRunEvent['status'] | 'pending') {
  if (status === 'running') return 'bg-warning/70';
  if (status === 'error') return 'bg-danger';
  if (status === 'pending') return 'bg-border';
  return 'bg-success';
}
