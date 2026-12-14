/** Plain JSON contracts shared by the desktop bridge and renderer. */
import type {
  BotTaskApprovalDecision,
  BotTaskEvent,
  BotTaskLedgerChange,
  BotTaskListFilter,
  BotTaskRecord,
  CreateBotTaskInput,
} from '../modules/bot-task-ledger/types';

/** These deliveries request a read-only status receipt from the RPE Host. */
export function botTaskNeedsOracle(task: BotTaskRecord): boolean {
  return (
    task.tier === 'overnight' ||
    task.metadata?.tier === 'overnight' ||
    task.metadata?.requireOracleReceipt === true ||
    (typeof task.metadata?.rpeOperationId === 'string' && !!task.metadata.rpeOperationId.trim())
  );
}

export interface BotTaskResolveApprovalOptions {
  note?: string;
  onReject?: 'resume' | 'pause' | 'cancel';
}

export interface BotTaskLedgerApi {
  create(input: CreateBotTaskInput): Promise<BotTaskRecord>;
  overview?(): Promise<{ tasks: BotTaskRecord[]; recoveryBackupPath: string | null }>;
  list(filter?: BotTaskListFilter): Promise<BotTaskRecord[]>;
  get(taskId: string): Promise<BotTaskRecord | undefined>;
  events(taskId: string): Promise<BotTaskEvent[]>;
  cancel(taskId: string, reason?: string): Promise<BotTaskRecord>;
  pause(taskId: string, reason?: string): Promise<BotTaskRecord>;
  resume(taskId: string): Promise<BotTaskRecord>;
  steer?(taskId: string, text: string): Promise<{ task: BotTaskRecord; deliveredLive: boolean }>;
  retryTask?(taskId: string): Promise<{ ok: true; task: BotTaskRecord }>;
  resolveApproval(
    taskId: string,
    approvalId: string,
    decision: BotTaskApprovalDecision,
    noteOrOptions?: string | BotTaskResolveApprovalOptions
  ): Promise<BotTaskRecord>;
  acknowledge(taskId: string): Promise<BotTaskRecord>;
  onChanged(callback: (change: BotTaskLedgerChange) => void): () => void;
}
