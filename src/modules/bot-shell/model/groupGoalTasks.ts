import type {
  BotTaskApproval,
  BotTaskRecord,
  CreateBotTaskInput,
} from '../../../../electron/modules/bot-task-ledger/types';
import { readBotBackendConfig } from './botBackendConfig';
import { botProfileKey } from './botProjection';
import { getBotPermissionPolicy } from './botPermissionPolicy';
import { setGroupGoalStageStatus, type GroupGoalRecord } from './groupGoalState';
import type { BotGroupMember } from './groupTypes';
import type { BotLanguage } from './types';

function stageIndex(goal: GroupGoalRecord, stageId: string): number {
  const index = goal.stages.findIndex((stage) => stage.id === stageId);
  if (index < 0) throw new Error('This stage no longer belongs to the group goal.');
  if (goal.stages.slice(0, index).some((stage) => stage.status !== 'done'))
    throw new Error('Accept the preceding stages before continuing.');
  return index;
}

const identity = (value: string | null | undefined) => value?.trim().replace(/^@/, '') ?? '';
const receipt = (task: BotTaskRecord) => `[task:${task.id}]`;

/** Build the same durable task input used by the actual group board. */
export function buildGroupGoalStageTaskInput(
  goal: GroupGoalRecord,
  stageId: string,
  members: readonly BotGroupMember[],
  language: BotLanguage = 'zh'
): CreateBotTaskInput {
  const index = stageIndex(goal, stageId);
  const stage = goal.stages[index];
  if (stage.status === 'done' || stage.status === 'in_progress')
    throw new Error('This stage is already deployed or accepted.');
  const owner = identity(stage.ownerBot);
  const matches = owner
    ? members.filter((member) =>
        [member.member_id, member.profile, member.handle, member.display_name].some(
          (value) => identity(value) === owner
        )
      )
    : [];
  if (matches.length !== 1 || !identity(matches[0].member_id))
    throw new Error('Assign this stage to one current group member.');
  const member = matches[0];
  const rawProfile = member.profile?.trim();
  const profile = !rawProfile || rawProfile.toLowerCase() === 'default' ? null : rawProfile;
  const backend = readBotBackendConfig(profile);
  const ownerName = member.display_name || member.handle || profile || stage.ownerBot;
  const zh = language === 'zh';
  const previous = goal.stages
    .slice(0, index)
    .map((item) => `${item.ownerBot ?? ''} · ${item.title}\n${item.note ?? ''}`);
  const prompt = [
    `${zh ? '群目标' : 'Group goal'}: ${goal.title}`,
    `${zh ? '成功标准' : 'Success criteria'}:\n${goal.criteria.map((item) => `- ${item}`).join('\n')}`,
    `${zh ? '当前阶段' : 'Assigned stage'}: ${stage.title}`,
    `${zh ? '负责人' : 'Owner'}: ${ownerName}`,
    ...(previous.length
      ? [`${zh ? '已验收阶段及产物' : 'Accepted preceding results'}:\n${previous.join('\n\n')}`]
      : []),
    zh
      ? '完成当前阶段，验证成功标准，并返回摘要与实际产物路径。等待用户验收后再推进后续阶段。'
      : 'Complete this stage, verify the success criteria, and return a summary and actual artifact paths. Await user acceptance before advancing later stages.',
  ].join('\n\n');
  return {
    botId: profile ?? 'default',
    backend: backend.engine,
    ...(backend.cwd ? { cwd: backend.cwd } : {}),
    groupId: goal.roomId,
    title: stage.title,
    prompt,
    tier: 'long-running',
    metadata: {
      goalId: goal.goalId,
      stageId,
      stageOwner: stage.ownerBot,
      stageOwnerName: ownerName,
      memberId: member.member_id,
      profileId: profile,
      ...(backend.permissionMode ? { permissionMode: backend.permissionMode } : {}),
      botPermissionPosture: getBotPermissionPolicy(botProfileKey(profile)).posture,
    },
  };
}

function ownedStageIndex(goal: GroupGoalRecord, task: BotTaskRecord): number {
  if (task.groupId !== goal.roomId || task.metadata?.goalId !== goal.goalId)
    throw new Error('This delivery belongs to another group goal.');
  const index = stageIndex(goal, String(task.metadata?.stageId ?? ''));
  const stage = goal.stages[index];
  if (!stage.ownerBot?.trim() || task.metadata?.stageOwner !== stage.ownerBot)
    throw new Error('The stage owner changed after this task was deployed.');
  return index;
}

function deliveryStage(goal: GroupGoalRecord, task: BotTaskRecord): number {
  const index = ownedStageIndex(goal, task);
  if (
    task.status !== 'completed' ||
    !task.delivery?.summary.trim() ||
    !Array.isArray(task.delivery.artifacts) ||
    task.delivery.artifacts.some((path) => typeof path !== 'string' || !path.trim()) ||
    task.approvals.some((approval) => !approval.decision) ||
    task.delivery.pendingApprovals.some((approval) => !approval.decision)
  )
    throw new Error('A completed delivery with resolved approvals is required.');
  return index;
}

/** Executor completion supplies evidence; this explicit action accepts it. */
export function acceptGroupGoalTaskDelivery(
  goal: GroupGoalRecord,
  task: BotTaskRecord,
  now = Date.now()
): GroupGoalRecord {
  const index = deliveryStage(goal, task);
  const stage = goal.stages[index];
  if (stage.status === 'done') {
    if (stage.note?.startsWith(`${receipt(task)}\n`)) return goal;
    throw new Error('This stage already accepted a different delivery.');
  }
  const note = [receipt(task), task.delivery!.summary.trim(), ...task.delivery!.artifacts].join(
    '\n'
  );
  return setGroupGoalStageStatus(goal, stage.id, 'done', note, now);
}

/** Resolve replays before inspecting status. A late paused snapshot must
 * never resurrect a task that has resumed, finished or been cancelled. */
export function groupGoalStageSnapshots(
  goal: GroupGoalRecord,
  stageId: string,
  tasks: readonly BotTaskRecord[]
): BotTaskRecord[] {
  const stage = goal.stages.find((item) => item.id === stageId);
  if (!stage) return [];
  const latest = new Map<string, BotTaskRecord>();
  for (const task of tasks) {
    if (
      task.groupId !== goal.roomId ||
      task.metadata?.goalId !== goal.goalId ||
      task.metadata.stageId !== stageId ||
      task.metadata.stageOwner !== stage.ownerBot
    )
      continue;
    const previous = latest.get(task.id);
    if (
      !previous ||
      task.eventSeq > previous.eventSeq ||
      (task.eventSeq === previous.eventSeq && task.updatedAt > previous.updatedAt)
    )
      latest.set(task.id, task);
  }
  return [...latest.values()].sort((a, b) => b.createdAt - a.createdAt || b.eventSeq - a.eventSeq);
}

/** A newer attempt supersedes previous attempts for this exact stage. */
export function groupGoalStageLiveTask(
  goal: GroupGoalRecord,
  stageId: string,
  tasks: readonly BotTaskRecord[]
): BotTaskRecord | undefined {
  const latest = groupGoalStageSnapshots(goal, stageId, tasks)[0];
  return latest && !['failed', 'cancelled'].includes(latest.status) ? latest : undefined;
}

/** Restart recovery: the live task for the exact group/goal/stage that waits here. */
export interface GroupGoalPausedStage {
  goal: GroupGoalRecord;
  stageId: string;
  task: BotTaskRecord;
}

/** Only the active goal's own paused tasks; other rooms, goals or stages never match. */
export function groupGoalPausedStages(
  goal: GroupGoalRecord | undefined,
  tasks: readonly BotTaskRecord[]
): GroupGoalPausedStage[] {
  if (!goal || goal.status === 'completed') return [];
  const firstOpen = goal.stages.findIndex((stage) => stage.status !== 'done');
  if (firstOpen < 0) return [];
  const open = goal.stages[firstOpen];
  if (open.status !== 'in_progress' && open.status !== 'blocked') return [];
  const task = groupGoalStageLiveTask(goal, open.id, tasks);
  return task?.status === 'paused' ? [{ goal, stageId: open.id, task }] : [];
}

export function groupGoalPausedStageTask(
  goal: GroupGoalRecord,
  stageId: string,
  tasks: readonly BotTaskRecord[]
): BotTaskRecord | undefined {
  const paused = groupGoalPausedStages(goal, tasks);
  return paused.find((item) => item.stageId === stageId)?.task;
}

/** Restoring a paused stage task resumes it in place; it never creates a new task. */
export function resumeGroupGoalStageTask(goal: GroupGoalRecord, task: BotTaskRecord): string {
  const index = ownedStageIndex(goal, task);
  if (
    goal.status === 'completed' ||
    !['in_progress', 'blocked'].includes(goal.stages[index].status)
  )
    throw new Error('This stage is no longer waiting for a task.');
  if (task.status !== 'paused') throw new Error('Only a paused stage task can be resumed.');
  if (task.approvals.some((approval: BotTaskApproval) => !approval.decision))
    throw new Error('Resolve the pending approvals before resuming this stage.');
  return task.id;
}

/** Collect only the exact evidence accepted for every stage of this goal. */
export function collectGroupGoalDelivery(
  goal: GroupGoalRecord,
  tasks: readonly BotTaskRecord[]
): { summary: string; artifacts: string[]; taskIds: string[] } {
  if (
    goal.status !== 'completed' ||
    !goal.stages.length ||
    goal.stages.some((stage) => stage.status !== 'done')
  )
    throw new Error('Accept every stage before collecting the team delivery.');
  const accepted = goal.stages.map((stage) => {
    const task = tasks.find((candidate) => {
      if (!stage.note?.startsWith(`${receipt(candidate)}\n`)) return false;
      try {
        return deliveryStage(goal, candidate) === goal.stages.indexOf(stage);
      } catch {
        return false;
      }
    });
    if (!task) throw new Error(`Accepted delivery evidence is missing for ${stage.title}.`);
    return task;
  });
  return {
    summary: [
      goal.title,
      ...goal.criteria.map((criterion) => `- ${criterion}`),
      ...accepted.map((task, index) => {
        const owner =
          typeof task.metadata?.stageOwnerName === 'string'
            ? task.metadata.stageOwnerName
            : goal.stages[index].ownerBot;
        return `${owner} · ${goal.stages[index].title}\n${task.delivery!.summary.trim()}`;
      }),
    ].join('\n\n'),
    artifacts: [...new Set(accepted.flatMap((task) => task.delivery!.artifacts))],
    taskIds: accepted.map((task) => task.id),
  };
}
