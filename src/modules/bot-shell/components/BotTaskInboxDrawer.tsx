import { useState } from 'react';
import { ChevronDown, PanelRightClose, Settings } from 'lucide-react';
import type { BotCardView, BotLanguage } from '../model/types';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { BotTasksController } from '../hooks/useBotTasks';
import { hasPendingApproval, isInboxTask } from '../hooks/useBotTasks';
import { botTaskReceiptCopy, botTaskVerification } from '../model/botTaskOutcome';
import { BotTaskApprovalCard } from './BotTaskApprovalCard';
import {
  BACKEND_LABELS,
  BotTaskDeliveryCard,
  BotTaskOutcomeBadges,
  BotTaskRetryAction,
  TECHNICAL_DETAIL_LABELS,
  formatTierLabel,
} from './BotTaskDeliveryCard';
import { BotGlassModal } from './BotGlassModal';
import './bot-task-inbox.css';

type InboxTab = 'all' | 'running' | 'approval' | 'inbox';

const RUNNING = ['queued', 'running', 'retrying'];

export interface BotTaskInboxDrawerProps {
  controller: BotTasksController;
  language?: BotLanguage;
  open?: boolean;
  onClose: () => void;
  onOpenGroupSettings?: () => void;
  /** Known rooms so approval cards can show the group name as the source. */
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[];
}

/** Supervision only: tasks are created through chat and tool semantics. */
/** Paused because the app restarted: say so, and that Continue is the way forward. */
function restartPausedLabel(task: BotTaskRecord, zh: boolean): string | null {
  return task.status === 'paused' && task.resumeReason === 'interrupted_by_restart'
    ? zh
      ? '重启后已暂停 · 点击继续'
      : 'Paused after restart · Continue to resume'
    : null;
}

export function BotTaskQueuePanel({
  controller,
  language = 'zh',
  onJumpToTask,
  quietWhenEmpty = false,
  compactApprovals = false,
  compactSidebar = false,
  taskId,
  cards,
}: {
  controller: BotTasksController;
  language?: BotLanguage;
  quietWhenEmpty?: boolean;
  compactApprovals?: boolean;
  compactSidebar?: boolean;
  taskId?: string;
  /** When set, task titles jump to the owning Bot (the host closes its surface). */
  onJumpToTask?: (task: BotTaskRecord) => void;
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[];
  /**
   * Group stage tasks belong to their goal board: this generic entry routes
   * them to it instead of resuming tasks or deciding approvals out of order.
   */
}) {
  const [openApproval, setOpenApproval] = useState<string | null>(null);
  const [inspectTaskId, setInspectTaskId] = useState<string | null>(null);
  const [tab, setTab] = useState<InboxTab>('all');
  const [dismissedBackup, setDismissedBackup] = useState<string | null>(null);
  const zh = language === 'zh';
  const { tasks, recoveryBackupPath } = controller;
  const awaitingTasks = controller.loading && tasks.length === 0;
  const showBackup = recoveryBackupPath && recoveryBackupPath !== dismissedBackup;
  const errorBanner = controller.error ? (
    <div className="bot-error">
      <p role="alert">{zh ? '任务暂时无法更新。' : 'Tasks could not be updated.'}</p>
      <button
        type="button"
        className="bot-retry"
        disabled={controller.loading}
        onClick={() => void controller.refresh()}
      >
        {zh ? '重试' : 'Retry'}
      </button>
    </div>
  ) : null;
  const retryTask = window.electronAPI?.botTaskLedger?.retryTask;
  const retriedTaskIds = new Set(tasks.map((task) => task.metadata?.retryOfTaskId));
  const onRetry = retryTask
    ? async (taskId: string) => {
        await retryTask(taskId);
        await controller.refresh();
      }
    : undefined;
  if (
    quietWhenEmpty &&
    !showBackup &&
    tasks.length === 0 &&
    (controller.unacknowledgedCount ?? 0) === 0
  ) {
    return (
      errorBanner ??
      (!awaitingTasks && (
        <p className="bot-info-detail">
          {language === 'zh' ? '暂无近期活动' : 'No recent activity'}
        </p>
      ))
    );
  }
  const matchers: Record<InboxTab, (task: BotTaskRecord) => boolean> = {
    all: () => true,
    running: (task) => RUNNING.includes(task.status),
    approval: hasPendingApproval,
    inbox: isInboxTask,
  };
  const counts: Record<InboxTab, number> = {
    all: tasks.length,
    running: tasks.filter(matchers.running).length,
    approval: tasks.filter(matchers.approval).length,
    inbox: tasks.filter(matchers.inbox).length,
  };
  const tabs: Array<[InboxTab, string]> = [
    ['all', language === 'zh' ? '全部' : 'All'],
    ['running', language === 'zh' ? '运行中' : 'Running'],
    ['approval', language === 'zh' ? '待审批' : 'Approvals'],
    ['inbox', language === 'zh' ? '待回收' : 'Deliveries'],
  ];
  const visible = taskId ? tasks.filter((task) => task.id === taskId) : tasks.filter(matchers[tab]);
  const renderTitle = (task: BotTaskRecord) =>
    onJumpToTask ? (
      <button type="button" className="bot-task-jump" onClick={() => onJumpToTask(task)}>
        {task.title || task.prompt.slice(0, 40)}
      </button>
    ) : (
      task.title || task.prompt.slice(0, 40)
    );
  const renderBackendDetail = (entry: BotTaskRecord) => (
    <details className="bot-task-details">
      <summary>
        <span>{TECHNICAL_DETAIL_LABELS.summary[language]}</span>
        <ChevronDown size={12} className="bot-task-details-chevron" aria-hidden="true" />
      </summary>
      <p className="bot-task-meta">
        <span>
          {TECHNICAL_DETAIL_LABELS.backend[language]}: {BACKEND_LABELS[entry.backend]}
        </span>
        <span>
          {TECHNICAL_DETAIL_LABELS.tier[language]}: {formatTierLabel(entry.tier, language)}
        </span>
      </p>
    </details>
  );
  const renderTask = (task: BotTaskRecord) => {
    const stageOwned = Boolean(task.groupId && task.metadata?.goalId && task.metadata?.stageId);
    const retry = stageOwned || retriedTaskIds.has(task.id) ? undefined : onRetry;
    const boardHref = stageOwned && onJumpToTask && (
      <button type="button" className="bot-retry" onClick={() => onJumpToTask(task)}>
        {zh ? '前往群目标阶段处理' : 'Open the group goal stage'}
      </button>
    );
    const pendingActions = (
      stageOwned ? [] : task.approvals.filter((approval) => !approval.decision)
    ).map((approval) => {
      const key = JSON.stringify([task.id, approval.id]);
      const source = task.groupId
        ? cards?.find((card) => card.sessionId === task.groupId)?.displayName || task.groupId
        : zh
          ? '私聊'
          : 'Direct chat';
      // Activity also shows unrelated schedules. Only expose decision buttons after
      // the user has opened a particular request or explicitly chosen Approvals.
      if (compactApprovals && tab !== 'approval' && key !== openApproval)
        return (
          <button
            key={key}
            type="button"
            className="bot-task-jump"
            onClick={() => setOpenApproval(key)}
          >
            {zh ? '查看请求' : 'View request'} · {source} · {approval.summary}
          </button>
        );
      return (
        <BotTaskApprovalCard
          showActionSource
          key={key}
          task={task}
          approval={approval}
          language={language}
          controller={controller}
          cards={cards}
        />
      );
    });
    if (compactSidebar) {
      const verification = task.delivery ? botTaskVerification(task, language) : undefined;
      const artifactCount = task.delivery?.artifacts?.length ?? 0;
      const sidebarMeta = (() => {
        if (task.delivery) {
          const parts: string[] = [];
          if (verification) parts.push(verification.label);
          if (artifactCount > 0) {
            parts.push(zh ? `${artifactCount} 个产物` : `${artifactCount} artifact(s)`);
          }
          if (parts.length > 0) return parts.join(' · ');
          return task.delivery.summary.split('\n')[0]?.trim() || '';
        }
        if (task.status === 'paused') {
          return (
            restartPausedLabel(task, zh) ??
            (task.resumeHint?.trim().split('\n')[0] || (zh ? '任务已暂停' : 'Paused'))
          );
        }
        return task.checkpoint?.summary?.trim() || formatTierLabel(task.tier, language);
      })();
      const hasActions =
        RUNNING.includes(task.status) ||
        (task.status === 'paused' && !stageOwned) ||
        task.status === 'awaiting_approval' ||
        Boolean(task.delivery) ||
        Boolean(retry && (task.status === 'failed' || task.status === 'cancelled'));

      return (
        <li
          key={task.id}
          className="bot-task-card bot-task-sidebar-row"
          data-task-id={task.id}
          data-compact-sidebar-task
        >
          <header className="bot-task-sidebar-head">
            <h3 className="bot-task-sidebar-title" title={task.prompt}>
              {renderTitle(task)}
            </h3>
            <BotTaskOutcomeBadges task={task} language={language} hideVerification />
          </header>
          {sidebarMeta && <p className="bot-task-sidebar-meta">{sidebarMeta}</p>}
          {pendingActions}
          {boardHref}
          {hasActions && (
            <footer className="bot-task-actions bot-task-sidebar-actions">
              <BotTaskRetryAction task={task} language={language} onRetry={retry} />
              {task.delivery && task.delivery.acknowledgedAt == null && (
                <button
                  type="button"
                  title={botTaskReceiptCopy.title[language]}
                  onClick={() => void controller.acknowledgeTask(task.id)}
                >
                  {botTaskReceiptCopy.label[language]}
                </button>
              )}
              {task.delivery && (
                <button type="button" onClick={() => setInspectTaskId(task.id)}>
                  {zh ? '详情' : 'Details'}
                </button>
              )}
              {RUNNING.includes(task.status) && (
                <button type="button" onClick={() => void controller.pauseTask(task.id)}>
                  {zh ? '暂停' : 'Pause'}
                </button>
              )}
              {task.status === 'paused' && !stageOwned && (
                <button type="button" onClick={() => void controller.resumeTask(task.id)}>
                  {task.resumeReason === 'interrupted_by_restart'
                    ? zh
                      ? '继续'
                      : 'Continue'
                    : zh
                      ? '恢复'
                      : 'Resume'}
                </button>
              )}
              {(RUNNING.includes(task.status) ||
                task.status === 'paused' ||
                task.status === 'awaiting_approval') && (
                <button type="button" onClick={() => void controller.cancelTask(task.id)}>
                  {zh ? '取消' : 'Cancel'}
                </button>
              )}
            </footer>
          )}
        </li>
      );
    }
    if (task.delivery) {
      return (
        <li key={task.id}>
          <BotTaskDeliveryCard
            task={task}
            language={language}
            onAcknowledge={controller.acknowledgeTask}
            loadEvents={controller.loadEvents}
            onJump={onJumpToTask ? () => onJumpToTask(task) : undefined}
            onRetry={retry}
          />
          {pendingActions}
          {boardHref}
        </li>
      );
    }
    return (
      <li key={task.id} className="bot-task-card" data-task-id={task.id}>
        <header className="bot-task-card-head">
          <h3 title={task.prompt}>{renderTitle(task)}</h3>
          <div className="bot-task-badges">
            <span className="bot-task-badge">{formatTierLabel(task.tier, language)}</span>
            {/* Backend stays in the technical layer, not on the plain header. */}
            <BotTaskOutcomeBadges task={task} language={language} />
          </div>
        </header>
        {task.checkpoint && <p className="bot-task-meta">{task.checkpoint.summary}</p>}
        {task.status === 'paused' && (
          <p className="bot-task-meta">
            {restartPausedLabel(task, zh)}
            {restartPausedLabel(task, zh) && task.resumeHint ? ' ' : ''}
            {task.resumeHint || (restartPausedLabel(task, zh) ? '' : zh ? '任务已暂停' : 'Paused')}
          </p>
        )}
        {renderBackendDetail(task)}
        {pendingActions}
        {boardHref}
        <footer className="bot-task-actions">
          <BotTaskRetryAction task={task} language={language} onRetry={retry} />
          {RUNNING.includes(task.status) && (
            <button type="button" onClick={() => void controller.pauseTask(task.id)}>
              {zh ? '暂停' : 'Pause'}
            </button>
          )}
          {task.status === 'paused' && !stageOwned && (
            <button type="button" onClick={() => void controller.resumeTask(task.id)}>
              {task.resumeReason === 'interrupted_by_restart'
                ? zh
                  ? '继续'
                  : 'Continue'
                : zh
                  ? '恢复'
                  : 'Resume'}
            </button>
          )}
          {(RUNNING.includes(task.status) ||
            task.status === 'paused' ||
            task.status === 'awaiting_approval') && (
            <button type="button" onClick={() => void controller.cancelTask(task.id)}>
              {zh ? '取消' : 'Cancel'}
            </button>
          )}
        </footer>
      </li>
    );
  };

  return (
    <div className="bot-task-panel" data-bot-task-panel aria-busy={awaitingTasks || undefined}>
      {!taskId && (
        <div role="tablist" className="bot-task-tabs">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
              <span className="bot-task-count" aria-hidden={awaitingTasks || undefined}>
                {counts[id]}
              </span>
              {id === 'approval' && counts.approval > 0 && (
                <span className="bot-task-count-dot" data-bot-approval-dot aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
      )}
      {errorBanner}
      {showBackup && (
        <div className="bot-task-warning">
          <p role="status">
            {zh
              ? '已恢复可读取的任务，并保留原始记录的备份。'
              : 'Readable tasks were recovered, and a backup of the original records was saved.'}
          </p>
          <details className="bot-task-details">
            <summary>
              <span>{zh ? '备份位置' : 'Backup location'}</span>
              <ChevronDown size={12} className="bot-task-details-chevron" aria-hidden="true" />
            </summary>
            <code className="break-all" data-sensitive>
              {recoveryBackupPath}
            </code>
          </details>
          <button
            type="button"
            className="bot-retry"
            onClick={() => setDismissedBackup(recoveryBackupPath)}
          >
            {zh ? '关闭' : 'Dismiss'}
          </button>
        </div>
      )}
      <ul className="bot-task-list">
        {awaitingTasks ? null : visible.length === 0 ? (
          <li className="bot-task-muted">{language === 'zh' ? '暂无任务' : 'No tasks'}</li>
        ) : (
          visible.map(renderTask)
        )}
      </ul>
      {compactSidebar &&
        inspectTaskId &&
        (() => {
          const inspected = tasks.find((entry) => entry.id === inspectTaskId);
          if (!inspected) return null;
          const stageOwned = Boolean(
            inspected.groupId && inspected.metadata?.goalId && inspected.metadata?.stageId
          );
          const retry = stageOwned || retriedTaskIds.has(inspected.id) ? undefined : onRetry;
          return (
            <BotGlassModal
              className="bot-task-inbox-modal"
              title={inspected.title || (zh ? '任务详情' : 'Task details')}
              onClose={() => setInspectTaskId(null)}
            >
              <BotTaskDeliveryCard
                task={inspected}
                language={language}
                onAcknowledge={controller.acknowledgeTask}
                loadEvents={controller.loadEvents}
                onJump={onJumpToTask ? () => onJumpToTask(inspected) : undefined}
                onRetry={retry}
              />
            </BotGlassModal>
          );
        })()}
    </div>
  );
}

/** Global task inbox: centered glassmorphic modal in the ChatSearchPalette family. */
export function BotTaskInboxModal({
  controller,
  language = 'zh',
  open = true,
  onClose,
  onJumpToTask,
  cards,
}: BotTaskInboxDrawerProps & { onJumpToTask?: (task: BotTaskRecord) => void }) {
  if (!open) return null;
  return (
    <BotGlassModal
      className="bot-task-inbox-modal"
      title={language === 'zh' ? '任务收件箱' : 'Task inbox'}
      onClose={onClose}
    >
      <BotTaskQueuePanel
        controller={controller}
        language={language}
        onJumpToTask={onJumpToTask}
        cards={cards}
      />
    </BotGlassModal>
  );
}

/** Docked supervision drawer for the group conversation pane. */
export function BotTaskInboxDrawer({
  controller,
  language = 'zh',
  open = true,
  onClose,
  onOpenGroupSettings,
  cards,
}: BotTaskInboxDrawerProps) {
  if (!open) return null;
  return (
    <aside
      className="bot-task-drawer bot-drawer"
      role="complementary"
      aria-label={language === 'zh' ? '任务收件箱' : 'Task inbox'}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="bot-task-drawer-head bot-drawer-heading">
        <h2>{language === 'zh' ? '任务收件箱' : 'Task inbox'}</h2>
        <div className="flex items-center gap-1">
          {onOpenGroupSettings && (
            <button
              type="button"
              className="bot-icon-button"
              aria-label={language === 'zh' ? '群组设置' : 'Group settings'}
              onClick={onOpenGroupSettings}
            >
              <Settings size={16} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            aria-label={language === 'zh' ? '关闭任务队列' : 'Close task inbox'}
            className="bot-icon-button bot-drawer-close"
            onClick={onClose}
          >
            <PanelRightClose size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="bot-info-content bot-drawer-scroll" tabIndex={0}>
        <BotTaskQueuePanel controller={controller} language={language} cards={cards} />
      </div>
    </aside>
  );
}
