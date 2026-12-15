import { createHash, randomUUID } from 'node:crypto';
import type { AgentTaskProposal, AgentTaskProposalDecision } from '../../shared/bot-task-ledger';
import { isTerminalBotTaskStatus, BOT_TASK_STATUSES } from './types';
import type { BotTaskRecord, BotTaskStatus } from './types';

/**
 * What the Agent may do with the Bot task ledger, through the local authenticated bridge.
 *
 * Reading and steering act directly (steering is the same soft note the task card offers).
 * Starting and cancelling are decisions with side effects, so the Agent can only file a
 * proposal; the desktop shows it as the existing custody launch card (or a cancel
 * confirmation) and nothing happens until the user confirms.
 */

const PROPOSAL_TTL_MS = 30 * 60_000;
const MAX_PENDING_PROPOSALS = 20;
const MAX_LIST_ROWS = 30;
const SUMMARY_CHARS = 300;
export const AGENT_TASK_PROMPT_MAX = 8_000;
export const AGENT_TASK_NOTE_MAX = 2_000;

type ProposalStatus = 'pending' | 'confirmed' | 'dismissed' | 'expired';

interface StoredProposal {
  proposal: AgentTaskProposal;
  key: string;
  status: ProposalStatus;
}

export class AgentTaskProposalStore {
  private readonly items = new Map<string, StoredProposal>();
  private readonly listeners = new Set<(pending: AgentTaskProposal[]) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Same request while still pending returns the same proposal, so a retried tool call is idempotent. */
  create(
    draft: Omit<AgentTaskProposal, 'id' | 'createdAt' | 'expiresAt'>
  ): { proposal: AgentTaskProposal; duplicate: boolean } | { error: string } {
    this.expire();
    const key = createHash('sha256').update(JSON.stringify(draft)).digest('hex');
    for (const entry of this.items.values()) {
      if (entry.status === 'pending' && entry.key === key)
        return { proposal: entry.proposal, duplicate: true };
    }
    if (this.pending().length >= MAX_PENDING_PROPOSALS)
      return {
        error: 'Too many requests are waiting for the user. Ask them to review the open ones.',
      };
    const at = this.now();
    const proposal: AgentTaskProposal = {
      ...draft,
      id: randomUUID(),
      createdAt: at,
      expiresAt: at + PROPOSAL_TTL_MS,
    };
    this.items.set(proposal.id, { proposal, key, status: 'pending' });
    this.emit();
    return { proposal, duplicate: false };
  }

  get(id: string): { proposal: AgentTaskProposal; status: ProposalStatus } | undefined {
    this.expire();
    const entry = this.items.get(id);
    return entry && { proposal: entry.proposal, status: entry.status };
  }

  pending(): AgentTaskProposal[] {
    this.expire();
    return [...this.items.values()]
      .filter((entry) => entry.status === 'pending')
      .map((entry) => entry.proposal)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  settle(id: string, status: 'confirmed' | 'dismissed'): boolean {
    this.expire();
    const entry = this.items.get(id);
    if (!entry || entry.status !== 'pending') return false;
    entry.status = status;
    this.emit();
    return true;
  }

  subscribe(listener: (pending: AgentTaskProposal[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private expire(): void {
    const at = this.now();
    let changed = false;
    for (const [id, entry] of this.items) {
      if (entry.status === 'pending' && entry.proposal.expiresAt <= at) {
        entry.status = 'expired';
        changed = true;
      }
      // Settled records only exist to answer a late duplicate; drop them after a day.
      if (entry.status !== 'pending' && at - entry.proposal.expiresAt > 24 * 3_600_000)
        this.items.delete(id);
    }
    if (changed) this.emit(false);
  }

  private emit(expire = true): void {
    const pending = expire
      ? this.pending()
      : [...this.items.values()]
          .filter((entry) => entry.status === 'pending')
          .map((entry) => entry.proposal);
    for (const listener of [...this.listeners]) {
      try {
        listener(pending);
      } catch {
        // A faulty listener must not break the store.
      }
    }
  }
}

export interface AgentTaskLedgerReader {
  listTasks(filter?: { status?: readonly BotTaskStatus[] }): Promise<BotTaskRecord[]>;
  getTask(taskId: string): Promise<BotTaskRecord | undefined>;
}

export interface AgentTaskRunner {
  steerTask(taskId: string, text: string): Promise<{ task: BotTaskRecord; deliveredLive: boolean }>;
  cancelTask(taskId: string, reason?: string): Promise<BotTaskRecord>;
}

export interface AgentTaskPort {
  list(args: { status?: string; bot?: string }): Promise<Record<string, unknown>>;
  start(args: {
    bot: string;
    title?: string;
    prompt: string;
    mode: string;
    acceptance_criteria?: string;
  }): Promise<Record<string, unknown>>;
  steer(args: { task_id: string; note: string }): Promise<Record<string, unknown>>;
  cancel(args: { task_id: string }): Promise<Record<string, unknown>>;
  /** The user's decision from the desktop UI. */
  resolve(
    id: string,
    decision: AgentTaskProposalDecision
  ): Promise<{ ok: boolean; status: 'confirmed' | 'dismissed' | 'expired' | 'unknown' }>;
}

function clip(value: string | undefined, max: number): string | undefined {
  const text = value?.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function profileOf(task: BotTaskRecord): string {
  const raw = task.metadata?.profileId;
  if (raw === null) return 'default';
  return typeof raw === 'string' && raw.trim() ? raw.trim() : task.botId.replace(/^profile:/, '');
}

function matchesBot(task: BotTaskRecord, bot: string): boolean {
  const wanted = bot.trim().toLowerCase();
  return [task.botId, task.botId.replace(/^profile:/, ''), profileOf(task)].some(
    (candidate) => candidate.toLowerCase() === wanted
  );
}

function row(task: BotTaskRecord) {
  return {
    id: task.id,
    bot: profileOf(task),
    title: task.title,
    status: task.status,
    tier: task.tier,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    ...(task.resumeReason ? { resume_reason: task.resumeReason } : {}),
    ...(task.resumeHint ? { resume_hint: clip(task.resumeHint, SUMMARY_CHARS) } : {}),
    ...(task.checkpoint ? { progress: clip(task.checkpoint.summary, SUMMARY_CHARS) } : {}),
    ...(task.lastError ? { last_error: clip(task.lastError.message, SUMMARY_CHARS) } : {}),
    ...(task.delivery ? { result: clip(task.delivery.summary, SUMMARY_CHARS) } : {}),
    ...(task.approvals.some((approval) => !approval.decision)
      ? { awaiting_user_approval: true }
      : {}),
  };
}

const ACTIVE: readonly BotTaskStatus[] = [
  'queued',
  'running',
  'awaiting_approval',
  'paused',
  'retrying',
];

export function createAgentTaskPort(deps: {
  ledger: AgentTaskLedgerReader;
  runner: AgentTaskRunner;
  proposals: AgentTaskProposalStore;
}): AgentTaskPort {
  const { ledger, runner, proposals } = deps;
  const failure = (error: string) => ({ ok: false, error });
  const awaiting = (proposal: AgentTaskProposal, duplicate: boolean, what: string) => ({
    ok: true,
    requires_confirmation: true,
    proposal_id: proposal.id,
    ...(duplicate ? { duplicate: true } : {}),
    message:
      `${what} It has NOT happened yet: the Oria desktop is asking the user to confirm. ` +
      'Tell the user to confirm it in the Bot panel (an open request expires after 30 minutes), ' +
      'and do not repeat the call. Use oria_task_list later to see whether it started.',
  });

  return {
    async list(args) {
      let statuses: readonly BotTaskStatus[] | undefined;
      if (args.status && args.status !== 'all') {
        if (args.status === 'active') statuses = ACTIVE;
        else if ((BOT_TASK_STATUSES as readonly string[]).includes(args.status))
          statuses = [args.status as BotTaskStatus];
        else return failure('Unknown status. Use all, active, or a task status.');
      }
      const all = await ledger.listTasks(statuses ? { status: statuses } : undefined);
      const selected = (
        args.bot?.trim() ? all.filter((task) => matchesBot(task, args.bot!)) : all
      ).sort((a, b) => b.updatedAt - a.updatedAt);
      return {
        ok: true,
        count: selected.length,
        truncated: selected.length > MAX_LIST_ROWS,
        tasks: selected.slice(0, MAX_LIST_ROWS).map(row),
      };
    },

    async start(args) {
      const bot = clip(args.bot, 128);
      const prompt = args.prompt?.trim();
      if (!bot) return failure('bot is required (a profile name, or "default" for Chief Oria).');
      if (!prompt) return failure('prompt is required.');
      if (prompt.length > AGENT_TASK_PROMPT_MAX)
        return failure(`prompt is too long (max ${AGENT_TASK_PROMPT_MAX} characters).`);
      if (args.mode !== 'custody' && args.mode !== 'overnight')
        return failure('mode must be "custody" or "overnight".');
      const result = proposals.create({
        kind: 'start',
        bot,
        prompt,
        mode: args.mode,
        ...(clip(args.title, 120) ? { title: clip(args.title, 120) } : {}),
        ...(clip(args.acceptance_criteria, 500)
          ? { acceptanceCriteria: clip(args.acceptance_criteria, 500) }
          : {}),
      });
      if ('error' in result) return failure(result.error);
      return awaiting(
        result.proposal,
        result.duplicate,
        `Starting a ${args.mode} task for "${bot}" was proposed.`
      );
    },

    async steer(args) {
      const note = args.note?.trim();
      if (!args.task_id?.trim()) return failure('task_id is required.');
      if (!note) return failure('note is required.');
      if (note.length > AGENT_TASK_NOTE_MAX)
        return failure(`note is too long (max ${AGENT_TASK_NOTE_MAX} characters).`);
      const task = await ledger.getTask(args.task_id.trim()).catch(() => undefined);
      if (!task) return failure('No task with that id. Call oria_task_list first.');
      if (isTerminalBotTaskStatus(task.status))
        return failure(`That task is already ${task.status}; it cannot be steered.`);
      const result = await runner.steerTask(task.id, note).catch(() => undefined);
      if (!result) return failure('The note could not be recorded. Try again once.');
      return {
        ok: true,
        task_id: task.id,
        status: result.task.status,
        delivered_live: result.deliveredLive,
        message: result.deliveredLive
          ? 'The note was injected into the running task.'
          : "The note was recorded and applies at the task's next checkpoint or resume.",
      };
    },

    async cancel(args) {
      if (!args.task_id?.trim()) return failure('task_id is required.');
      const task = await ledger.getTask(args.task_id.trim()).catch(() => undefined);
      if (!task) return failure('No task with that id. Call oria_task_list first.');
      if (isTerminalBotTaskStatus(task.status))
        return { ok: true, already_finished: true, status: task.status };
      const result = proposals.create({
        kind: 'cancel',
        taskId: task.id,
        taskTitle: clip(task.title, 120) ?? task.id,
      });
      if ('error' in result) return failure(result.error);
      return awaiting(
        result.proposal,
        result.duplicate,
        `Cancelling task "${task.title}" was proposed.`
      );
    },

    async resolve(id, decision) {
      const entry = proposals.get(id);
      if (!entry) return { ok: false, status: 'unknown' };
      if (entry.status === 'expired') return { ok: false, status: 'expired' };
      if (entry.status !== 'pending')
        return { ok: entry.status === decision, status: entry.status };
      if (decision === 'confirmed' && entry.proposal.kind === 'cancel' && entry.proposal.taskId) {
        // The user confirmed in the desktop UI: stop the task through the normal runner path.
        await runner.cancelTask(entry.proposal.taskId, 'agent_requested_user_confirmed');
      }
      proposals.settle(id, decision);
      return { ok: true, status: decision };
    },
  };
}

let activePort: AgentTaskPort | undefined;

/** The ledger is composed after the settings bridge starts, so the bridge looks the port up per call. */
export function setAgentTaskPort(port: AgentTaskPort | undefined): void {
  activePort = port;
}

export function getAgentTaskPort(): AgentTaskPort | undefined {
  return activePort;
}
