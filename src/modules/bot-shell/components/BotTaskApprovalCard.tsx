import { useRef, useState } from 'react';
import type {
  BotTaskApproval,
  BotTaskRecord,
} from '../../../../electron/modules/bot-task-ledger/types';
import type { BotTaskApprovalOutcome } from '../hooks/useBotTasks';
import type { BotCardView, BotLanguage } from '../model/types';
import './bot-task-approval-card.css';

export interface BotTaskApprovalCardController {
  resolveApproval: (
    taskId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    noteOrOptions?: string | { note?: string; onReject?: 'resume' | 'pause' | 'cancel' }
  ) => Promise<BotTaskApprovalOutcome | void>;
}

/** 来源：群聊显示群名，私聊显示 Bot 名，避免跨群盲批。 */
export function botTaskSourceLabel(
  task: BotTaskRecord,
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[],
  botName?: string
): string {
  if (task.groupId) {
    const room = cards?.find((card) => card.sessionId === task.groupId);
    return room?.displayName?.trim() || `群 ${task.groupId}`;
  }
  return botName?.trim() || task.botId;
}

const KIND_LABELS: Record<string, { zh: string; en: string }> = {
  command: { zh: '命令执行', en: 'Command' },
  'file-delete': { zh: '文件删除', en: 'File delete' },
  network: { zh: '网络访问', en: 'Network' },
};

function kindLabel(kind: string, zh: boolean) {
  return KIND_LABELS[kind]?.[zh ? 'zh' : 'en'] ?? kind;
}

type LocalDecision = 'approved' | 'rejected-step' | 'rejected-pause';

/**
 * 可复用任务审批卡：先展示来源、对象、目标、操作，再对指定
 * taskId+approvalId 限次提交一次决定。完结后收成单行回执，
 * 不会跳到下一项沿用刚才的点击。
 */
export function BotTaskApprovalCard({
  task,
  approval,
  language = 'zh',
  controller,
  showActionSource,
  sourceLabel,
  cards,
  botName,
}: {
  task: BotTaskRecord;
  approval: BotTaskApproval;
  language?: BotLanguage;
  controller: BotTaskApprovalCardController;
  showActionSource?: boolean;
  sourceLabel?: string;
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[];
  botName?: string;
}) {
  const zh = language === 'zh';
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [localDecision, setLocalDecision] = useState<LocalDecision | null>(null);
  // 限次：一条审批只允许一次在途/成功提交，防连点与跨窗口重复。
  const spent = useRef(false);

  const source = sourceLabel ?? botTaskSourceLabel(task, cards, botName);
  const actionSource =
    sourceLabel || showActionSource
      ? ' · ' + (sourceLabel || task.groupId ? source : (zh ? '私聊 ' : 'Direct chat ') + source)
      : '';
  const scope = task.cwd?.trim() || (zh ? '当前会话' : 'this conversation');
  const decided = approval.decision ?? localDecision;

  if (decided || stale) {
    const receipt = stale
      ? zh
        ? '该审批已过期或已处理，未重复提交'
        : 'This request already expired or was handled; nothing was resubmitted'
      : decided === 'approved' || approval.decision === 'approved'
        ? zh
          ? '已批准 · 仅执行这一步'
          : 'Approved · this step only'
        : decided === 'rejected-pause'
          ? zh
            ? '已拒绝并暂停任务'
            : 'Rejected and paused the task'
          : decided === 'rejected-step'
            ? zh
              ? '已拒绝这一步，其他步骤仍可继续'
              : 'Rejected this step · the task continues'
            : zh
              ? '已拒绝'
              : 'Rejected';
    return (
      <p
        className="bot-task-approval-receipt"
        data-bot-approval-receipt
        data-task-id={task.id}
        data-approval-id={approval.id}
      >
        {receipt}
      </p>
    );
  }

  async function decide(action: LocalDecision) {
    if (spent.current || busy) return;
    spent.current = true;
    setBusy(true);
    setError('');
    let outcome: BotTaskApprovalOutcome | void;
    try {
      if (action === 'approved') {
        outcome = await controller.resolveApproval(task.id, approval.id, 'approved');
      } else if (action === 'rejected-step') {
        outcome = await controller.resolveApproval(task.id, approval.id, 'rejected', {
          onReject: 'resume',
        });
      } else {
        outcome = await controller.resolveApproval(task.id, approval.id, 'rejected', {
          onReject: 'pause',
        });
      }
    } catch {
      outcome = 'failed';
    }
    setBusy(false);
    if (outcome === 'resolved' || outcome === undefined) {
      setLocalDecision(action);
      return;
    }
    if (outcome === 'stale') {
      setStale(true);
      return;
    }
    spent.current = false;
    setError(zh ? '未能提交审批，请重试。' : 'Could not submit the decision. Try again.');
  }

  return (
    <section
      className="bot-task-approval-card"
      role="group"
      aria-label={zh ? '审批请求' : 'Approval request'}
      data-bot-task-approval-card
      data-task-id={task.id}
      data-approval-id={approval.id}
      aria-busy={busy || undefined}
    >
      <p className="bot-task-approval-line">
        <strong>
          {zh ? '来源 ' : 'From '}
          {source}
        </strong>
        {zh ? ' 请求 · ' : ' requests · '}
        <span>{approval.summary}</span>
      </p>
      <p className="bot-task-approval-meta">
        {zh ? '对象 ' : 'Target '}
        {scope}
        {zh ? ' · 类别 ' : ' · kind '}
        {kindLabel(approval.kind, zh)}
        {zh ? ' · 授权 1 次（仅此一步）' : ' · 1-time authorization (this step only)'}
      </p>
      <details className="bot-task-approval-technical">
        <summary>{zh ? '技术详情' : 'Technical details'}</summary>
        {approval.operation && <code>{approval.operation}</code>}
        <p>
          {zh ? '风险 ' : 'Risk '}
          {approval.risk === 'high' ? (zh ? '高' : 'high') : zh ? '普通' : 'normal'}
          {zh ? ' · 任务 ' : ' · task '}
          {task.id} · {approval.id}
        </p>
      </details>
      <div className="bot-task-approval-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide('approved')}
          data-bot-approval-approve
        >
          {zh ? '批准这一步' : 'Approve this step'}
          {actionSource}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide('rejected-step')}
          data-bot-approval-reject-step
        >
          {zh ? '拒绝这一步' : 'Reject this step'}
          {actionSource}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide('rejected-pause')}
          data-bot-approval-reject-pause
        >
          {zh ? '拒绝并暂停任务' : 'Reject and pause'}
          {actionSource}
        </button>
      </div>
      {error && (
        <p role="alert" className="bot-error">
          {error}
        </p>
      )}
    </section>
  );
}
