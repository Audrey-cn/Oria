import { cronRunFacts, cronRunView } from '../../../shared/lib/cronRunStatus';
import { botTaskExecutionLabel, botTaskVerification } from './botTaskOutcome';
import type {
  BotTaskRecord,
  BotTaskStatus,
} from '../../../../electron/modules/bot-task-ledger/types';
import type { BotShellController } from '../hooks/useBotShell';
import { hasPendingApproval, isInboxTask } from '../hooks/useBotTasks';
import type { BotCardView, BotLanguage, BotRoutineSummary } from './types';

type ActivityStatus =
  | BotTaskStatus
  | 'delivered'
  | 'acknowledged'
  | 'monitoring'
  | 'generated'
  | 'delivery_failed'
  | 'unknown';
type ActivitySource = 'task' | 'routine' | 'delegation';
export type ActivityFilter = 'all' | 'running' | 'error';

export interface BotActivityItem {
  id: string;
  source: ActivitySource;
  status: ActivityStatus;
  title: string;
  detail?: string;
  timestamp: number | null;
  task?: BotTaskRecord;
  routine?: BotRoutineSummary;
}

const statuses: Record<ActivityStatus, Record<BotLanguage, string>> = {
  monitoring: { en: 'Waiting to run', zh: '等待运行' },
  generated: { en: 'Generated this run', zh: '本次已生成' },
  delivery_failed: { en: 'Delivery failed', zh: '投递失败' },
  unknown: { en: 'Status unknown', zh: '状态不明' },
  queued: { en: 'Queued', zh: '排队中' },
  running: { en: 'Running', zh: '运行中' },
  awaiting_approval: { en: 'Awaiting approval', zh: '待审批' },
  paused: { en: 'Paused', zh: '已暂停' },
  retrying: { en: 'Retrying', zh: '重试中' },
  completed: { en: 'Completed', zh: '已完成' },
  failed: { en: 'Failed', zh: '失败' },
  cancelled: { en: 'Cancelled', zh: '已取消' },
  delivered: { en: 'Awaiting receipt', zh: '待签收' },
  acknowledged: { en: 'Acknowledged', zh: '已签收' },
};

const sources: Record<ActivitySource, Record<BotLanguage, string>> = {
  task: { en: 'Task', zh: '任务' },
  delegation: { en: 'Delegation', zh: '委派' },
  routine: { en: 'Routine', zh: '例行任务' },
};

export function botActivityCaption(item: BotActivityItem, language: BotLanguage) {
  const labels = [sources[item.source][language]];
  const routine = item.routine;
  if (routine) {
    const run = cronRunView(routineRunInput(routine), language);
    labels.push(run.runLabel);
    if (run.deliveryLabel) labels.push(run.deliveryLabel);
    if (run.nextLabel) labels.push(run.nextLabel);
    return labels.join(' · ');
  }
  const task = item.task;
  if (task && (task.delivery || task.status === 'completed')) {
    labels.push(botTaskExecutionLabel(task, language));
    const verification = botTaskVerification(task, language);
    if (verification) labels.push(verification.label);
    if (item.status !== task.status) labels.push(statuses[item.status][language]);
  } else {
    labels.push(statuses[item.status][language]);
  }
  return labels.join(' · ');
}

function routineRunInput(routine: BotRoutineSummary) {
  return {
    enabled: routine.enabled,
    state: routine.state,
    // The bot summary only carries the last completed run time.
    lastRunAt: routine.updatedAt,
    lastStatus: routine.lastStatus,
    lastError: routine.lastError,
    lastDeliveryError: routine.lastDeliveryError,
    nextRunAt: routine.nextRunAt,
    deliver: routine.deliver,
  };
}

function isLiveActivityStatus(status: ActivityStatus) {
  return status === 'running' || status === 'retrying' || status === 'queued';
}

export function matchesBotActivity(
  item: BotActivityItem,
  filter: ActivityFilter,
  query: string,
  language: BotLanguage
) {
  if (filter === 'running' && !isLiveActivityStatus(item.status)) return false;
  if (filter === 'error' && item.status !== 'failed' && item.status !== 'delivery_failed')
    return false;
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return [
    item.title,
    item.detail,
    botActivityCaption(item, language),
    ...(item.task?.approvals ?? []).filter((a) => !a.decision).map((a) => a.summary),
  ].some((value) => value?.toLocaleLowerCase().includes(needle));
}

function readTime(value: string | number | undefined | null) {
  if (value == null) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Room jobs route to their room. A direct job's backend session may be bound after dispatch. */
export function selectBotActivityTasks(
  tasks: readonly BotTaskRecord[],
  bot: BotCardView,
  cards: readonly BotCardView[] = []
) {
  const groupSessions = new Set(
    cards.flatMap((card) => (card.kind === 'group' && card.sessionId ? [card.sessionId] : []))
  );
  return tasks.filter((task) => {
    if (bot.sessionId) {
      if (task.groupId) return task.groupId === bot.sessionId;
      return (
        task.botId === bot.id || (task.botId === bot.profile && task.sessionId === bot.sessionId)
      );
    }
    const belongsToRoom = task.groupId || (task.sessionId && groupSessions.has(task.sessionId));
    return !belongsToRoom && (task.botId === bot.id || task.botId === bot.profile);
  });
}

function projectTask(task: BotTaskRecord): BotActivityItem {
  let status: ActivityStatus = task.status;
  if (hasPendingApproval(task)) status = 'awaiting_approval';
  else if (task.delivery && task.status === 'completed')
    status = isInboxTask(task) ? 'delivered' : 'acknowledged';

  let detail = task.delivery?.summary || task.checkpoint?.summary;
  if (task.status === 'failed') detail = task.lastError?.message || detail;
  if (task.status === 'paused') detail = task.resumeHint || detail;
  return {
    id: 'task:' + task.id,
    source: 'task',
    status,
    title: task.title.trim() || task.prompt,
    detail,
    timestamp: readTime(task.updatedAt),
    task,
  };
}

type ActivityController = Pick<BotShellController, 'selectedBot' | 'info'> &
  Partial<
    Pick<BotShellController, 'allCards' | 'selectedProfile' | 'activeSessionId' | 'taskRecoveries'>
  >;

export function projectBotActivityFeed(
  {
    selectedBot,
    selectedProfile,
    allCards,
    info,
    activeSessionId,
    taskRecoveries,
  }: ActivityController,
  tasks: readonly BotTaskRecord[]
): BotActivityItem[] {
  const scopedTasks = selectedBot ? selectBotActivityTasks(tasks, selectedBot, allCards) : [];
  const profile = selectedBot ? selectedBot.profile : selectedProfile;
  const rows = new Map<string, BotActivityItem>();
  const taskRecords = new Map<string, BotTaskRecord>();
  for (const task of scopedTasks) {
    const old = taskRecords.get(task.id);
    if (
      !old ||
      task.eventSeq > old.eventSeq ||
      (task.eventSeq === old.eventSeq && task.updatedAt >= old.updatedAt)
    ) {
      taskRecords.set(task.id, task);
    }
  }
  for (const task of taskRecords.values()) {
    const item = projectTask(task);
    rows.set(item.id, item);
  }

  const delegationStatus = {
    dispatched: 'queued',
    running: 'running',
    recovered: 'completed',
    failed: 'failed',
  } as const;
  for (const task of taskRecoveries ?? []) {
    if (task.sessionId !== activeSessionId) continue;
    const title = task.summary.trim() || task.target;
    if (!title) continue;
    const id = 'delegation:' + task.id;
    rows.set(id, {
      id,
      source: 'delegation',
      status: delegationStatus[task.status],
      title,
      detail: task.result,
      timestamp: null,
    });
  }

  for (const routine of info.routines ?? []) {
    if (selectedBot?.sessionId || routine.profile !== profile) continue;
    const timestamp = readTime(routine.updatedAt);
    // Projection is locale-free: only the language-independent facts are used
    // here; botActivityCaption re-derives the localized labels per row.
    const run = cronRunFacts(routineRunInput(routine));
    const id = 'routine:' + routine.id;
    rows.set(id, {
      id,
      source: 'routine',
      status: run.activityStatus,
      title: routine.name,
      detail: run.errorText || routine.detail,
      timestamp,
      routine,
    });
  }

  return [...rows.values()].sort(
    (a, b) =>
      Number(b.status === 'awaiting_approval') - Number(a.status === 'awaiting_approval') ||
      (b.timestamp ?? -Infinity) - (a.timestamp ?? -Infinity) ||
      Number(b.timestamp !== null) - Number(a.timestamp !== null)
  );
}
