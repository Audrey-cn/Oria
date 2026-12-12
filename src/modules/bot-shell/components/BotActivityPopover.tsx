import { formatBotUserError } from '../model/botErrorFormatting';
import { botTaskNeedsOracle } from '../../../../electron/shared/bot-task-ledger';
import { botTaskExecutionLabel, botTaskVerification } from '../model/botTaskOutcome';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Activity, ArrowUpRight, Square, X } from 'lucide-react';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { BotTaskRecovery } from '../model/botInteractiveCards';
import type { BotLanguage } from '../model/types';

export interface BotActivityPopoverProps {
  language: BotLanguage;
  delegations?: readonly BotTaskRecovery[];
  tasks?: readonly BotTaskRecord[];
  onOpenTarget?: (targetName: string) => void;
  onStopTask?: (taskId: string) => void;
}

const ACTIVE = new Set([
  'dispatched',
  'running',
  'queued',
  'retrying',
  'awaiting_approval',
  'paused',
]);
const STOPPABLE = new Set(['dispatched', 'running', 'queued', 'retrying']);
const LABELS: Record<string, Record<BotLanguage, string>> = {
  dispatched: { zh: '已派发', en: 'Dispatched' },
  running: { zh: '进行中', en: 'Running' },
  queued: { zh: '排队中', en: 'Queued' },
  retrying: { zh: '重试中', en: 'Retrying' },
  awaiting_approval: { zh: '待确认', en: 'Awaiting approval' },
  paused: { zh: '已暂停', en: 'Paused' },
  completed: { zh: '已完成', en: 'Completed' },
  recovered: { zh: '已回收', en: 'Recovered' },
  failed: { zh: '失败', en: 'Failed' },
  cancelled: { zh: '已取消', en: 'Cancelled' },
};

/** The pane supplies only the selected Bot/session's activity and recovery receipts. */
export function BotActivityPopover({
  language,
  delegations = [],
  tasks = [],
  onOpenTarget,
  onStopTask,
}: BotActivityPopoverProps) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const title = language === 'zh' ? '活动' : 'Activity';
  const entries = [
    ...delegations.map((task) => ({
      id: `delegation:${task.sessionId}:${task.id}`,
      title: task.target || task.summary || (language === 'zh' ? '委派任务' : 'Delegation'),
      status: task.status,
      completed: task.status === 'recovered',
      statusLabel: LABELS[task.status]?.[language],
      summary:
        task.status === 'failed' && task.summary === task.result
          ? formatBotUserError(task.summary, language)
          : task.summary,
      result: task.status === 'failed' ? formatBotUserError(task.result, language) : task.result,
      children: task.items,
      target: task.target,
      taskId: undefined,
    })),
    ...tasks.map((task) => {
      const verification = botTaskVerification(task, language);
      return {
        id: `task:${task.id}`,
        title: task.title || task.prompt,
        status: task.status,
        completed:
          task.status === 'completed' &&
          verification?.state !== 'failed' &&
          task.delivery?.oracleCheck?.state !== 'pending' &&
          task.delivery?.oracleCheck?.state !== 'unavailable' &&
          (!botTaskNeedsOracle(task) ||
            verification?.state === 'verified' ||
            verification?.state === 'not_applicable'),
        statusLabel:
          task.delivery || task.status === 'completed'
            ? [botTaskExecutionLabel(task, language), verification?.label]
                .filter(Boolean)
                .join(' · ')
            : LABELS[task.status]?.[language],
        summary: task.checkpoint?.summary || task.prompt,
        result:
          task.delivery?.summary ||
          formatBotUserError(task.lastError?.message, language) ||
          task.resumeHint,
        children: undefined,
        target: undefined,
        taskId: task.id,
      };
    }),
  ];
  const activeEntries = entries.filter((entry) => ACTIVE.has(entry.status));
  // A late failure must remain visible even if this task's earlier success was dismissed.
  const attentionEntries = entries.filter(
    (entry) => !ACTIVE.has(entry.status) && entry.status !== 'cancelled' && !entry.completed
  );
  const cancelledEntries = entries.filter((entry) => entry.status === 'cancelled');
  const completedEntries = entries.filter((entry) => entry.completed && !dismissed.has(entry.id));
  const isVisible = useContext(BotSurfaceVisibleContext);
  const activeCount = activeEntries.length;
  const visibleCount =
    activeCount + attentionEntries.length + cancelledEntries.length + completedEntries.length;
  const badgeCount = activeCount || visibleCount;
  const running = activeEntries.some((entry) =>
    ['dispatched', 'running', 'retrying'].includes(entry.status)
  );
  const renderTarget = (target: string | undefined) =>
    target && onOpenTarget ? (
      <button
        type="button"
        className="bot-activity-target"
        aria-label={language === 'zh' ? `打开目标：${target}` : `Open target: ${target}`}
        onClick={() => onOpenTarget(target)}
      >
        {target}
        <ArrowUpRight size={11} aria-hidden="true" />
      </button>
    ) : null;
  useEffect(() => {
    if (!isVisible || !open || !entries.length) return;
    panel.current?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [isVisible, open, entries.length]);
  if (!entries.length) return null;
  return (
    <div className="bot-activity" ref={root} data-bot-activity>
      <button
        ref={trigger}
        type="button"
        className="bot-icon-button bot-activity-toggle no-drag"
        aria-label={`${title} · ${badgeCount}`}
        title={title}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {running ? (
          <span className="bot-activity-arc" aria-hidden="true" />
        ) : (
          <Activity size={16} aria-hidden="true" />
        )}
        <span className="bot-activity-count" aria-hidden="true">
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          className="bot-activity-popover"
          role="dialog"
          aria-label={title}
          tabIndex={-1}
        >
          <div className="bot-activity-heading">
            <span>{title}</span>
            <div className="bot-activity-header-actions">
              {completedEntries.length > 0 && (
                <button
                  type="button"
                  className="bot-activity-clear"
                  onClick={() => {
                    setDismissed(
                      (previous) =>
                        new Set([...previous, ...completedEntries.map((entry) => entry.id)])
                    );
                    panel.current?.focus();
                  }}
                >
                  {language === 'zh' ? '清除已完成' : 'Clear completed'}
                </button>
              )}
              <button
                type="button"
                className="bot-activity-close"
                aria-label={language === 'zh' ? '关闭活动' : 'Close activity'}
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus();
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
          {[
            { label: language === 'zh' ? '进行中' : 'Active', entries: activeEntries },
            { label: language === 'zh' ? '需处理' : 'Needs attention', entries: attentionEntries },
            { label: language === 'zh' ? '已取消' : 'Cancelled', entries: cancelledEntries },
            { label: language === 'zh' ? '已完成' : 'Completed', entries: completedEntries },
          ].map((section) =>
            section.entries.length > 0 ? (
              <section
                key={section.label}
                className="bot-activity-section"
                aria-label={section.label}
              >
                <h3 className="bot-activity-section-heading">{section.label}</h3>
                <ul className="bot-activity-list">
                  {section.entries.map((entry) => (
                    <li key={entry.id} data-activity-status={entry.status}>
                      <details>
                        <summary>
                          <span className="bot-activity-title">{entry.title}</span>
                          <span className="bot-activity-badge" data-status={entry.status}>
                            {entry.statusLabel}
                          </span>
                        </summary>
                        <div className="bot-activity-details">
                          {entry.summary && entry.summary !== entry.title && <p>{entry.summary}</p>}
                          {entry.result && <p>{entry.result}</p>}
                          {entry.children?.map((child) => (
                            <p key={child.id}>
                              <span className="bot-activity-child-status">
                                {LABELS[child.status]?.[language]}
                              </span>
                              {child.title}
                              {child.result
                                ? ` · ${child.status === 'failed' ? formatBotUserError(child.result, language) : child.result}`
                                : ''}
                              {renderTarget(child.target)}
                            </p>
                          ))}
                        </div>
                      </details>
                      {((entry.target && onOpenTarget) ||
                        (entry.taskId && STOPPABLE.has(entry.status) && onStopTask)) && (
                        <div className="bot-activity-actions">
                          {renderTarget(entry.target)}
                          {entry.taskId && STOPPABLE.has(entry.status) && onStopTask && (
                            <button
                              type="button"
                              className="bot-activity-stop"
                              aria-label={
                                language === 'zh'
                                  ? `停止任务：${entry.title}`
                                  : `Stop task: ${entry.title}`
                              }
                              onClick={() => onStopTask(entry.taskId)}
                            >
                              <Square size={10} aria-hidden="true" />
                              {language === 'zh' ? '停止' : 'Stop'}
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null
          )}
          {visibleCount === 0 && (
            <p className="bot-activity-empty">{language === 'zh' ? '暂无活动' : 'No activity'}</p>
          )}
        </div>
      )}
    </div>
  );
}
