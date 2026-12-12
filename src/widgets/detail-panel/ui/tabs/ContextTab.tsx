import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { ChevronLeft, LockKeyhole, Pin } from 'lucide-react';
import {
  redactRunActivityText,
  resolveContextBudgetDisplay,
  type ActiveModelContext,
  type ContextExplorerView,
  type RunEventReadState,
} from '../../../../features/run-activity';
import { focusExplorerOrigin } from './explorer-focus';

interface ContextTabProps {
  language: 'zh' | 'en';
  view?: ContextExplorerView;
  activeModelContext?: ActiveModelContext;
  readState?: RunEventReadState;
  onRetry?: () => void;
  selectedItemId?: string;
  focusRequest?: number;
  onSelectionChange: (itemId?: string) => void;
}

export function ContextTab({
  language,
  view,
  activeModelContext,
  readState = { status: 'ready' },
  onRetry,
  selectedItemId,
  focusRequest,
  onSelectionChange,
}: ContextTabProps) {
  const isZh = language === 'zh';
  const containerRef = useRef<HTMLElement | null>(null);
  const detailTitleRef = useRef<HTMLHeadingElement | null>(null);
  const returnItemIdRef = useRef<string | undefined>(undefined);
  const selectedItem = useMemo(
    () => view?.items.find((item) => item.id === selectedItemId),
    [selectedItemId, view]
  );
  const resolvedSelectedItemId = selectedItem?.id;

  useEffect(() => {
    if (!resolvedSelectedItemId) return;
    returnItemIdRef.current = resolvedSelectedItemId;
    detailTitleRef.current?.focus();
  }, [focusRequest, resolvedSelectedItemId]);

  const restoreList = () => {
    const itemId = returnItemIdRef.current ?? selectedItem?.id;
    onSelectionChange(undefined);
    if (!itemId || typeof window === 'undefined') return;
    const restore = () => {
      focusExplorerOrigin(
        containerRef.current?.querySelectorAll<HTMLButtonElement>('[data-context-item-id]') ?? [],
        'contextItemId',
        itemId
      );
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(restore);
    else window.setTimeout(restore, 0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !selectedItem) return;
    event.preventDefault();
    event.stopPropagation();
    restoreList();
  };

  if (!view) {
    if (readState.status === 'loading' || readState.status === 'error') {
      return (
        <section
          data-context-explorer
          data-context-read-state={readState.status}
          role="status"
          className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-xs text-text-300"
        >
          <p>{readState.error ?? (isZh ? '正在加载上下文…' : 'Loading context…')}</p>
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
        data-context-explorer
        data-context-read-state={readState.status}
        className="flex h-full flex-col gap-4 px-3 py-3 text-xs text-text-300"
      >
        {activeModelContext ? (
          <ActiveModelSummary language={language} context={activeModelContext} />
        ) : null}
        <p className="flex flex-1 items-center justify-center px-3 text-center">
          {isZh ? '当前运行还没有上下文快照。' : 'No context snapshot is available for this run.'}
        </p>
      </section>
    );
  }

  const budget = resolveContextBudgetDisplay(
    {
      version: 1,
      createdAt: view.createdAt,
      summary: view.summary,
      model: view.model,
      budget: view.budget,
      items: view.items,
      compaction: view.compaction,
    },
    activeModelContext,
    view.tokenUsage
  );
  const snapshotMatchesActiveModel = Boolean(
    activeModelContext &&
    view.model?.providerId === activeModelContext.providerId &&
    view.model?.modelId === activeModelContext.modelId
  );
  const actualUsagePercent = Math.round(
    Math.max(
      0,
      budget.budgetTokens > 0 ? budget.estimatedTokens / budget.budgetTokens : budget.usageRatio
    ) * 100
  );
  const visualUsagePercent = Math.min(100, actualUsagePercent);
  const accessibleTokenValue = Math.min(
    Math.max(0, budget.estimatedTokens),
    Math.max(0, budget.budgetTokens)
  );
  const evidenceSummary =
    budget.measurement === 'provider-reported'
      ? isZh
        ? `本次运行由服务商上报 ${budget.estimatedTokens} tokens；${view.items.length} 个上下文项的分项数值仍为估算。`
        : `Provider reported ${budget.estimatedTokens} tokens for this run; ${view.items.length} context item${view.items.length === 1 ? '' : 's'} remain item-level estimates.`
      : isZh
        ? `快照估算：${view.items.length} 个上下文项，约 ${budget.estimatedTokens} tokens。`
        : `Snapshot estimate: ~${budget.estimatedTokens} tokens across ${view.items.length} context item${view.items.length === 1 ? '' : 's'}.`;

  return (
    <section
      ref={containerRef}
      data-context-explorer
      data-context-read-state={readState.status}
      className="flex h-full min-h-0 flex-col overflow-hidden text-[12px] text-text-300"
      onKeyDown={handleKeyDown}
    >
      {readState.status === 'stale' ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-warning/30 bg-warning/5 px-3 py-2 text-[11px] text-warning"
        >
          <span>{readState.error ?? (isZh ? '上下文可能已过期。' : 'Context may be stale.')}</span>
          {onRetry ? (
            <button type="button" onClick={onRetry}>
              {isZh ? '重试' : 'Retry'}
            </button>
          ) : null}
        </div>
      ) : null}
      {selectedItem ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <header className="flex min-h-11 items-center gap-2 border-b border-border-subtle px-2 py-2">
            <button
              type="button"
              onClick={restoreList}
              aria-label={isZh ? '返回上下文' : 'Back to context'}
              title={isZh ? '返回上下文' : 'Back to context'}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100 focus-visible:outline-2"
            >
              <ChevronLeft size={14} />
            </button>
            <h2
              ref={detailTitleRef}
              tabIndex={-1}
              data-context-detail-id={selectedItem.id}
              className="min-w-0 flex-1 truncate text-[13px] font-medium text-text-100 outline-none"
            >
              {selectedItem.title || selectedItem.kind}
            </h2>
          </header>
          <div className="space-y-4 px-3 py-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs">
              <dt className="text-text-300">ID</dt>
              <dd className="break-all text-text-300">{redactRunActivityText(selectedItem.id)}</dd>
              <dt className="text-text-300">{isZh ? '类型' : 'Kind'}</dt>
              <dd>{selectedItem.kind}</dd>
              <dt className="text-text-300">{isZh ? '来源' : 'Source'}</dt>
              <dd>
                {selectedItem.source
                  ? redactRunActivityText(selectedItem.source)
                  : isZh
                    ? '未知'
                    : 'Unknown'}
              </dd>
              <dt className="text-text-300">{isZh ? '预估' : 'Estimated'}</dt>
              <dd>~{selectedItem.estimatedTokens} tokens</dd>
              {selectedItem.target ? (
                <>
                  <dt className="text-text-300">{isZh ? '目标' : 'Target'}</dt>
                  <dd className="break-words">
                    {redactRunActivityText(
                      contextTargetLabel(selectedItem.target) || selectedItem.target.type
                    )}
                  </dd>
                </>
              ) : null}
            </dl>
            <div className="flex flex-wrap gap-2">
              {selectedItem.truncated ? (
                <StatusBadge>{isZh ? '已截断' : 'Truncated'}</StatusBadge>
              ) : null}
              {selectedItem.control?.pinned ? (
                <StatusBadge>
                  <Pin size={11} /> {isZh ? '已固定' : 'Pinned'}
                </StatusBadge>
              ) : null}
              {selectedItem.control?.locked ? (
                <StatusBadge>
                  <LockKeyhole size={11} /> {isZh ? '已锁定' : 'Locked'}
                </StatusBadge>
              ) : null}
            </div>
            {selectedItem.control?.reason ? (
              <p className="rounded-md border border-border-subtle bg-control/40 px-3 py-2 text-text-300">
                {selectedItem.control.reason}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <header className="shrink-0 space-y-3 border-b border-border-subtle px-3 py-3">
            {activeModelContext ? (
              <ActiveModelSummary language={language} context={activeModelContext} />
            ) : null}
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[13px] font-medium text-text-100">
                  {activeModelContext
                    ? snapshotMatchesActiveModel && !budget.isHistoricalSnapshot
                      ? isZh
                        ? '本次运行快照'
                        : 'This run snapshot'
                      : isZh
                        ? '较早的运行快照'
                        : 'Earlier run snapshot'
                    : isZh
                      ? '上下文预算'
                      : 'Context budget'}
                </h2>
                <p className="mt-1 text-[11px] leading-4 text-text-300">{evidenceSummary}</p>
              </div>
              <span className="shrink-0 rounded-full border border-border-subtle px-2 py-0.5 text-[11px] text-text-300">
                {budget.pressure}
              </span>
            </div>
            <div>
              <div
                role="progressbar"
                aria-label={isZh ? '上下文 Token 使用量' : 'Context token usage'}
                aria-valuemin={0}
                aria-valuemax={budget.budgetTokens}
                aria-valuenow={accessibleTokenValue}
                aria-valuetext={`${budget.estimatedTokens} / ${budget.budgetTokens} tokens (${actualUsagePercent}%)`}
                className="h-1.5 overflow-hidden rounded-full bg-control"
              >
                <div
                  data-context-token-meter
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${visualUsagePercent}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between text-[11px] tabular-nums text-text-300">
                <span>
                  {budget.measurement === 'estimated' ? '~' : ''}
                  {budget.estimatedTokens} tokens ·{' '}
                  {budget.measurement === 'provider-reported'
                    ? isZh
                      ? '服务商上报'
                      : 'provider reported'
                    : isZh
                      ? '估算'
                      : 'estimated'}
                </span>
                <span>
                  {budget.remainingTokens} {isZh ? '剩余' : 'remaining'}
                </span>
              </div>
            </div>
            {view.compaction ? (
              <p className="text-[11px] text-text-300">
                {isZh ? '压缩' : 'Compaction'}: {view.compaction.status} ·{' '}
                {view.compaction.compressedMessageCount} {isZh ? '条消息' : 'messages'}
              </p>
            ) : null}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
            <div
              role="list"
              aria-label={isZh ? '上下文项目' : 'Context items'}
              className="space-y-1"
            >
              {view.items.map((item) => (
                <div key={item.id} role="listitem">
                  <button
                    type="button"
                    data-context-item-id={item.id}
                    onClick={() => onSelectionChange(item.id)}
                    className="w-full rounded-md px-2.5 py-2 text-left hover:bg-control-hover/70 focus-visible:outline-2"
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium text-text-200">
                        {item.title || item.kind}
                      </span>
                      {item.truncated ? (
                        <span className="text-[10px] text-text-300">
                          {isZh ? '截断' : 'Truncated'}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-1 block truncate text-[11px] text-text-300">
                      {[
                        redactRunActivityText(item.kind),
                        item.source ? redactRunActivityText(item.source) : undefined,
                        `~${item.estimatedTokens} tokens`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function StatusBadge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-control/50 px-2 py-0.5 text-[11px] text-text-300">
      {children}
    </span>
  );
}

function ActiveModelSummary({
  language,
  context,
}: {
  language: 'zh' | 'en';
  context: ActiveModelContext;
}) {
  const isZh = language === 'zh';
  return (
    <div
      data-current-model-context
      className="rounded-lg border border-border-subtle bg-control/30 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium text-text-100">{isZh ? '当前模型' : 'Current model'}</span>
        <span className="truncate text-[11px] text-text-300">
          {context.providerId}/{context.modelId}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-text-300">
        <span>
          {context.contextWindowTokens} {isZh ? '窗口' : 'window'}
        </span>
        <span>
          {context.budgetTokens} {isZh ? '可用预算' : 'usable budget'}
        </span>
      </div>
    </div>
  );
}

function contextTargetLabel(target: NonNullable<ContextExplorerView['items'][number]['target']>) {
  return (
    target.relativePath ??
    target.path ??
    target.rootPath ??
    target.rangeStartMessageId ??
    target.toolDigestId ??
    target.sessionId
  );
}
