import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, Copy, ExternalLink } from 'lucide-react';
import type {
  RunEventReadState,
  TimelineArtifact,
  TimelineExplorerView,
} from '../../../../features/run-activity';
import { focusExplorerOrigin } from './explorer-focus';
import { copyText } from '../../../../shared/utils';

interface SubagentDetail {
  role?: string;
  objective?: string;
  summary?: string;
  output?: string;
  startedAt?: Date;
  completedAt?: Date;
}

interface TimelineTabProps {
  language: 'zh' | 'en';
  view: TimelineExplorerView;
  readState?: RunEventReadState;
  onRetry?: () => void;
  selectedEventKey?: string;
  focusRequest?: number;
  subagentDetails?: ReadonlyMap<string, SubagentDetail>;
  onSelectionChange: (eventKey?: string) => void;
  onOpenArtifact?: (artifact: TimelineArtifact) => void;
}

export function TimelineTab({
  language,
  view,
  readState = { status: 'ready' },
  onRetry,
  selectedEventKey,
  focusRequest,
  subagentDetails,
  onSelectionChange,
  onOpenArtifact,
}: TimelineTabProps) {
  const isZh = language === 'zh';
  const containerRef = useRef<HTMLElement | null>(null);
  const detailTitleRef = useRef<HTMLHeadingElement | null>(null);
  const returnEventKeyRef = useRef<string | undefined>(undefined);
  const selectedEvent = useMemo(
    () => view.events.find((event) => event.key === selectedEventKey),
    [selectedEventKey, view.events]
  );
  const resolvedSelectedEventKey = selectedEvent?.key;
  const hasLastGood = view.events.length > 0;

  useEffect(() => {
    if (!resolvedSelectedEventKey) return;
    returnEventKeyRef.current = resolvedSelectedEventKey;
    detailTitleRef.current?.focus();
  }, [focusRequest, resolvedSelectedEventKey]);

  const restoreList = () => {
    const eventKey = returnEventKeyRef.current ?? selectedEvent?.key;
    onSelectionChange(undefined);
    if (!eventKey || typeof window === 'undefined') return;
    const restore = () => {
      focusExplorerOrigin(
        containerRef.current?.querySelectorAll<HTMLButtonElement>('[data-timeline-event-key]') ??
          [],
        'timelineEventKey',
        eventKey
      );
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(restore);
    else window.setTimeout(restore, 0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !selectedEvent) return;
    event.preventDefault();
    event.stopPropagation();
    restoreList();
  };

  if (!hasLastGood && (readState.status === 'loading' || readState.status === 'error')) {
    return (
      <section
        data-timeline-explorer
        data-timeline-read-state={readState.status}
        role="status"
        className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-xs text-text-300"
      >
        <p>{readState.error ?? (isZh ? '正在加载时间线…' : 'Loading timeline…')}</p>
        {readState.status === 'error' && onRetry ? (
          <button type="button" onClick={onRetry} className="rounded-md bg-control px-3 py-1.5">
            {isZh ? '重试' : 'Retry'}
          </button>
        ) : null}
      </section>
    );
  }

  return (
    <section
      ref={containerRef}
      data-timeline-explorer
      data-timeline-read-state={readState.status}
      className="flex h-full min-h-0 flex-col overflow-hidden text-[12px] text-text-300"
      onKeyDown={handleKeyDown}
    >
      {readState.status === 'stale' ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-warning/30 bg-warning/5 px-3 py-2 text-[11px] text-warning"
        >
          <span>{readState.error ?? (isZh ? '时间线可能已过期。' : 'Timeline may be stale.')}</span>
          {onRetry ? (
            <button type="button" onClick={onRetry}>
              {isZh ? '重试' : 'Retry'}
            </button>
          ) : null}
        </div>
      ) : null}
      {selectedEvent ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <header className="flex min-h-11 items-center gap-2 border-b border-border-subtle px-2 py-2">
            <button
              type="button"
              onClick={restoreList}
              aria-label={isZh ? '返回时间线' : 'Back to timeline'}
              title={isZh ? '返回时间线' : 'Back to timeline'}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline-2"
            >
              <ChevronLeft size={14} />
            </button>
            <h2
              ref={detailTitleRef}
              tabIndex={-1}
              data-timeline-detail-key={selectedEvent.key}
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-100 outline-none"
            >
              {selectedEvent.title}
            </h2>
          </header>
          <div className="space-y-4 px-3 py-3">
            {/^subagent(?:\.|$)/.test(selectedEvent.kind) ? (
              <SubagentDetailCard
                key={selectedEvent.key}
                isZh={isZh}
                event={selectedEvent}
                detail={subagentDetails?.get(selectedEvent.key)}
              />
            ) : (
              <>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-text-300">
                  <span>{selectedEvent.status}</span>
                  <span>{selectedEvent.kind}</span>
                  <span>{formatTimelineTime(selectedEvent.timestamp)}</span>
                  {selectedEvent.eventType ? <span>{selectedEvent.eventType}</span> : null}
                </div>
                {selectedEvent.summary ? (
                  <p className="whitespace-pre-wrap break-words text-text-300">
                    {selectedEvent.summary}
                  </p>
                ) : null}
                {selectedEvent.detail ? (
                  <pre className="whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-control/35 p-3 font-mono text-[11px] leading-5 text-text-300">
                    {selectedEvent.detail}
                  </pre>
                ) : null}
              </>
            )}
            {selectedEvent.artifacts.length ? (
              <section>
                <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-text-300">
                  {isZh ? '关联产物' : 'Linked artifacts'}
                </h3>
                <div role="list" className="space-y-1">
                  {selectedEvent.artifacts.map((artifact) => {
                    const kindLabel = artifactKindLabel(artifact.kind, isZh);
                    return (
                      <div key={artifact.id} role="listitem">
                        <button
                          type="button"
                          onClick={() => onOpenArtifact?.(artifact)}
                          disabled={!onOpenArtifact}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-control-hover/70 focus-visible:outline-2 disabled:opacity-60"
                        >
                          <span className="sr-only">{isZh ? '打开' : 'Open'}</span>{' '}
                          <span className="min-w-0 flex-1 truncate text-text-200">
                            {artifact.label}
                          </span>{' '}
                          <span className="text-[10px] uppercase text-text-300">{kindLabel}</span>
                          <ExternalLink size={12} className="text-text-300" aria-hidden />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <header className="shrink-0 border-b border-border-subtle px-3 py-3">
            <h2 className="text-[13px] font-medium text-text-100">
              {isZh ? '完整运行时间线' : 'Full run timeline'}
            </h2>
            <p className="mt-1 text-[11px] text-text-300">
              {isZh
                ? `保留 ${view.events.length} 个逻辑事件`
                : `${view.events.length} retained logical events`}
            </p>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
            {view.events.length ? (
              <div
                role="list"
                aria-label={isZh ? '运行事件' : 'Run events'}
                className="space-y-0.5"
              >
                {view.events.map((event) => (
                  <div key={event.key} role="listitem">
                    <button
                      type="button"
                      data-timeline-event-key={event.key}
                      onClick={() => onSelectionChange(event.key)}
                      className="grid w-full grid-cols-[8px_1fr_auto] items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-control-hover/70 focus-visible:outline-2"
                    >
                      <span
                        aria-hidden
                        data-timeline-status-marker
                        className={`mt-1.5 h-1.5 w-1.5 rounded-full ${event.status === 'error' ? 'bg-danger' : event.status === 'running' ? 'bg-warning' : 'bg-success'}`}
                      />
                      <span className="sr-only">{timelineStatusText(event.status, isZh)}</span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-text-200">
                          {event.title}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-text-300">
                          {[event.kind, event.toolName, event.stepId].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="text-[10px] tabular-nums text-text-300">
                        {formatTimelineTime(event.timestamp)}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="px-3 py-8 text-center text-xs text-text-300">
                {isZh
                  ? '当前运行还没有保留事件。'
                  : 'No retained events are available for this run.'}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

const subagentStatus = {
  running: { en: 'Running', zh: '运行中', className: 'bg-accent/10 text-accent' },
  complete: { en: 'Completed', zh: '已完成', className: 'bg-success/10 text-success' },
  error: { en: 'Failed', zh: '失败', className: 'bg-danger/10 text-danger' },
} as const;

function SubagentDetailCard({
  isZh,
  event,
  detail,
}: {
  isZh: boolean;
  event: TimelineExplorerView['events'][number];
  detail?: SubagentDetail;
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const status = subagentStatus[event.status];
  const timestamp = detail?.startedAt ?? detail?.completedAt ?? event.timestamp;
  const duration =
    detail?.startedAt && detail.completedAt ? +detail.completedAt - +detail.startedAt : undefined;
  const summary = detail?.summary ?? event.summary;
  const output = detail?.output ?? event.detail ?? summary;
  const copyLabel =
    copyState === 'copied'
      ? isZh
        ? '已复制'
        : 'Copied'
      : copyState === 'failed'
        ? isZh
          ? '复制失败'
          : 'Copy failed'
        : isZh
          ? '复制'
          : 'Copy';

  return (
    <section className="space-y-4 rounded-lg border border-border-subtle bg-control/20 p-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${status.className}`}>
          {isZh ? status.zh : status.en}
        </span>
        {detail?.role ? <span className="font-medium text-text-100">{detail.role}</span> : null}
        <time dateTime={timestamp.toISOString()} className="tabular-nums text-text-300">
          {timestamp.toLocaleString(isZh ? 'zh-CN' : 'en-US', {
            dateStyle: 'medium',
            timeStyle: 'medium',
          })}
        </time>
        {duration !== undefined && duration >= 0 ? (
          <span className="tabular-nums text-text-300">
            {new Intl.NumberFormat(isZh ? 'zh-CN' : 'en-US', {
              style: 'unit',
              unit: 'second',
              unitDisplay: 'long',
              maximumFractionDigits: 1,
            }).format(duration / 1000)}
          </span>
        ) : null}
      </div>
      {detail?.objective ? (
        <section>
          <h3 className="mb-1 font-medium text-text-100">{isZh ? '任务目标' : 'Objective'}</h3>
          <p className="whitespace-pre-wrap break-words">{detail.objective}</p>
        </section>
      ) : null}
      {output ? (
        <section>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h3 className="font-medium text-text-100">{isZh ? '结果' : 'Result'}</h3>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:outline-2"
              onClick={async () => setCopyState((await copyText(output)) ? 'copied' : 'failed')}
            >
              <Copy size={12} aria-hidden="true" />
              <span aria-live="polite">{copyLabel}</span>
            </button>
          </div>
          {summary && summary !== output ? (
            <p className="mb-2 whitespace-pre-wrap break-words">{summary}</p>
          ) : null}
          <pre className="whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-panel p-2.5 font-mono text-[11px] leading-5">
            {output}
          </pre>
        </section>
      ) : null}
    </section>
  );
}

function formatTimelineTime(value: Date) {
  return value.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function artifactKindLabel(kind: TimelineArtifact['kind'], isZh: boolean) {
  if (kind === 'file') return isZh ? '文件' : 'file';
  if (kind === 'review') return isZh ? '审查' : 'review';
  if (kind === 'preview') return isZh ? '预览' : 'preview';
  return isZh ? '终端' : 'terminal';
}

function timelineStatusText(
  status: TimelineExplorerView['events'][number]['status'],
  isZh: boolean
) {
  if (isZh) {
    if (status === 'running') return '状态：运行中';
    if (status === 'error') return '状态：错误';
    return '状态：已完成';
  }
  if (status === 'running') return 'Status: Running';
  if (status === 'error') return 'Status: Error';
  return 'Status: Complete';
}
