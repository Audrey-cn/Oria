import { useEffect, useState } from 'react';
import type {
  BotTaskApproval,
  BotTaskRecord,
} from '../../../../electron/modules/bot-task-ledger/types';
import type { BotTasksController } from '../hooks/useBotTasks';
import { hasPendingApproval, isInboxTask } from '../hooks/useBotTasks';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotGlassModal } from './BotGlassModal';
import { BotTaskDeliveryCard, BotTaskOutcomeBadges, formatTierLabel } from './BotTaskDeliveryCard';
import { BotTaskApprovalCard } from './BotTaskApprovalCard';
import './bot-task-inbox.css';

const LIVE = ['queued', 'running', 'retrying', 'awaiting_approval'];
const MAX_VISIBLE = 4;

/** 展开态与审批卡都绑定 task+approval 两者，避免复用串单。 */
function approvalKey(task: BotTaskRecord, approval: BotTaskApproval) {
  return `${task.id}:${approval.id}`;
}

function groupSessionIds(cards?: readonly Pick<BotCardView, 'sessionId' | 'kind'>[]) {
  return new Set(
    (cards ?? []).flatMap((card) =>
      card.kind === 'group' && card.sessionId ? [card.sessionId] : []
    )
  );
}

/** Tasks worth surfacing next to the conversation: live, awaiting approval or unsigned. */
export function selectStripTasks(
  tasks: readonly BotTaskRecord[],
  botIds: ReadonlyArray<string | null | undefined>
): BotTaskRecord[] {
  const ids = new Set(botIds.filter((id): id is string => !!id));
  return tasks.filter(
    (task) =>
      ids.has(task.botId) &&
      !task.groupId &&
      (LIVE.includes(task.status) || hasPendingApproval(task) || isInboxTask(task))
  );
}

/**
 * Cross-room approvals belonging to this Bot. A private chat must not approve
 * them blind; it only offers a named “view request” entry per room, expanded
 * in place. Room membership mirrors `selectBotActivityTasks`.
 */
export function selectCrossGroupApprovalTasks(
  tasks: readonly BotTaskRecord[],
  botIds: ReadonlyArray<string | null | undefined>,
  cards?: readonly Pick<BotCardView, 'sessionId' | 'kind'>[]
): BotTaskRecord[] {
  const ids = new Set(botIds.filter((id): id is string => !!id));
  const rooms = groupSessionIds(cards);
  return tasks.filter(
    (task) =>
      ids.has(task.botId) &&
      hasPendingApproval(task) &&
      (!!task.groupId || (!!task.sessionId && rooms.has(task.sessionId)))
  );
}

/**
 * 跨群来源必须真实：已知群显示群名，未知群显示“未知群 + 群 ID”，
 * 任何情况都不冒用私聊 Bot 名。
 */
export function crossGroupSourceLabel(
  task: BotTaskRecord,
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[],
  language: BotLanguage = 'zh'
): string {
  const zh = language === 'zh';
  const roomId = task.groupId?.trim() || task.sessionId?.trim();
  const room = roomId ? cards?.find((card) => card.sessionId === roomId) : undefined;
  const name = room?.displayName?.trim();
  if (name) return name;
  const id = roomId || task.botId;
  return zh ? `未知群（${id}）` : `Unknown group (${id})`;
}

export function BotConversationTaskStrip({
  tasks,
  language = 'zh',
  controller,
  onOpenInbox,
  crossGroupTasks,
  cards,
  botName,
  conversationKey,
}: {
  tasks: BotTaskRecord[];
  language?: BotLanguage;
  controller: Pick<BotTasksController, 'resolveApproval' | 'acknowledgeTask'> &
    Partial<Pick<BotTasksController, 'tasks' | 'loadEvents'>>;
  onOpenInbox?: () => void;
  /** Group-scoped approvals excluded from this chat; shown as named links only. */
  crossGroupTasks?: BotTaskRecord[];
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName' | 'kind'>[];
  botName?: string;
  /** 跨会话清理选择：换会话即收起原位展开的审批卡。 */
  conversationKey?: string;
}) {
  const zh = language === 'zh';
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  // Local receipt, never a ledger acknowledgement. A new delivery starts fresh.
  const [copied, setCopied] = useState<null | { taskId: string; at: number }>(null);
  const viewed = tasks.find((task) => task.id === viewId && isInboxTask(task));
  const resolved = controller.tasks?.find((task) =>
    task.approvals.some((a) => a.decision && approvalKey(task, a) === openKey)
  );
  const decision = resolved?.approvals.find((a) => approvalKey(resolved, a) === openKey)?.decision;
  useEffect(() => {
    setCopied(null);
    setViewId(null);
    setOpenKey(null);
  }, [conversationKey]);
  const crossGroup = crossGroupTasks ?? [];
  if (!tasks.length && !crossGroup.length && !resolved) return null;
  const attention = tasks.some((task) => hasPendingApproval(task) || isInboxTask(task));
  const visible = tasks.slice(0, MAX_VISIBLE);
  return (
    <section
      className="bot-task-strip"
      aria-label="当前 Bot 任务"
      data-attention={attention}
      data-bot-task-strip
    >
      {viewed && (
        <BotGlassModal title={zh ? '任务结果' : 'Task result'} onClose={() => setViewId(null)}>
          <BotTaskDeliveryCard
            task={viewed}
            language={language}
            onScreenshotCopied={() => {
              if (viewed.delivery)
                setCopied({ taskId: viewed.id, at: viewed.delivery.deliveredAt });
            }}
            onClosePreviewToChat={() => setViewId(null)}
            onAcknowledge={controller.acknowledgeTask}
            loadEvents={controller.loadEvents}
          />
          <button className="bot-modal-button" type="button" onClick={() => setViewId(null)}>
            {zh ? '回到原对话' : 'Back to conversation'}
          </button>
        </BotGlassModal>
      )}
      {resolved && decision && (
        <div role="status" className="bot-task-strip-head">
          <span>
            {resolved.groupId
              ? crossGroupSourceLabel(resolved, cards, language)
              : zh
                ? '私聊'
                : 'Direct chat'}{' '}
            ·{' '}
            {decision === 'approved'
              ? zh
                ? '已批准这一次'
                : 'Approved once'
              : zh
                ? '已拒绝'
                : 'Rejected'}{' '}
            · {resolved.title}
          </span>
          <button type="button" onClick={() => setOpenKey(null)}>
            {zh ? '知道了' : 'Dismiss'}
          </button>
        </div>
      )}
      <header className="bot-task-strip-head">
        <strong>后台任务 · {tasks.length}</strong>
        {onOpenInbox && (
          <button type="button" onClick={onOpenInbox}>
            {zh ? '任务队列与定时任务' : 'Task queue and schedules'}
          </button>
        )}
      </header>
      <ul className="bot-task-strip-list scrollbar-auto-hide">
        {visible.map((task) => {
          const copiedHere = task.id === copied?.taskId && task.delivery?.deliveredAt === copied.at;
          const pending = task.approvals.filter((item) => !item.decision);
          const expanded = pending.some((approval) => openKey === approvalKey(task, approval));
          return (
            <li
              key={task.id}
              className={`bot-task-strip-item${expanded ? ' bot-task-strip-item--expanded' : ''}`}
              data-task-id={task.id}
            >
              <span className="bot-task-strip-title" title={task.prompt}>
                {task.title || task.prompt.slice(0, 40)}
              </span>
              <span className="bot-task-badges">
                <span className="bot-task-badge">{formatTierLabel(task.tier, language)}</span>
                <BotTaskOutcomeBadges task={task} language={language} />
                {isInboxTask(task) && (
                  <span role="status" className="bot-task-badge">
                    {copiedHere
                      ? zh
                        ? '已复制截图，未发送'
                        : 'Screenshot copied, not sent'
                      : zh
                        ? '待查看'
                        : 'Ready to view'}
                  </span>
                )}
                {pending.map((approval) => {
                  const key = approvalKey(task, approval);
                  return (
                    <button
                      key={key}
                      type="button"
                      data-bot-view-approval
                      data-task-id={task.id}
                      data-approval-id={approval.id}
                      aria-expanded={openKey === key}
                      onClick={() => setOpenKey(openKey === key ? null : key)}
                    >
                      {crossGroup.length
                        ? zh
                          ? '查看私聊请求'
                          : 'View direct request'
                        : zh
                          ? '查看请求'
                          : 'View request'}
                    </button>
                  );
                })}
                {!pending.length && isInboxTask(task) && (
                  <button type="button" onClick={() => setViewId(task.id)}>
                    {copiedHere
                      ? zh
                        ? '再次查看'
                        : 'View again'
                      : zh
                        ? '查看结果'
                        : 'View result'}
                  </button>
                )}
              </span>
              {pending.map((approval) =>
                openKey === approvalKey(task, approval) ? (
                  <BotTaskApprovalCard
                    key={approvalKey(task, approval)}
                    task={task}
                    approval={approval}
                    language={language}
                    showActionSource
                    controller={controller}
                    cards={cards}
                    botName={botName}
                  />
                ) : null
              )}
            </li>
          );
        })}
        {crossGroup.map((task) =>
          task.approvals
            .filter((item) => !item.decision)
            .map((approval) => {
              const key = approvalKey(task, approval);
              const expanded = openKey === key;
              // 跨群来源永远真实：已知群用群名，未知群显式标注，不用私聊 Bot 名。
              const source = crossGroupSourceLabel(task, cards, language);
              return (
                <li
                  key={key}
                  className={`bot-task-strip-item bot-task-strip-cross${
                    expanded ? ' bot-task-strip-item--expanded' : ''
                  }`}
                  data-task-id={task.id}
                  data-approval-id={approval.id}
                  data-bot-cross-group-item
                >
                  <span className="bot-task-strip-title">
                    {zh ? `来自群的待审批 · ${source}` : `Approval in group · ${source}`}
                  </span>
                  <button
                    type="button"
                    data-bot-view-approval
                    data-task-id={task.id}
                    data-approval-id={approval.id}
                    aria-expanded={expanded}
                    onClick={() => setOpenKey(expanded ? null : key)}
                  >
                    {zh ? '查看请求' : 'View request'}
                  </button>
                  {expanded && (
                    <BotTaskApprovalCard
                      key={key}
                      task={task}
                      approval={approval}
                      language={language}
                      controller={controller}
                      sourceLabel={source}
                      cards={cards}
                      botName={botName}
                    />
                  )}
                </li>
              );
            })
        )}
      </ul>
    </section>
  );
}
