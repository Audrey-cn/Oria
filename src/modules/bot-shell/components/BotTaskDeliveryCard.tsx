import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type {
  BotBackendMode,
  BotTaskEvent,
  BotTaskRecord,
  BotTaskTier,
} from '../../../../electron/modules/bot-task-ledger/types';
import { readTaskHandoff } from '../../../shared/lib/botHandoff';
import { formatBotUserError } from '../model/botErrorFormatting';
import {
  botProposalReferences,
  botTaskExecutionLabel,
  botTaskReceiptCopy,
  botTaskVerification,
} from '../model/botTaskOutcome';
import type { BotLanguage } from '../model/types';
import { BotTaskProposalAction, BotTaskReceiptCheck } from './BotTaskProposalAction';
import { BotTaskArtifactList } from './BotTaskArtifactList';
import { BotTaskTimeline } from './BotTaskTimeline';
import './bot-task-inbox.css';

export const TIER_LABELS: Record<BotTaskTier, string> = {
  short: '短指令',
  long: '长指令',
  'long-running': '长线',
  overnight: '过夜',
};

export const TIER_LABELS_EN: Record<BotTaskTier, string> = {
  short: 'Quick task',
  long: 'Long task',
  'long-running': 'Long-running',
  overnight: 'Overnight',
};

export function formatTierLabel(tier: BotTaskTier, language: BotLanguage = 'zh'): string {
  return language === 'zh' ? TIER_LABELS[tier] : TIER_LABELS_EN[tier];
}

export const BACKEND_LABELS: Record<BotBackendMode, string> = {
  oriaCore: 'Oria Core',
  'codex-cli': 'OpenAI CLI',
  'claude-code': 'Claude',
  worktree: 'Worktree',
};

/** Backend/tier are technical; the delivery card keeps them inside expandable details. */
export const TECHNICAL_DETAIL_LABELS: Record<
  'summary' | 'backend' | 'tier',
  Record<BotLanguage, string>
> = {
  summary: { zh: '技术详情', en: 'Technical details' },
  backend: { zh: '后端', en: 'Backend' },
  tier: { zh: '任务类型', en: 'Task type' },
};

/** Small "runs on" label for tasks whose terminal ran off this Mac; local tasks stay quiet. */
export function botTaskExecutionTargetLabel(
  task: Pick<BotTaskRecord, 'executionTarget'>,
  language: BotLanguage
): string | undefined {
  const target = task.executionTarget;
  if (!target || target.backend === 'local') return undefined;
  const host =
    target.backend === 'ssh'
      ? target.hostAlias || (language === 'zh' ? '远程主机' : 'remote host')
      : target.backend === 'docker'
        ? 'Docker'
        : target.backend;
  return language === 'zh' ? `在 ${host} 上运行` : `Runs on ${host}`;
}

export function BotTaskOutcomeBadges({
  task,
  language,
  hideVerification = false,
}: {
  task: BotTaskRecord;
  language: BotLanguage;
  /** The delivery card renders the verification with its explanation instead. */
  hideVerification?: boolean;
}) {
  const verification = hideVerification ? undefined : botTaskVerification(task, language);
  const target = botTaskExecutionTargetLabel(task, language);
  return (
    <>
      <span className="bot-task-badge" data-status={task.status}>
        {botTaskExecutionLabel(task, language)}
      </span>
      {target && (
        <span className="bot-task-badge" data-execution-target={task.executionTarget?.backend}>
          {target}
        </span>
      )}
      {verification && (
        <span className="bot-task-badge" data-verification={verification.state}>
          {verification.label}
        </span>
      )}
    </>
  );
}

export function formatDuration(ms: number, language: BotLanguage = 'zh'): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (language === 'en') {
    if (h) return `${h}h ${m}m`;
    if (m) return `${m}m ${s}s`;
    return `${s}s`;
  }
  if (h) return `${h}小时${m}分`;
  if (m) return `${m}分${s}秒`;
  return `${s}秒`;
}

export interface BotTaskDeliveryCardProps {
  task: BotTaskRecord;
  language?: BotLanguage;
  onAcknowledge: (taskId: string) => void | Promise<void>;
  loadEvents?: (taskId: string) => Promise<BotTaskEvent[]>;
  /** Opens the original conversation this delivery came from. */
  onJump?: () => void;
  /** Dismiss the parent delivery dialog when it was opened from this chat. */
  onScreenshotCopied?: () => void;
  onClosePreviewToChat?: () => void;
  onRetry?: (taskId: string) => Promise<void>;
}

export function BotTaskRetryAction({
  task,
  language,
  onRetry,
}: {
  task: BotTaskRecord;
  language: BotLanguage;
  onRetry?: BotTaskDeliveryCardProps['onRetry'];
}) {
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels =
    language === 'zh'
      ? { retry: '重试', retrying: '正在重试…' }
      : { retry: 'Retry', retrying: 'Retrying…' };

  if (!onRetry || submitted || (task.status !== 'failed' && task.status !== 'cancelled')) {
    return null;
  }

  const retry = async () => {
    setPending(true);
    setError(null);
    try {
      await onRetry(task.id);
      setSubmitted(true);
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <button type="button" onClick={() => void retry()} disabled={pending} aria-busy={pending}>
        {pending ? labels.retrying : labels.retry}
      </button>
      {error && (
        <p className="bot-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function BotTaskDeliveryCard({
  task,
  language = 'zh',
  onAcknowledge,
  loadEvents,
  onJump,
  onScreenshotCopied,
  onClosePreviewToChat,
  onRetry,
}: BotTaskDeliveryCardProps) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<BotTaskEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const delivery = task.delivery;
  const pending = task.approvals.filter((approval) => !approval.decision);
  const copy = botTaskReceiptCopy;
  const technical = TECHNICAL_DETAIL_LABELS;
  const zh = language === 'zh';
  const verification = botTaskVerification(task, language);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && loadEvents) {
      setLoading(true);
      try {
        setEvents(await loadEvents(task.id));
      } finally {
        setLoading(false);
      }
    }
  };

  return (
    <article
      className="bot-task-card"
      data-task-id={task.id}
      aria-label={`任务结果：${task.title}`}
    >
      <header className="bot-task-card-head">
        <h3 title={task.prompt}>
          {onJump ? (
            <button type="button" className="bot-task-jump" onClick={onJump}>
              {task.title || task.prompt.slice(0, 40)}
            </button>
          ) : (
            task.title || task.prompt.slice(0, 40)
          )}
        </h3>
        <div className="bot-task-badges">
          {!delivery && (
            <span className="bot-task-badge">{formatTierLabel(task.tier, language)}</span>
          )}
          {readTaskHandoff(task).originBotId && (
            <span className="bot-task-badge" data-handoff-origin>
              {zh ? '转交任务' : 'Handed over'}
            </span>
          )}
          <BotTaskOutcomeBadges task={task} language={language} hideVerification />
        </div>
      </header>
      {delivery && (
        <div className="bot-task-card-body">
          <p className="bot-task-summary">{delivery.summary}</p>
          {verification && (
            <p className="bot-task-verification">
              <span className="bot-task-badge" data-verification={verification.state}>
                {verification.label}
              </span>
              <span>{verification.detail}</span>
            </p>
          )}
          <BotTaskArtifactList
            key={JSON.stringify([task.id, task.sessionId, task.cwd, task.delivery?.deliveredAt])}
            task={task}
            language={language}
            onScreenshotCopied={onScreenshotCopied}
            onClosePreviewToChat={onClosePreviewToChat}
            onReturnToSession={task.sessionId ? onJump : undefined}
          />
          {pending.length > 0 && (
            <p className="bot-task-warning" role="status">
              {zh
                ? `仍有 ${pending.length} 项未决审批`
                : `${pending.length} pending approval${pending.length === 1 ? '' : 's'}`}
            </p>
          )}
        </div>
      )}
      {delivery?.oracleCheck?.session &&
        !delivery.oracleReceipt &&
        ['pending', 'unavailable'].includes(delivery.oracleCheck.state) && (
          <BotTaskReceiptCheck
            taskId={task.id}
            language={language}
            key={delivery.oracleCheck.attempts}
          />
        )}
      {botProposalReferences(task).map((action) => (
        <BotTaskProposalAction
          key={JSON.stringify([task.id, action.operationId])}
          taskId={task.id}
          language={language}
          {...action}
        />
      ))}
      <footer className="bot-task-actions">
        <BotTaskRetryAction task={task} language={language} onRetry={onRetry} />
        {delivery && delivery.acknowledgedAt == null ? (
          <button
            type="button"
            title={copy.title[language]}
            onClick={() => void onAcknowledge(task.id)}
          >
            {copy.label[language]}
          </button>
        ) : (
          delivery && (
            <span className="bot-task-badge" title={copy.title[language]} data-received="true">
              {copy.done[language]}
            </span>
          )
        )}
        {onJump && (
          <button type="button" onClick={onJump}>
            {zh ? '查看原对话' : 'Open conversation'}
          </button>
        )}
        <button type="button" aria-expanded={open} onClick={() => void toggle()}>
          {open ? (zh ? '收起轨迹' : 'Hide log') : zh ? '查看轨迹' : 'View log'}
        </button>
      </footer>
      <details className="bot-task-details">
        <summary>
          <span>{technical.summary[language]}</span>
          <ChevronDown size={12} className="bot-task-details-chevron" aria-hidden="true" />
        </summary>
        {delivery && (
          <p
            className="bot-task-meta"
            data-verification-note={verification?.state}
            aria-label={copy.note[language]}
          >
            {copy.note[language]}
            {delivery.diffStats && (
              <span>
                +{delivery.diffStats.additions} / -{delivery.diffStats.deletions}
                {delivery.diffStats.branch ? ` · ${delivery.diffStats.branch}` : ''}
              </span>
            )}
            <span>
              {zh ? '耗时' : 'Duration'} {formatDuration(delivery.durationMs, language)}
            </span>
            <span>Token {delivery.tokenUsage.total}</span>
          </p>
        )}
        <p className="bot-task-meta">
          <span>
            {technical.tier[language]}: {formatTierLabel(task.tier, language)}
          </span>
          <span>
            {technical.backend[language]}: {BACKEND_LABELS[task.backend]}
          </span>
          {onJump && <span>{zh ? '来自原对话' : 'From the original conversation'}</span>}
        </p>
      </details>
      {open && <BotTaskTimeline events={events} loading={loading} />}
    </article>
  );
}
