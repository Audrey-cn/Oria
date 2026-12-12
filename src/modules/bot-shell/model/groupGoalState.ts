import { groupStagnationText } from './groupStrings';
import type {
  BotGoalsApi,
  GroupGoalLogProgress,
  GroupGoalRecord,
  GroupGoalStage,
  GroupGoalStageStatus,
  GroupGoalStatus,
  GroupStagnationReason,
} from '../../../../electron/shared/bot-goals';

export type {
  BotGoalSaveResult,
  BotGoalsApi,
  GroupGoalLogProgress,
  GroupGoalRecord,
  GroupGoalStage,
  GroupGoalStageStatus,
  GroupGoalStatus,
  GroupStagnationReason,
} from '../../../../electron/shared/bot-goals';

export interface GroupGoalActions {
  goal: GroupGoalRecord | null;
  conflict?: boolean;
  createGoal: (input: {
    title: string;
    criteria?: string[];
    stages?: Array<{ title: string; ownerBot?: string | null }>;
  }) => GroupGoalRecord;
  addStage: (title: string, ownerBot?: string | null) => void;
  setCriteria: (criteria: string[]) => void;
  cycleStageStatus: (stageId: string) => void;
  setStageStatus: (stageId: string, status: GroupGoalStageStatus, note?: string) => void;
  removeStage: (stageId: string) => void;
  clearGoal: () => void;
  buildGoalGrillPrompt: (language: 'zh' | 'en') => string;
  buildStrategyPivotPrompt: (language: 'zh' | 'en') => string;
  dismissStagnation: () => void;
}

export const GROUP_GOAL_STORAGE_KEY = 'new-cc-bot-group-goals:v1';
export const GROUP_GOAL_CHANGE_EVENT = 'new-cc-bot-group-goals-changed';
const STORAGE_KEY = GROUP_GOAL_STORAGE_KEY;
const stageStatuses: GroupGoalStageStatus[] = ['pending', 'in_progress', 'done', 'blocked'];
const goalStatuses: GroupGoalStatus[] = ['aligning', 'active', 'stagnated', 'completed'];
type GoalRecords = Record<string, GroupGoalRecord>;
// Failed writes remain usable for this renderer, but only while durable storage
// still has the same snapshot. A later external write takes precedence.
let fallback: { records: GoalRecords; baseline: string | null | undefined } | null = null;
let sequence = 0;
let resetEpoch = 0;
const rendererRevisions = new Map<string, number>();
interface HostMutation {
  goal: GroupGoalRecord | null;
}
interface HostState {
  api: BotGoalsApi;
  // Host versions are independent of the synchronous localStorage CAS versions.
  versions: Map<string, number>;
  generations: Map<string, number>;
  unsynced: Map<string, GroupGoalRecord | null>;
  pending: Map<string, HostMutation>;
  queues: Map<string, Promise<void>>;
  conflicts: Set<string>;
  loaded: boolean;
  hydration?: Promise<void>;
}
let hostState: HostState | undefined;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

const isSequence = (value: unknown): value is number =>
  isTimestamp(value) && Number.isSafeInteger(value);

function isReason(value: unknown): value is GroupStagnationReason {
  return (
    isObject(value) &&
    value.code === 'attempts_without_progress' &&
    isObject(value.params) &&
    isSequence(value.params.count) &&
    (value.params.latestResult === undefined || typeof value.params.latestResult === 'string')
  );
}

function isLogProgress(value: unknown): value is GroupGoalLogProgress {
  return (
    isObject(value) &&
    ['goalBoundarySeq', 'lastConsumedSeq', 'stageRevision', 'consumedStageRevision'].every((key) =>
      isSequence(value[key])
    ) &&
    (value.attemptStageRevisions === undefined ||
      (isObject(value.attemptStageRevisions) &&
        Object.values(value.attemptStageRevisions).every(isSequence))) &&
    (value.lastAttemptId === undefined || typeof value.lastAttemptId === 'string')
  );
}

function isStage(value: unknown): value is GroupGoalStage {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.title) &&
    stageStatuses.includes(value.status as GroupGoalStageStatus) &&
    isTimestamp(value.updatedAt) &&
    (value.ownerBot === undefined ||
      value.ownerBot === null ||
      typeof value.ownerBot === 'string') &&
    (value.note === undefined || typeof value.note === 'string')
  );
}

function isGoal(value: unknown, roomId: string): value is GroupGoalRecord {
  return (
    isObject(value) &&
    (value.version === undefined || isSequence(value.version)) &&
    isText(value.goalId) &&
    isText(value.roomId) &&
    value.roomId === roomId &&
    isText(value.title) &&
    Array.isArray(value.criteria) &&
    value.criteria.every((criterion) => typeof criterion === 'string') &&
    Array.isArray(value.stages) &&
    value.stages.every(isStage) &&
    new Set(value.stages.map((stage) => stage.id)).size === value.stages.length &&
    goalStatuses.includes(value.status as GroupGoalStatus) &&
    typeof value.stagnationCount === 'number' &&
    Number.isInteger(value.stagnationCount) &&
    value.stagnationCount >= 0 &&
    isTimestamp(value.lastProgressAt) &&
    isTimestamp(value.updatedAt) &&
    (value.stagnationReason === undefined || isReason(value.stagnationReason)) &&
    (value.logProgress === undefined || isLogProgress(value.logProgress))
  );
}

function cloneGoal(goal: GroupGoalRecord): GroupGoalRecord {
  return {
    ...goal,
    version: goal.version ?? 0,
    criteria: [...goal.criteria],
    stages: goal.stages.map((stage) => ({ ...stage })),
    ...(goal.logProgress
      ? {
          logProgress: {
            ...goal.logProgress,
            ...(goal.logProgress.attemptStageRevisions
              ? { attemptStageRevisions: { ...goal.logProgress.attemptStageRevisions } }
              : {}),
          },
        }
      : {}),
    ...(goal.stagnationReason
      ? {
          stagnationReason: {
            ...goal.stagnationReason,
            params: { ...goal.stagnationReason.params },
          },
        }
      : {}),
  };
}

function cloneRecords(records: GoalRecords): GoalRecords {
  return Object.fromEntries(Object.entries(records).map(([id, goal]) => [id, cloneGoal(goal)]));
}

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

function readRecords(): { records: GoalRecords; raw: string | null | undefined } {
  let raw: string | null | undefined;
  try {
    raw = getStorage()?.getItem(STORAGE_KEY);
  } catch {
    // Storage can exist but deny access in privacy-restricted contexts.
  }
  if (fallback && (raw === undefined || raw === fallback.baseline)) {
    return { records: cloneRecords(fallback.records), raw };
  }
  fallback = null;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const records = isObject(parsed)
      ? Object.fromEntries(Object.entries(parsed).filter(([id, goal]) => isGoal(goal, id)))
      : {};
    // Upgrade legacy free-text hints without carrying fixed-language copy forward.
    const normalized = Object.fromEntries(
      Object.entries(records as GoalRecords).map(([id, value]) => {
        const goal = cloneGoal(value);
        delete (goal as unknown as Record<string, unknown>).strategyPivotHint;
        if (goal.status === 'stagnated' && !goal.stagnationReason)
          goal.stagnationReason = {
            code: 'attempts_without_progress',
            params: { count: goal.stagnationCount },
          };
        return [id, goal];
      })
    );
    return { records: normalized, raw };
  } catch {
    return { records: {}, raw };
  }
}

function writeRecords(records: GoalRecords, baseline: string | null | undefined): boolean {
  try {
    const storage = getStorage();
    if (!storage) throw new Error('Storage unavailable');
    // Check the whole snapshot too: writes to another room must not be lost.
    if (storage.getItem(STORAGE_KEY) !== baseline) return false;
    const raw = JSON.stringify(records);
    storage.setItem(STORAGE_KEY, raw);
    fallback = null;
    return storage.getItem(STORAGE_KEY) === raw;
  } catch {
    fallback = { records: cloneRecords(records), baseline };
    return true;
  }
}

function getHostApi(): BotGoalsApi | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.electronAPI?.botGoals;
  } catch {
    return undefined;
  }
}

function getHostState(): HostState | undefined {
  const api = getHostApi();
  if (!api) return undefined;
  if (hostState?.api !== api)
    hostState = {
      api,
      versions: new Map(),
      generations: new Map(),
      unsynced: new Map(),
      pending: new Map(),
      queues: new Map(),
      conflicts: new Set(),
      loaded: false,
    };
  return hostState;
}

function hostIsCurrent(state: HostState): boolean {
  return hostState === state && getHostApi() === state.api;
}

function notifyGoalChange(roomId?: string, conflict = false): void {
  if (typeof window !== 'undefined')
    window.dispatchEvent(
      new CustomEvent(GROUP_GOAL_CHANGE_EVENT, {
        detail: roomId ? { roomId, conflict } : undefined,
      })
    );
}

function sameGoal(left: GroupGoalRecord | undefined, right: GroupGoalRecord | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function queueHostMutation(state: HostState, roomId: string, goal: GroupGoalRecord | null): void {
  const mutation = { goal: goal ? cloneGoal(goal) : null };
  state.unsynced.set(roomId, mutation.goal);
  state.pending.set(roomId, mutation);
  const hydration = state.hydration ?? (!state.loaded ? hydrateHost(state) : Promise.resolve());
  const previous = state.queues.get(roomId) ?? Promise.resolve();
  const task = previous
    .then(async () => {
      await hydration;
      if (!hostIsCurrent(state) || state.pending.get(roomId) !== mutation) return;
      if (mutation.goal) {
        // A queued stale edit must not turn a rejected CAS into an unconditional
        // overwrite. An explicit hydration can reload the host winner later.
        if (state.conflicts.has(roomId)) return;
        const result = await state.api.save(roomId, mutation.goal, state.versions.get(roomId) ?? 0);
        if (!hostIsCurrent(state)) return;
        if (!result.ok) {
          state.versions.set(roomId, result.current?.version ?? 0);
          state.conflicts.add(roomId);
          state.generations.set(roomId, (state.generations.get(roomId) ?? 0) + 1);
          notifyGoalChange(roomId, true);
          return;
        }
        state.versions.set(roomId, result.goal.version);
      } else {
        await state.api.remove(roomId);
        if (!hostIsCurrent(state)) return;
        state.versions.set(roomId, 0);
        const resolvedConflict = state.conflicts.delete(roomId);
        if (resolvedConflict) notifyGoalChange(roomId, false);
      }
      state.generations.set(roomId, (state.generations.get(roomId) ?? 0) + 1);
      if (state.pending.get(roomId) === mutation) state.unsynced.delete(roomId);
    })
    .catch(() => {
      // The renderer's synchronous edit remains usable while the host is offline.
    })
    .then(() => {
      if (state.pending.get(roomId) === mutation) state.pending.delete(roomId);
      if (state.queues.get(roomId) === task) state.queues.delete(roomId);
    });
  state.queues.set(roomId, task);
}

function syncLocalMutation(roomId: string, goal: GroupGoalRecord | null): void {
  rendererRevisions.set(roomId, (rendererRevisions.get(roomId) ?? 0) + 1);
  const state = getHostState();
  if (state) queueHostMutation(state, roomId, goal);
}

function hydrateHost(state: HostState): Promise<void> {
  if (state.hydration) return state.hydration;
  const before = readRecords().records;
  const revisions = new Map(rendererRevisions);
  const generations = new Map(state.generations);
  const conflictsBefore = new Set(state.conflicts);
  const epoch = resetEpoch;
  // Start in a microtask so even a synchronously throwing bridge clears the
  // in-flight marker after it has been assigned.
  const hydration = Promise.resolve()
    .then(async () => {
      const listed: unknown = await state.api.list();
      if (!hostIsCurrent(state) || epoch !== resetEpoch || !Array.isArray(listed)) return;
      const remote: GoalRecords = Object.fromEntries(
        listed
          .filter((value) => isObject(value) && isText(value.roomId) && isGoal(value, value.roomId))
          .map((value: GroupGoalRecord) => [value.roomId, cloneGoal(value)])
      );
      for (const roomId of new Set([...Object.keys(before), ...Object.keys(remote)])) {
        if (state.generations.get(roomId) !== generations.get(roomId)) continue;
        const observed = remote[roomId]?.version ?? 0;
        const known = state.versions.get(roomId);
        if (state.unsynced.has(roomId) && known !== undefined && known !== observed) {
          state.conflicts.add(roomId);
          notifyGoalChange(roomId, true);
        } else state.versions.set(roomId, observed);
      }
      state.loaded = true;
      const unchanged = (roomId: string, current: GoalRecords) =>
        !state.pending.has(roomId) &&
        (!state.unsynced.has(roomId) || conflictsBefore.has(roomId)) &&
        state.generations.get(roomId) === generations.get(roomId) &&
        rendererRevisions.get(roomId) === revisions.get(roomId) &&
        sameGoal(current[roomId], before[roomId]);

      // Preserve unrelated rooms and external storage writes, using the same
      // snapshot CAS as the synchronous API.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { records, raw } = readRecords();
        let changed = false;
        const resolved: Array<{ roomId: string; version: number }> = [];
        for (const roomId of new Set([...Object.keys(remote), ...state.conflicts])) {
          if (!unchanged(roomId, records)) continue;
          const local = records[roomId];
          const hosted = remote[roomId];
          if (
            hosted &&
            (!local || hosted.updatedAt >= local.updatedAt || state.conflicts.has(roomId))
          ) {
            if (!sameGoal(local, hosted)) {
              records[roomId] = cloneGoal(hosted);
              changed = true;
            }
            resolved.push({ roomId, version: hosted.version });
          } else if (!hosted && conflictsBefore.has(roomId)) {
            delete records[roomId];
            resolved.push({ roomId, version: 0 });
            changed = !!local || changed;
          }
        }
        if (!changed || writeRecords(records, raw)) {
          for (const { roomId, version } of resolved) {
            state.versions.set(roomId, version);
            const resolvedConflict = state.conflicts.delete(roomId);
            state.unsynced.delete(roomId);
            if (resolvedConflict) notifyGoalChange(roomId, false);
          }
          if (changed) notifyGoalChange();
          break;
        }
      }
      const current = readRecords().records;
      for (const [roomId, local] of Object.entries(current)) {
        const hosted = remote[roomId];
        if (unchanged(roomId, current) && (!hosted || local.updatedAt > hosted.updatedAt))
          queueHostMutation(state, roomId, local);
      }
      // Failed host operations keep their desired state (including deletions),
      // so a later startup/refresh can retry without resurrecting old records.
      for (const [roomId, goal] of state.unsynced)
        if (!state.pending.has(roomId) && !state.conflicts.has(roomId))
          queueHostMutation(state, roomId, goal);
    })
    .catch(() => {
      // Hydration is optional; storage and later retries remain available.
    })
    .then(() => {
      if (state.hydration === hydration) state.hydration = undefined;
    });
  state.hydration = hydration;
  return hydration;
}

/** Merge durable host goals without delaying synchronous renderer edits. */
export function hydrateGroupGoalsFromHost(): Promise<void> {
  const state = getHostState();
  return state ? hydrateHost(state) : Promise.resolve();
}

export function readGroupGoal(roomId: string): GroupGoalRecord | null {
  const goal = readRecords().records[roomId];
  return goal && isGoal(goal, roomId) ? cloneGoal(goal) : null;
}

export type GroupGoalWriteResult = { status: 'saved' | 'conflict'; goal: GroupGoalRecord | null };

function matchesExpected(
  current: GroupGoalRecord | undefined,
  expected: GroupGoalRecord | null
): boolean {
  return current
    ? !!expected &&
        current.goalId === expected.goalId &&
        current.version === (expected.version ?? 0)
    : !expected || (expected.version ?? 0) === 0;
}

export function saveGroupGoal(
  goal: GroupGoalRecord,
  expected: GroupGoalRecord | null = goal
): GroupGoalWriteResult {
  const roomId = goal.roomId;
  if (!isGoal(goal, roomId)) return { status: 'conflict', goal: readGroupGoal(roomId) };
  const { records, raw } = readRecords();
  if (!matchesExpected(records[goal.roomId], expected))
    return { status: 'conflict', goal: records[goal.roomId] ?? null };
  const next = cloneGoal({ ...goal, version: (records[goal.roomId]?.version ?? 0) + 1 });
  if (!writeRecords({ ...records, [goal.roomId]: next }, raw))
    return { status: 'conflict', goal: readGroupGoal(goal.roomId) };
  syncLocalMutation(roomId, next);
  return { status: 'saved', goal: next };
}

export function removeGroupGoal(
  roomId: string,
  expected?: GroupGoalRecord | null
): GroupGoalWriteResult {
  const { records, raw } = readRecords();
  if (expected !== undefined && !matchesExpected(records[roomId], expected))
    return { status: 'conflict', goal: records[roomId] ?? null };
  if (!Object.hasOwn(records, roomId)) {
    syncLocalMutation(roomId, null);
    return { status: 'saved', goal: null };
  }
  delete records[roomId];
  if (!writeRecords(records, raw)) return { status: 'conflict', goal: readGroupGoal(roomId) };
  syncLocalMutation(roomId, null);
  return { status: 'saved', goal: null };
}

export function resetGroupGoalStorage(): void {
  fallback = null;
  resetEpoch += 1;
  try {
    getStorage()?.removeItem(STORAGE_KEY);
  } catch {
    // Reset in-memory state even if durable storage is unavailable.
  }
}

function uniqueId(prefix: string): string {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${++sequence}`}`;
}

export function createGroupGoal(
  roomId: string,
  input: Parameters<GroupGoalActions['createGoal']>[0],
  now = Date.now()
): GroupGoalRecord {
  const stages = (input.stages ?? [])
    .filter((stage) => stage.title.trim())
    .map((stage): GroupGoalStage => ({
      id: uniqueId('stage'),
      title: stage.title.trim(),
      ownerBot: stage.ownerBot,
      status: 'pending',
      updatedAt: now,
    }));
  return {
    version: 0,
    goalId: uniqueId('goal'),
    roomId,
    title: input.title.trim(),
    criteria: (input.criteria ?? []).map((criterion) => criterion.trim()).filter(Boolean),
    stages,
    status: stages.length ? 'active' : 'aligning',
    stagnationCount: 0,
    lastProgressAt: now,
    updatedAt: now,
    logProgress: {
      goalBoundarySeq: 0,
      lastConsumedSeq: 0,
      stageRevision: 0,
      consumedStageRevision: 0,
    },
  };
}

function allStagesDone(goal: GroupGoalRecord): boolean {
  return goal.stages.length > 0 && goal.stages.every((stage) => stage.status === 'done');
}

export function setGroupGoalStageStatus(
  goal: GroupGoalRecord,
  stageId: string,
  status: GroupGoalStageStatus,
  note?: string,
  now = Date.now()
): GroupGoalRecord {
  const previous = goal.stages.find((stage) => stage.id === stageId);
  if (!previous || (previous.status === status && (note === undefined || note === previous.note)))
    return goal;
  const statusChanged = previous.status !== status;
  const progressed =
    statusChanged &&
    ((status === 'in_progress' && previous.status !== 'done') || status === 'done');
  const next: GroupGoalRecord = {
    ...goal,
    ...(goal.logProgress && statusChanged
      ? {
          logProgress: { ...goal.logProgress, stageRevision: goal.logProgress.stageRevision + 1 },
        }
      : {}),
    stages: goal.stages.map((stage) =>
      stage.id === stageId
        ? {
            ...stage,
            status,
            ...(note === undefined ? {} : { note }),
            // A note edit or reopening done work is not advancement evidence.
            updatedAt:
              statusChanged && !(previous.status === 'done' && status === 'in_progress')
                ? now
                : stage.updatedAt,
          }
        : stage
    ),
    updatedAt: now,
  };
  if (progressed) {
    next.stagnationCount = 0;
    next.lastProgressAt = now;
    next.stagnationReason = undefined;
    next.status = 'active';
  } else if (goal.status === 'completed') {
    next.status = 'active';
  }
  if (allStagesDone(next)) {
    next.status = 'completed';
    next.stagnationCount = 0;
    next.stagnationReason = undefined;
  }
  return next;
}

export function evaluateGroupStagnation(
  goal: GroupGoalRecord,
  signal: {
    runFailed?: boolean;
    noStageProgress?: boolean;
    hasNewAssistantContent?: boolean;
    summaryText?: string;
    now?: number;
  }
): GroupGoalRecord {
  const now = signal.now ?? Date.now();
  const advancedStages = goal.stages.filter(
    (stage) =>
      (stage.status === 'in_progress' || stage.status === 'done') &&
      stage.updatedAt > goal.lastProgressAt
  );
  if (allStagesDone(goal)) {
    if (
      goal.status === 'completed' &&
      goal.stagnationCount === 0 &&
      !goal.stagnationReason &&
      !advancedStages.length
    )
      return goal;
    return {
      ...goal,
      status: 'completed',
      stagnationCount: 0,
      stagnationReason: undefined,
      lastProgressAt:
        advancedStages.length || goal.status !== 'completed'
          ? Math.max(now, goal.lastProgressAt, ...advancedStages.map((stage) => stage.updatedAt))
          : goal.lastProgressAt,
      updatedAt: now,
    };
  }
  const progressed =
    signal.noStageProgress === false ||
    (signal.noStageProgress === undefined && advancedStages.length > 0);
  if (!signal.runFailed && (progressed || signal.hasNewAssistantContent)) {
    return {
      ...goal,
      status: 'active',
      stagnationCount: 0,
      stagnationReason: undefined,
      lastProgressAt: Math.max(now, ...advancedStages.map((stage) => stage.updatedAt)),
      updatedAt: now,
    };
  }
  if (!signal.runFailed && signal.noStageProgress !== true) return goal;
  const stagnationCount = goal.stagnationCount + 1;
  const stagnated = stagnationCount >= 2;
  return {
    ...goal,
    stagnationCount,
    status: stagnated ? 'stagnated' : goal.status,
    stagnationReason: stagnated
      ? {
          code: 'attempts_without_progress',
          params: {
            count: stagnationCount,
            latestResult: signal.summaryText?.trim() || goal.stagnationReason?.params.latestResult,
          },
        }
      : goal.stagnationReason,
    updatedAt: now,
  };
}

function describeGoal(goal: GroupGoalRecord | null, language: 'zh' | 'en'): string {
  const zh = language === 'zh';
  if (!goal) return zh ? '尚未建立共同目标。' : 'No shared goal has been established yet.';
  const statusLabels: Record<GroupGoalStageStatus, string> = zh
    ? { pending: '待开始', in_progress: '进行中', done: '已标记完成，需核对证据', blocked: '阻塞' }
    : {
        pending: 'pending',
        in_progress: 'in progress',
        done: 'marked done; verify evidence',
        blocked: 'blocked',
      };
  return [
    `${zh ? '当前目标' : 'Current goal'}: ${goal.title}`,
    `${zh ? '成功标准' : 'Success criteria'}:\n${goal.criteria.length ? goal.criteria.map((criterion) => `- ${criterion}`).join('\n') : zh ? '- 待澄清' : '- To be clarified'}`,
    `${zh ? '阶段与负责人' : 'Stages and owners'}:\n${goal.stages.length ? goal.stages.map((stage) => `- ${stage.title} | ${stage.ownerBot || (zh ? '待分配' : 'unassigned')} | ${statusLabels[stage.status]}${stage.note ? ` | ${stage.note}` : ''}`).join('\n') : zh ? '- 待拆解' : '- To be defined'}`,
  ].join('\n');
}

export function buildGoalGrillPrompt(
  goal: GroupGoalRecord | null,
  roomName: string,
  members: string[],
  language: 'zh' | 'en'
): string {
  const zh = language === 'zh';
  return [
    zh
      ? `请为群组“${roomName || '当前群组'}”做一次目标对齐。`
      : `Align the shared goal for “${roomName || 'this group'}”.`,
    `${zh ? '成员' : 'Members'}: ${members.length ? members.join('、') : zh ? '尚未指定' : 'not assigned yet'}`,
    describeGoal(goal, language),
    zh
      ? '先澄清目标范围、需求假设和可检查的成功标准，再提出阶段交付物、建议负责人及依赖关系。列出阻塞、风险与需要用户回答的问题，并为每个交付物指定验证方式。给出最小下一步；只有获得实际证据后才能建议标记完成，不要自动宣称目标已达成。'
      : 'Clarify scope, assumptions, and checkable success criteria. Propose staged deliverables, suggested owners, and dependencies. Identify blockers, risks, and questions for the user, and specify how each deliverable will be verified. End with the smallest next step. Recommend completion only after checking actual evidence; do not automatically claim the goal is achieved.',
  ].join('\n\n');
}

export function buildStrategyPivotPrompt(
  goal: GroupGoalRecord,
  members: string[],
  language: 'zh' | 'en'
): string {
  const zh = language === 'zh';
  return [
    zh ? '当前协作出现停滞，请重新评估策略。' : 'Collaboration has stalled. Reassess the strategy.',
    `${zh ? '成员' : 'Members'}: ${members.length ? members.join('、') : zh ? '尚未指定' : 'not assigned yet'}`,
    describeGoal(goal, language),
    `${zh ? '停滞线索' : 'Stagnation evidence'}: ${groupStagnationText(goal.stagnationReason, language)}`,
    zh
      ? '先复盘此前失败或未推进的做法及证据，区分事实与假设，不要编造失败原因。提出至少一种不同的替代策略，说明取舍、阻塞和适合的负责人。选择一个最小可验证的下一步动作，明确预期产物、验收方式和失败后的调整条件；先验证，再更新阶段状态，不要自动宣称完成。'
      : 'Review the previous failed approach or attempts without stage progress and cite the available evidence. Separate facts from assumptions; do not invent failure causes. Propose at least one alternative strategy with tradeoffs, blockers, and a suitable owner. Choose the smallest verifiable next action, its expected artifact, acceptance check, and conditions for another adjustment. Verify evidence before updating stage status; do not automatically claim completion.',
  ].join('\n\n');
}
