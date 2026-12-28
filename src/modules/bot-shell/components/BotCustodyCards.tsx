import { useEffect, useId, useRef, useState } from 'react';
import { readBotConnectors } from '../model/botCapabilityLoader';
import { BotConnectorGapNotice, useMissingConnectors } from './BotConnectorGapNotice';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Forward,
  Loader2,
  Minus,
  Paperclip,
  Pause,
  Plus,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { HarnessFocusEvent, HarnessStepsEvent } from '../../harness-ui';
import type { BotTasksController } from '../hooks/useBotTasks';
import { getBotAppearance } from '../model/botAppearance';
import { isChiefBotCard } from '../model/botGuidedOnboarding';
import {
  custodyGuardLabel,
  type CustodyLaunchDecision,
  type CustodyLaunchReceipt,
  type PendingCustodyLaunch,
} from '../model/botCustodyMode';
import { botTaskVerification } from '../model/botTaskOutcome';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotMarkdown } from './BotMarkdown';
import { BotTaskArtifactList } from './BotTaskArtifactList';
import { formatDuration } from './BotTaskDeliveryCard';

function AssistantPortrait({ bot, slug }: { bot: BotCardView; slug: string | null }) {
  const appearance = bot.appearance ?? getBotAppearance(slug);
  return (
    <span className="bot-turn-object-portrait" aria-hidden="true">
      {appearance.photoDataUrl ? (
        <img className="bot-orb-photo" alt="" src={appearance.photoDataUrl} />
      ) : (
        <ObjectCompanion
          appearance={appearance.persona}
          state="idle"
          animated={false}
          interactive={false}
        />
      )}
    </span>
  );
}

export function BotCustodyLaunchReceiptBar({
  receipt,
  language,
  onOpenTarget,
}: {
  receipt: CustodyLaunchReceipt;
  language: BotLanguage;
  onOpenTarget?: (profile: string | null, botId?: string) => void;
}) {
  const zh = language === 'zh';
  return (
    <div className="bot-custody-receipt-row">
      <div className="ncc-proposal-receipt bot-onboarding-receipt" data-custody-launch-receipt>
        <span className="bot-onboarding-receipt-icon" aria-hidden="true">
          <Check size={12} strokeWidth={2.2} />
        </span>
        <span className="ncc-receipt-name">{receipt.label}</span>
        {receipt.delegated && onOpenTarget && (
          <button
            type="button"
            onClick={() => onOpenTarget(receipt.targetProfile ?? null, receipt.targetBotId)}
          >
            <span>{zh ? '前往查看' : 'Open Bot'}</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

export interface BotCustodyLaunchCardProps {
  language: BotLanguage;
  bot: BotCardView;
  slug: string | null;
  allCards: readonly BotCardView[];
  launch: PendingCustodyLaunch;
  submitting?: boolean;
  error?: string | null;
  onConfirm: (decision: CustodyLaunchDecision) => void;
  onSendAsChat: () => void;
  onCancel: () => void;
  /** The Agent proposed this task; it is not the user's own message, so it cannot be sent as chat. */
  fromAgent?: boolean;
}

export function BotCustodyLaunchCard({
  language,
  bot,
  slug,
  allCards,
  launch,
  submitting = false,
  error,
  onConfirm,
  onSendAsChat,
  onCancel,
  fromAgent = false,
}: BotCustodyLaunchCardProps) {
  const zh = language === 'zh';
  const groupId = useId();
  const criteriaInputRef = useRef<HTMLInputElement>(null);
  const [tier, setTier] = useState<'long-running' | 'overnight'>(launch.intent.recommendedTier);
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [showCriteria, setShowCriteria] = useState(false);
  const [assigneeId, setAssigneeId] = useState<string>(bot.id);

  useEffect(() => {
    setTier(launch.intent.recommendedTier);
    setAcceptanceCriteria('');
    setShowCriteria(false);
    setAssigneeId(bot.id);
  }, [launch.id, launch.intent.recommendedTier, bot.id]);

  const specialists = isChiefBotCard(bot)
    ? allCards.filter((card) => card.kind === 'direct' && !isChiefBotCard(card))
    : [];
  const selectedBot = specialists.find((card) => card.id === assigneeId) ?? bot;
  const delegated = selectedBot.id !== bot.id;
  const formRef = useRef<HTMLFormElement>(null);
  const missingConnectors = useMissingConnectors(
    [launch.goalPrompt, acceptanceCriteria],
    undefined,
    delegated ? selectedBot.id : null,
    () => readBotConnectors(selectedBot.profile ?? 'default')
  );
  const tierHint =
    tier === 'overnight'
      ? zh
        ? '12 小时预算与严格结果验收；App 重启后若无法确认上次结果，会先暂停等你继续'
        : '12-hour budget and strict verification; after an app restart it pauses for you to continue if the last result cannot be confirmed'
      : zh
        ? '断点保存、自动重试与防休眠，重启时先暂停等你确认'
        : 'Checkpoints, automatic retries, and sleep prevention; pauses on app restart';

  return (
    <div
      className="bot-turn bot-turn--assistant bot-custody-turn"
      data-portrait-gutter="true"
      data-custody-launch-card
    >
      <article className="bot-message bot-message--assistant bot-onboarding-bubble bot-custody-launch">
        <header className="bot-onboarding-meta">
          <span className="bot-onboarding-step-label">
            {fromAgent
              ? zh
                ? 'Oria 建议进入托管模式'
                : 'Oria suggests Custody Mode'
              : zh
                ? '准备进入托管模式'
                : 'Ready for Custody Mode'}
          </span>
          <button
            type="button"
            className="bot-onboarding-dismiss"
            disabled={submitting}
            onClick={onCancel}
          >
            {zh ? '取消' : 'Cancel'}
          </button>
        </header>

        <p className="bot-custody-launch-lead">
          {zh
            ? '开始后我会专注推进并校验结果，期间暂不并行新话题；随时可纠偏或暂停。'
            : 'Once started, I will focus exclusively on finishing and verifying this task; steer or pause anytime.'}
        </p>

        <form
          ref={formRef}
          className="bot-custody-launch-form"
          onSubmit={(event) => {
            event.preventDefault();
            onConfirm({
              tier,
              acceptanceCriteria: acceptanceCriteria.trim(),
              targetBotId: selectedBot.id,
              targetProfile: selectedBot.profile,
              targetDisplayName: selectedBot.displayName,
              delegated,
            });
          }}
        >
          <fieldset className="bot-custody-launch-fieldset" disabled={submitting}>
            <legend className="sr-only">
              {zh ? '托管任务配置' : 'Custody task configuration'}
            </legend>

            <div className="bot-custody-spec-list">
              <div className="bot-custody-spec-row">
                <span className="bot-custody-spec-label">{zh ? '托管目标' : 'Goal'}</span>
                <div className="bot-custody-spec-value">
                  <p className="bot-custody-goal-text">{launch.goalPrompt}</p>
                  {launch.attachments.length > 0 && (
                    <span className="bot-custody-attachments-meta" data-custody-attachments-count>
                      <Paperclip size={12} aria-hidden="true" />
                      {zh
                        ? `附带 ${launch.attachments.length} 个附件，将原生带入本次托管`
                        : `${launch.attachments.length} attachment(s) included natively`}
                    </span>
                  )}
                </div>
              </div>

              <div className="bot-custody-spec-row bot-custody-spec-row--control">
                <span className="bot-custody-spec-label">{zh ? '保护档位' : 'Guard'}</span>
                <div className="bot-custody-spec-value">
                  <div
                    className="bot-custody-segmented"
                    role="radiogroup"
                    aria-label={zh ? '选择托管保护档位' : 'Choose custody protection level'}
                  >
                    {(
                      [
                        {
                          id: 'long-running' as const,
                          title: zh ? '标准托管' : 'Standard',
                        },
                        {
                          id: 'overnight' as const,
                          title: zh ? '过夜托管' : 'Overnight',
                        },
                      ] as const
                    ).map((option) => {
                      const selected = tier === option.id;
                      return (
                        <label
                          key={option.id}
                          className="bot-custody-segment"
                          data-selected={selected}
                        >
                          <input
                            className="sr-only"
                            type="radio"
                            name={`${groupId}-custody-tier`}
                            checked={selected}
                            onChange={() => setTier(option.id)}
                          />
                          {selected && (
                            <Check
                              size={12}
                              strokeWidth={2.2}
                              className="bot-custody-segment-check"
                              aria-hidden="true"
                            />
                          )}
                          <span>{option.title}</span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="bot-custody-field-hint">{tierHint}</p>
                </div>
              </div>

              {specialists.length > 0 && (
                <div className="bot-custody-spec-row bot-custody-spec-row--control">
                  <label className="bot-custody-spec-label" htmlFor={`${groupId}-custody-assignee`}>
                    {zh ? '执行伙伴' : 'Assignee'}
                  </label>
                  <div className="bot-custody-spec-value">
                    <select
                      id={`${groupId}-custody-assignee`}
                      className="bot-custody-assignee-select"
                      aria-label={zh ? '执行伙伴' : 'Assigned Bot'}
                      value={assigneeId}
                      onChange={(event) => setAssigneeId(event.target.value)}
                    >
                      <option value={bot.id}>
                        {zh
                          ? `由 ${bot.displayName} 托管（共用当前会话）`
                          : `Run with ${bot.displayName} (shared session)`}
                      </option>
                      {specialists.map((card) => (
                        <option key={card.id} value={card.id}>
                          {zh
                            ? `转派给 ${card.displayName}（${bot.displayName} 保持随时可聊）`
                            : `Delegate to ${card.displayName} (keep ${bot.displayName} free)`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="bot-custody-spec-row bot-custody-spec-row--criteria">
                <span className="bot-custody-spec-label">{zh ? '验收标准' : 'Criteria'}</span>
                <div className="bot-custody-spec-value">
                  {showCriteria || acceptanceCriteria ? (
                    <input
                      ref={criteriaInputRef}
                      type="text"
                      className="bot-custody-criteria-input"
                      aria-label={zh ? '补充验收标准（选填）' : 'Acceptance criteria (optional)'}
                      placeholder={
                        zh
                          ? '例如 全部测试通过并汇总改动'
                          : 'e.g. all tests green and summary ready'
                      }
                      value={acceptanceCriteria}
                      onChange={(event) => setAcceptanceCriteria(event.target.value)}
                      onBlur={() => {
                        if (!acceptanceCriteria.trim()) setShowCriteria(false);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="bot-custody-criteria-trigger"
                      onClick={() => {
                        setShowCriteria(true);
                        window.requestAnimationFrame(() => criteriaInputRef.current?.focus());
                      }}
                    >
                      <Plus size={12} strokeWidth={2} aria-hidden="true" />
                      <span>
                        {zh ? '补充验收条件（选填）' : 'Add acceptance criteria (optional)'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {delegated && (
              <BotConnectorGapNotice
                language={language}
                targetName={selectedBot.displayName}
                targetProfile={selectedBot.profile ?? null}
                missing={missingConnectors}
                disabled={submitting}
                onSendAnyway={() => formRef.current?.requestSubmit()}
              />
            )}

            {error && (
              <p role="alert" className="bot-error bot-onboarding-error">
                {error}
              </p>
            )}

            <footer className="bot-interactive-actions bot-onboarding-actions bot-custody-launch-footer">
              {!fromAgent && (
                <button type="button" className="bot-interactive-secondary" onClick={onSendAsChat}>
                  {zh ? '按普通聊天发' : 'Send as chat'}
                </button>
              )}
              <button type="submit" className="bot-interactive-primary">
                {submitting
                  ? zh
                    ? '正在启动托管…'
                    : 'Starting custody…'
                  : delegated
                    ? zh
                      ? `转派给 ${selectedBot.displayName} 托管`
                      : `Delegate to ${selectedBot.displayName}`
                    : zh
                      ? '开始托管'
                      : 'Start custody'}
              </button>
            </footer>
          </fieldset>
        </form>
      </article>
      <AssistantPortrait bot={bot} slug={slug} />
    </div>
  );
}

export function BotAgentCancelCard({
  language,
  bot,
  slug,
  taskTitle,
  submitting = false,
  onConfirm,
  onKeep,
}: {
  language: BotLanguage;
  bot: BotCardView;
  slug: string | null;
  taskTitle: string;
  submitting?: boolean;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  const zh = language === 'zh';
  return (
    <div
      className="bot-turn bot-turn--assistant bot-custody-turn"
      data-portrait-gutter="true"
      data-agent-cancel-card
    >
      <article className="bot-message bot-message--assistant bot-onboarding-bubble bot-custody-launch">
        <header className="bot-onboarding-meta">
          <span className="bot-onboarding-step-label">
            {zh ? 'Oria 想终止一个任务' : 'Oria wants to stop a task'}
          </span>
        </header>
        <p className="bot-custody-launch-lead">
          {zh
            ? `确认终止「${taskTitle}」？已完成的进度会保留，但任务不会继续执行。`
            : `Stop "${taskTitle}"? Finished progress is kept, but the task will not continue.`}
        </p>
        <footer className="bot-interactive-actions bot-onboarding-actions bot-custody-launch-footer">
          <button
            type="button"
            className="bot-interactive-secondary"
            disabled={submitting}
            onClick={onKeep}
          >
            {zh ? '保留任务' : 'Keep running'}
          </button>
          <button
            type="button"
            className="bot-interactive-primary"
            disabled={submitting}
            onClick={onConfirm}
          >
            {zh ? '终止任务' : 'Stop task'}
          </button>
        </footer>
      </article>
      <AssistantPortrait bot={bot} slug={slug} />
    </div>
  );
}

type CustodyStageStatus = 'done' | 'running' | 'paused' | 'pending' | 'failed' | 'skipped';

interface CustodyStageStep {
  id: string;
  title: string;
  status: CustodyStageStatus;
}

function deriveCustodyStageSteps(
  task: BotTaskRecord,
  harnessSteps: HarnessStepsEvent | null | undefined,
  language: BotLanguage
): CustodyStageStep[] {
  const zh = language === 'zh';
  const paused = task.status === 'paused' || task.status === 'awaiting_approval';
  const completed = task.status === 'completed';
  const failed = task.status === 'failed';
  const cancelled = task.status === 'cancelled';

  if (harnessSteps?.steps.length) {
    return harnessSteps.steps.map((step, index) => {
      let status: CustodyStageStatus;
      if (completed) {
        status = step.status === 'skipped' ? 'skipped' : 'done';
      } else if (step.status === 'done') {
        status = 'done';
      } else if (step.status === 'failed') {
        status = 'failed';
      } else if (step.status === 'skipped') {
        status = 'skipped';
      } else if (step.status === 'in_progress') {
        status = paused ? 'paused' : failed ? 'failed' : cancelled ? 'skipped' : 'running';
      } else {
        status = cancelled ? 'skipped' : 'pending';
      }
      return {
        id: `harness:${index}:${step.title}`,
        title: step.title,
        status,
      };
    });
  }

  const checkpointSummary = task.checkpoint?.summary?.trim();
  const attempted = (task.checkpoint?.attemptedPaths ?? [])
    .map((item) => item.trim())
    .filter(Boolean);

  if (attempted.length > 0) {
    const steps: CustodyStageStep[] = attempted.map((item, index) => ({
      id: `attempted:${index}:${item}`,
      title: item,
      status: 'done',
    }));
    if (checkpointSummary && !attempted.includes(checkpointSummary)) {
      steps.push({
        id: 'checkpoint:current',
        title: checkpointSummary,
        status: completed
          ? 'done'
          : paused
            ? 'paused'
            : failed
              ? 'failed'
              : cancelled
                ? 'skipped'
                : 'running',
      });
    }
    return steps;
  }

  const phase = task.checkpoint?.phase ?? 0;
  const activeStepTitle = checkpointSummary || task.title;
  return [
    {
      id: 'stage:plan',
      title: zh ? '确认任务边界与检查点' : 'Confirm scope and checkpoints',
      status: task.status === 'queued' ? 'running' : 'done',
    },
    {
      id: 'stage:execute',
      title: activeStepTitle,
      status: completed
        ? 'done'
        : paused
          ? 'paused'
          : failed
            ? 'failed'
            : cancelled
              ? 'skipped'
              : task.status === 'queued'
                ? 'pending'
                : 'running',
    },
    {
      id: 'stage:verify',
      title: zh ? '校验执行结果并汇总产出' : 'Verify outcome and collect artifacts',
      status: completed
        ? 'done'
        : failed && phase >= 2
          ? 'failed'
          : cancelled
            ? 'skipped'
            : 'pending',
    },
  ];
}

interface BotCustodyStageCardProps {
  language: BotLanguage;
  task: BotTaskRecord;
  botProfile?: string | null;
  harnessFocus?: HarnessFocusEvent | null;
  harnessSteps?: HarnessStepsEvent | null;
  taskLedger?: BotTasksController;
  defaultExpanded?: boolean;
  embedded?: boolean;
  suppressPendingApprovals?: boolean;
}

function BotCustodyStageCard({
  language,
  task,
  botProfile,
  harnessFocus,
  harnessSteps,
  taskLedger,
  defaultExpanded = true,
  embedded = false,
  suppressPendingApprovals = false,
}: BotCustodyStageCardProps) {
  const zh = language === 'zh';
  const contentId = useId();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const paused = task.status === 'paused';
  const waitingApproval = task.status === 'awaiting_approval';
  const completed = task.status === 'completed';
  const failed = task.status === 'failed';
  const cancelled = task.status === 'cancelled';
  const terminal = completed || failed || cancelled;
  const live = !terminal && !paused && !waitingApproval;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);

  const startAt = task.startedAt ?? task.createdAt;
  const endAt = terminal ? (task.finishedAt ?? task.updatedAt) : Math.max(nowMs, task.updatedAt);
  const elapsedMs = Math.max(0, endAt - startAt);

  const steps = deriveCustodyStageSteps(task, harnessSteps, language);
  const doneCount = steps.filter((step) => step.status === 'done').length;
  const activeStep = steps.find((step) => step.status === 'running' || step.status === 'paused');
  const tierLabel = custodyGuardLabel(
    task.tier === 'overnight' ? 'overnight' : 'long-running',
    language
  );
  const pendingApprovals =
    taskLedger && !suppressPendingApprovals ? task.approvals.filter((item) => !item.decision) : [];
  const latestSteerNote =
    task.pendingSteers?.at(-1)?.text ??
    (!paused ? task.resumeHint?.trim().split('\n').filter(Boolean).at(-1) : undefined);

  const headingText = (() => {
    if (completed) return zh ? '托管执行完成' : 'Custody execution complete';
    if (failed) return zh ? '托管执行失败' : 'Custody execution failed';
    if (cancelled) return zh ? '托管已停止' : 'Custody stopped';
    if (paused) return zh ? '托管已暂停' : 'Custody paused';
    if (task.status === 'awaiting_approval') return zh ? '等待你的审批' : 'Awaiting approval';
    if (task.status === 'retrying') return zh ? '容错重试中' : 'Retrying automatically';
    return (
      harnessFocus?.focus?.trim() || activeStep?.title || (zh ? '托管执行中' : 'Running in custody')
    );
  })();

  const statusPill = paused
    ? zh
      ? '已暂停'
      : 'Paused'
    : terminal
      ? `${doneCount}/${steps.length}`
      : `${tierLabel} · ${doneCount}/${steps.length}`;

  return (
    <section
      className={
        embedded
          ? 'bot-custody-stage-card bot-custody-stage-card--embedded'
          : 'bot-custody-card bot-custody-stage-card'
      }
      data-custody-progress-card={!terminal || undefined}
      data-custody-stage-card
      data-custody-status={task.status}
      data-workbench-steps-live={live || undefined}
      aria-label={headingText}
    >
      <button
        type="button"
        className="bot-custody-stage-toggle"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((previous) => !previous)}
      >
        <span className="bot-custody-stage-icon" aria-hidden="true">
          {live ? (
            <OriaThinkingMascot profile={botProfile} state="tool" size={14} />
          ) : paused ? (
            <Pause size={13} strokeWidth={2} />
          ) : completed ? (
            <CheckCircle2 size={14} strokeWidth={1.9} />
          ) : failed ? (
            <X size={14} strokeWidth={2} />
          ) : (
            <Minus size={14} strokeWidth={2} />
          )}
        </span>
        <span className="bot-custody-stage-title">{headingText}</span>
        <span className="bot-custody-meta-pill bot-custody-stage-pill">{statusPill}</span>
        <span className="bot-custody-elapsed">{formatDuration(elapsedMs, language)}</span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`bot-custody-stage-chevron${expanded ? ' bot-custody-stage-chevron--open' : ''}`}
        />
      </button>

      <div
        id={contentId}
        aria-hidden={!expanded}
        className={`bot-custody-stage-collapse${expanded ? ' bot-custody-stage-collapse--open' : ''}`}
      >
        <div className="bot-custody-stage-body">
          {!terminal && <p className="bot-custody-task-title">{task.title}</p>}

          <ol className="bot-custody-stage-list">
            {steps.map((step) => (
              <li
                key={step.id}
                className="bot-custody-stage-item"
                data-custody-step-status={step.status}
              >
                <span className="bot-custody-stage-step-icon" aria-hidden="true">
                  {step.status === 'done' ? (
                    <CheckCircle2 size={13} strokeWidth={1.9} />
                  ) : step.status === 'running' ? (
                    <Loader2 size={13} strokeWidth={2} className="bot-custody-spin" />
                  ) : step.status === 'paused' ? (
                    <Pause size={12} strokeWidth={2} />
                  ) : step.status === 'failed' ? (
                    <X size={13} strokeWidth={1.75} />
                  ) : step.status === 'skipped' ? (
                    <Minus size={13} strokeWidth={1.75} />
                  ) : (
                    <Circle size={13} strokeWidth={1.75} />
                  )}
                </span>
                <span className="bot-custody-stage-step-text">{step.title}</span>
              </li>
            ))}
          </ol>

          {paused && task.resumeHint && (
            <p className="bot-custody-steer-echo">
              {zh && task.resumeReason === 'cli_unconfirmed'
                ? '命令行工具可能已执行任务。请先核对输出和工作区，继续将发起新请求。'
                : zh && task.resumeReason === 'attachment_unavailable'
                  ? '附件读取失败，任务尚未发送。请恢复原附件后继续，或重新选择文件并新建任务。'
                  : zh &&
                      (task.nativePrompt?.state === 'pending' ||
                        task.nativePrompt?.state === 'accepted') &&
                      (task.resumeReason === 'transient_error' ||
                        task.resumeReason === 'interrupted_by_restart')
                    ? '请先核对原会话、附件和补充指令。继续将发送新请求，如仍需要原附件或指令，请重新提供。'
                    : task.resumeHint}
            </p>
          )}
          {latestSteerNote && !terminal && (
            <p className="bot-custody-steer-echo" data-custody-steer-echo>
              <span>{zh ? '补充指令：' : 'Latest steering note: '}</span>
              <span>{latestSteerNote}</span>
            </p>
          )}

          {pendingApprovals.length > 0 && taskLedger && (
            <div className="bot-custody-approvals">
              {pendingApprovals.map((approval) => (
                <div key={approval.id} className="bot-custody-approval-item">
                  <div className="bot-custody-approval-copy">
                    <strong>{approval.summary}</strong>
                    {approval.operation && <code>{approval.operation}</code>}
                  </div>
                  <div className="bot-interactive-actions bot-custody-approval-actions">
                    <button
                      type="button"
                      className="bot-interactive-secondary"
                      disabled={busyAction !== null}
                      onClick={async () => {
                        setBusyAction(approval.id);
                        try {
                          await taskLedger.resolveApproval(task.id, approval.id, 'rejected');
                        } finally {
                          if (mountedRef.current) setBusyAction(null);
                        }
                      }}
                    >
                      {zh ? '拒绝' : 'Reject'}
                    </button>
                    <button
                      type="button"
                      className="bot-interactive-primary"
                      disabled={busyAction !== null}
                      onClick={async () => {
                        setBusyAction(approval.id);
                        try {
                          await taskLedger.resolveApproval(task.id, approval.id, 'approved');
                        } finally {
                          if (mountedRef.current) setBusyAction(null);
                        }
                      }}
                    >
                      {zh ? '批准继续' : 'Approve'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="bot-custody-guard-line">
            <span>
              {terminal
                ? zh
                  ? `${tierLabel} · 自动重试 ${task.retryCount} / ${task.budget.maxRetries}`
                  : `${tierLabel} · Retries ${task.retryCount} / ${task.budget.maxRetries}`
                : task.retryCount > 0
                  ? zh
                    ? `断点保护已开启 · 重试 ${task.retryCount} / ${task.budget.maxRetries}`
                    : `Checkpoints active · Retries ${task.retryCount} / ${task.budget.maxRetries}`
                  : zh
                    ? '断点保护已开启'
                    : 'Checkpoints active'}
            </span>
            {live && <span>{zh ? '防休眠已开启' : 'Sleep prevention active'}</span>}
          </div>
        </div>
      </div>
    </section>
  );
}

export interface BotCustodyProgressCardProps {
  language: BotLanguage;
  task: BotTaskRecord;
  taskLedger: BotTasksController;
  botProfile?: string | null;
  harnessFocus?: HarnessFocusEvent | null;
  harnessSteps?: HarnessStepsEvent | null;
  suppressPendingApprovals?: boolean;
}

export function BotCustodyProgressCard({
  language,
  task,
  taskLedger,
  botProfile,
  harnessFocus,
  harnessSteps,
  suppressPendingApprovals = false,
}: BotCustodyProgressCardProps) {
  return (
    <BotCustodyStageCard
      language={language}
      task={task}
      botProfile={botProfile}
      harnessFocus={harnessFocus}
      harnessSteps={harnessSteps}
      taskLedger={taskLedger}
      suppressPendingApprovals={suppressPendingApprovals}
      defaultExpanded
    />
  );
}

export interface BotCustodyReportCardProps {
  language: BotLanguage;
  bot: BotCardView;
  slug: string | null;
  workspace?: string | null;
  task: BotTaskRecord;
  harnessFocus?: HarnessFocusEvent | null;
  harnessSteps?: HarnessStepsEvent | null;
  onForwardReport?: (text: string) => void;
  onRetry?: (taskId: string) => void;
}

export function BotCustodyReportCard({
  language,
  bot,
  slug,
  workspace,
  task,
  harnessFocus,
  harnessSteps,
  onForwardReport,
  onRetry,
}: BotCustodyReportCardProps) {
  const zh = language === 'zh';
  const completed = task.status === 'completed';
  const failed = task.status === 'failed';
  const verification = botTaskVerification(task, language);
  const summary =
    task.delivery?.summary?.trim() ||
    task.lastError?.message ||
    (completed
      ? zh
        ? '托管任务已执行完毕。'
        : 'The custody task finished.'
      : zh
        ? '托管任务已停止。'
        : 'The custody task stopped.');
  const heading = completed
    ? zh
      ? '托管完成汇报'
      : 'Custody complete'
    : failed
      ? zh
        ? '托管未能完成'
        : 'Custody failed'
      : zh
        ? '托管已停止'
        : 'Custody stopped';

  return (
    <div
      className="bot-turn bot-turn--assistant bot-custody-turn"
      data-portrait-gutter="true"
      data-custody-report-card
      data-custody-outcome={task.status}
    >
      <div className="bot-custody-report-stack">
        <BotCustodyStageCard
          language={language}
          task={task}
          botProfile={bot.profile}
          harnessFocus={harnessFocus}
          harnessSteps={harnessSteps}
          defaultExpanded={false}
          embedded
        />

        <article className="bot-message bot-message--assistant bot-onboarding-bubble bot-custody-report">
          <header className="bot-custody-report-header">
            <div className="bot-custody-status-group">
              <span className="bot-onboarding-summary-icon" aria-hidden="true">
                {completed ? (
                  <ShieldCheck size={13} strokeWidth={2} />
                ) : (
                  <Pause size={12} strokeWidth={2} />
                )}
              </span>
              <h3>{heading}</h3>
            </div>
            {verification && (
              <span className="bot-custody-meta-pill" data-verification={verification.state}>
                {verification.label}
              </span>
            )}
          </header>

          <div className="bot-custody-report-body">
            <BotMarkdown
              text={summary}
              language={language}
              workspace={workspace}
              sessionId={task.sessionId}
            />
          </div>

          {!!task.delivery?.artifacts?.length && (
            <div className="bot-custody-report-artifacts">
              <BotTaskArtifactList task={task} language={language} />
            </div>
          )}

          {(onForwardReport || (!completed && onRetry)) && (
            <footer className="bot-custody-report-footer">
              <div className="bot-custody-report-actions">
                {onForwardReport && (
                  <button
                    type="button"
                    className="bot-onboarding-dismiss bot-custody-inline-action"
                    onClick={() => onForwardReport(summary)}
                  >
                    <Forward size={12} aria-hidden="true" />
                    {zh ? '转发给伙伴' : 'Forward to Bot'}
                  </button>
                )}
                {!completed && onRetry && (
                  <button
                    type="button"
                    className="bot-onboarding-dismiss bot-custody-inline-action"
                    onClick={() => onRetry(task.id)}
                  >
                    <RotateCcw size={12} aria-hidden="true" />
                    {zh ? '重新托管' : 'Retry custody'}
                  </button>
                )}
              </div>
            </footer>
          )}
        </article>
      </div>
      <AssistantPortrait bot={bot} slug={slug} />
    </div>
  );
}
