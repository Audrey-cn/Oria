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

/** A task start/cancel the Agent asked for; nothing happens until the user confirms it in the app. */
export interface AgentTaskProposal {
  id: string;
  kind: 'start' | 'cancel';
  createdAt: number;
  expiresAt: number;
  /** `start`: who should run it (profile name, `default`, or a Bot display name). */
  bot?: string;
  title?: string;
  prompt?: string;
  mode?: 'custody' | 'overnight';
  acceptanceCriteria?: string;
  /** `cancel`: the task to stop. */
  taskId?: string;
  taskTitle?: string;
}

export type AgentTaskProposalDecision = 'confirmed' | 'dismissed';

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
  /** Agent-requested starts/cancels waiting for the user's confirmation. */
  listAgentProposals?(): Promise<AgentTaskProposal[]>;
  resolveAgentProposal?(
    id: string,
    decision: AgentTaskProposalDecision
  ): Promise<{ ok: boolean; status: 'confirmed' | 'dismissed' | 'expired' | 'unknown' }>;
  onAgentProposal?(callback: (proposals: AgentTaskProposal[]) => void): () => void;
}
