import type {
  BotTaskRecord,
  BotTaskStatus,
} from '../../../../electron/modules/bot-task-ledger/types';
import { botTaskNeedsOracle } from '../../../../electron/shared/bot-task-ledger';
import type { BotLanguage } from './types';

const executionLabels: Record<BotTaskStatus, Record<BotLanguage, string>> = {
  queued: { zh: '排队中', en: 'Queued' },
  running: { zh: '运行中', en: 'Running' },
  awaiting_approval: { zh: '待审批', en: 'Awaiting approval' },
  paused: { zh: '已暂停', en: 'Paused' },
  retrying: { zh: '重试中', en: 'Retrying' },
  completed: { zh: '执行完成', en: 'Execution complete' },
  failed: { zh: '执行失败', en: 'Execution failed' },
  cancelled: { zh: '已取消', en: 'Cancelled' },
};

export function botTaskExecutionLabel(task: BotTaskRecord, language: BotLanguage) {
  return executionLabels[task.status][language];
}

const verificationLabels = {
  not_applicable: { zh: '无需核对', en: 'No check needed' },
  unavailable: { zh: '暂未核对', en: 'Not checked yet' },
  awaiting_confirmation: { zh: '等待你确认', en: 'Awaiting your confirmation' },
  confirmed: { zh: '已确认，待运行', en: 'Confirmed · ready to run' },
  verified: { zh: '已核对', en: 'Checked' },
  failed: { zh: '核对未通过', en: 'Check failed' },
  pending: { zh: '等待核对', en: 'Check pending' },
  unverified: { zh: '未核对', en: 'Not checked' },
};

export function botProposalReferences(task: BotTaskRecord) {
  const check = task.delivery?.oracleCheck;
  const session = check?.session;
  if (
    task.backend !== 'oriaCore' ||
    task.status !== 'completed' ||
    !session ||
    session.sessionId !== task.sessionId
  )
    return [];
  const receipts =
    check.receipts ?? (task.delivery?.oracleReceipt ? [task.delivery.oracleReceipt] : []);
  return receipts.flatMap((receipt) =>
    receipt.sourceOperationId || receipt.status === 'awaiting_confirmation'
      ? [
          {
            operationId: receipt.sourceOperationId ?? receipt.operationId,
            claimed: !!receipt.sourceOperationId,
            status: receipt.status,
            summary: receipt.summary,
          },
        ]
      : []
  );
}

function verificationState(task: BotTaskRecord): keyof typeof verificationLabels | undefined {
  if (!task.delivery && task.status !== 'completed') return undefined;
  const receipt = task.delivery?.oracleReceipt;
  const check = task.delivery?.oracleCheck;
  if (receipt?.status === 'awaiting_confirmation' && check?.session) return 'awaiting_confirmation';
  if (receipt?.status === 'confirmed' && receipt.sourceOperationId) return 'confirmed';
  if (check?.state === 'not_applicable' || check?.state === 'unavailable') return check.state;
  if (check?.state === 'pending' && receipt?.status === 'awaiting_confirmation')
    return 'awaiting_confirmation';
  if (check?.state === 'pending' && !receipt) return 'pending';
  const target = check ? undefined : task.metadata?.rpeOperationId;
  if (
    !receipt ||
    typeof receipt.operationId !== 'string' ||
    !receipt.operationId.trim() ||
    typeof receipt.status !== 'string' ||
    !receipt.status.trim() ||
    !Number.isFinite(receipt.verifiedAt) ||
    ![receipt.proposalId, receipt.runId, receipt.digest].every(
      (id) => id === null || typeof id === 'string'
    ) ||
    (typeof target === 'string' && target.trim() !== receipt.operationId)
  )
    return botTaskNeedsOracle(task) ? 'unavailable' : 'unverified';

  switch (receipt.status) {
    case 'succeeded':
      return check?.state === 'checked' && receipt.runId && receipt.artifact
        ? 'verified'
        : 'unverified';
    case 'rejected':
    case 'failed':
    case 'conflict':
      return 'failed';
    case 'cancelled':
    case 'interrupted':
    case 'unsupported':
    case 'forbidden':
      return 'unverified';
    default:
      return check?.state === 'pending' ? 'pending' : 'unverified';
  }
}

export function botTaskVerification(task: BotTaskRecord, language: BotLanguage) {
  const state = verificationState(task);
  if (!state) return undefined;
  return {
    state,
    label: verificationLabels[state][language],
    detail: verificationDetails[state][language],
  };
}

/** Plain-language explanation shown inside the expandable technical detail. */
const verificationDetails: Record<keyof typeof verificationLabels, Record<BotLanguage, string>> = {
  not_applicable: {
    zh: '这类结果没有可自动核对的内容。',
    en: 'This kind of result has nothing to check automatically.',
  },
  unavailable: {
    zh: '这次没有拿到可核对的记录，结果尚未核对。',
    en: 'No checkable record was available, so the result has not been checked.',
  },
  awaiting_confirmation: {
    zh: '需要你先确认，之后才会核对。',
    en: 'It waits for your confirmation before it can be checked.',
  },
  confirmed: { zh: '已确认，等待运行。', en: 'Confirmed and waiting to run.' },
  verified: {
    zh: '已与运行记录核对一致。',
    en: 'It matches the recorded run.',
  },
  failed: {
    zh: '与运行记录不符，请查看下方细节。',
    en: 'It does not match the recorded run; see the details below.',
  },
  pending: { zh: '核对仍在进行。', en: 'The check is still running.' },
  unverified: {
    zh: '这次结果没有可供核对的记录。',
    en: 'This result has no record to check against.',
  },
};

/** Receipt acknowledgement only updates inbox state; it is never an acceptance. */
export const botTaskReceiptCopy: Record<
  'label' | 'done' | 'title' | 'note',
  Record<BotLanguage, string>
> = {
  label: { zh: '标为已收到', en: 'Mark as received' },
  done: { zh: '已收到', en: 'Received' },
  title: { zh: '只更新收件状态，不代表验收通过', en: 'Updates inbox status only, not acceptance' },
  note: {
    zh: '只更新收件状态，不代表验收通过。',
    en: "Only updates inbox status; it doesn't mean the result was accepted.",
  },
};
