import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { BotGroupState } from './groupTypes';
import type { BotThread } from './types';
import type { BotTaskRecovery } from './botInteractiveCards';

export const botMotionStates = [
  'idle',
  'thinking',
  'executing',
  'awaiting-approval',
  'collaborating',
  'overnight',
  'delivered',
  'error',
] as const;

export type BotMotionState = (typeof botMotionStates)[number];

/** Stream-only detail; legacy orb owners retain their exhaustive eight-state API. */
export const botStreamMotionStates = [
  ...botMotionStates,
  'listening',
  'previewing',
  'inspecting',
  'searching',
  'handoff',
] as const;
export type BotStreamMotionState = (typeof botStreamMotionStates)[number];

/** Refine live activity without allowing stale tool names to revive a finished turn. */
export function botStreamMotionState(
  base: BotMotionState,
  activeToolName?: string | null,
  handoffTarget?: string | null,
  listening?: boolean
): BotStreamMotionState {
  if (listening && base === 'idle') return 'listening';
  if (!['thinking', 'executing', 'collaborating'].includes(base)) return base;
  const name =
    activeToolName
      ?.trim()
      .toLowerCase()
      .replace(/[.\s/-]+/g, '_') ?? '';
  if (
    handoffTarget?.trim() ||
    /(?:^|_)(?:delegate_task|delegate|message_agent|send_message|ask_agent|dm_agent|group_send|spawn_agent|handoff|task_start)(?:_|$)/.test(
      name
    )
  )
    return 'handoff';
  if (/(?:^|_)(?:preview|screenshot|browser_navigate|browser_open|web_view)(?:_|$)/.test(name))
    return 'previewing';
  if (
    /(?:^|_)(?:search|web_search|search_web|find|grep|glob|fetch|query|list_files)(?:_|$)/.test(
      name
    )
  )
    return 'searching';
  if (/(?:^|_)(?:read|inspect|view|snapshot|open_file|diff|git_diff|git_status)(?:_|$)/.test(name))
    return 'inspecting';
  // Host families come last: a broad `browser` token must not shadow the rules above.
  if (/(?:^|_)(?:browser|playwright|cua)(?:_|$)/.test(name)) return 'previewing';
  return name ? 'executing' : base;
}

/** Current group tool only; queued/completed entries can retain a previous tool. */
export function botGroupActiveTool(state: BotGroupState | null | undefined) {
  return state?.driver_status?.member_activity?.find(
    (activity) => ['running', 'stopping'].includes(activity.status) && activity.tool?.trim()
  );
}

export function botGroupActiveToolName(state: BotGroupState | null | undefined): string | null {
  return botGroupActiveTool(state)?.tool?.trim() || null;
}

/** Recovery receipts are durable; only live delegated work supplies a handoff target. */
export function botActiveHandoffTarget(
  tasks: readonly BotTaskRecovery[] | undefined
): string | null {
  for (const task of tasks ?? []) {
    if (!['dispatched', 'running'].includes(task.status)) continue;
    const item = task.items?.find(
      (entry) => ['dispatched', 'running'].includes(entry.status) && entry.target?.trim()
    );
    const target = item?.target?.trim() || task.target?.trim();
    if (target) return target;
  }
  return null;
}

/** Signals folded into one optical state; the first matching entry wins. */
export interface BotMotionSignals {
  awaitingApproval?: boolean;
  executing?: boolean;
  collaborating?: boolean;
  running?: boolean;
  overnight?: boolean;
  delivered?: boolean;
  error?: unknown;
}

/** error > awaiting-approval > overnight > executing > collaborating > thinking > delivered > idle */
export function resolveBotMotionState({
  awaitingApproval = false,
  executing = false,
  collaborating = false,
  running = false,
  overnight = false,
  delivered = false,
  error = false,
}: BotMotionSignals): BotMotionState {
  if (error) return 'error';
  if (awaitingApproval) return 'awaiting-approval';
  if (overnight) return 'overnight';
  if (executing) return 'executing';
  if (collaborating) return 'collaborating';
  if (running) return 'thinking';
  return delivered ? 'delivered' : 'idle';
}

const LIVE_TASK_STATUSES: readonly BotTaskRecord['status'][] = ['queued', 'running', 'retrying'];

/**
 * Derives the ledger-owned part of a Bot's optical state. `botIds` lists every
 * identifier the Bot may be recorded under (profile name and card id).
 */
export function botTaskMotionSignals(
  tasks: readonly BotTaskRecord[] | undefined,
  botIds: ReadonlyArray<string | null | undefined>
): Pick<BotMotionSignals, 'awaitingApproval' | 'overnight' | 'executing' | 'delivered'> {
  const ids = new Set(botIds.filter((id): id is string => !!id));
  const own = (tasks ?? []).filter((task) => ids.has(task.botId));
  const live = own.filter((task) => LIVE_TASK_STATUSES.includes(task.status));
  return {
    awaitingApproval: own.some(
      (task) =>
        task.status === 'awaiting_approval' ||
        (task.status !== 'cancelled' && task.approvals.some((approval) => !approval.decision))
    ),
    overnight: live.some(
      (task) => task.tier === 'overnight' || task.metadata?.custodyMode === true
    ),
    executing: live.some(
      (task) =>
        task.tier !== 'overnight' && task.metadata?.custodyMode !== true && task.status !== 'queued'
    ),
    delivered: own.some((task) => !!task.delivery && !task.delivery.acknowledgedAt),
  };
}

/** Folds the Bot's own conversation state with its ledger tasks into one state. */
export function botCombinedMotionState(
  conversation: BotMotionState,
  tasks: readonly BotTaskRecord[] | undefined,
  botIds: ReadonlyArray<string | null | undefined>
): BotMotionState {
  const signals = botTaskMotionSignals(tasks, botIds);
  return resolveBotMotionState({
    error: conversation === 'error',
    awaitingApproval: conversation === 'awaiting-approval' || signals.awaitingApproval,
    overnight: conversation === 'overnight' || signals.overnight,
    executing: conversation === 'executing' || signals.executing,
    collaborating: conversation === 'collaborating',
    running: conversation === 'thinking',
    delivered: conversation === 'delivered' || signals.delivered,
  });
}

/** Only current live tool IDs are tracked; durable tool history is never activity. */
export function reduceBotActiveTools(
  active: readonly string[] = [],
  type: string,
  payload: Record<string, unknown>
): readonly string[] {
  if (type === 'message.start' || type === 'message.complete' || type === 'host.runtime-exit')
    return [];
  const id = typeof payload.tool_id === 'string' ? payload.tool_id.trim() : '';
  if (!id) return active;
  // Progress can arrive after completion; only a start opens a live tool.
  if (type === 'tool.start') return active.includes(id) ? active : [...active, id];
  return type === 'tool.complete' ? active.filter((tool) => tool !== id) : active;
}

export function botThreadMotionState(
  thread: BotThread | undefined,
  awaitingApproval = false,
  running = thread?.running ?? false,
  collaborating = false,
  error = thread?.error
): BotMotionState {
  return resolveBotMotionState({
    awaitingApproval,
    executing: !!thread?.activeToolIds?.length && running,
    running,
    collaborating: collaborating && running,
    error,
  });
}

export function botGroupMotionState(
  state: BotGroupState | null | undefined,
  error?: string | null,
  sending = false
): BotMotionState {
  const driver = state?.driver_status;
  const activities = (driver?.member_activity ?? []).filter((activity) =>
    ['queued', 'running', 'stopping'].includes(activity.status)
  );
  return resolveBotMotionState({
    awaitingApproval: !!driver?.pending_actions.some((action) => action.kind === 'approval'),
    executing: activities.some((activity) => activity.status !== 'queued' && !!activity.tool),
    collaborating: !!driver?.working || activities.length > 0,
    running: sending,
    error: error || driver?.last_error,
  });
}
