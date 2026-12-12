import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { BotGoalSaveResult, GroupGoalRecord } from '../../shared/bot-goals';

export type {
  BotGoalSaveResult,
  GroupGoalLogProgress,
  GroupGoalRecord,
  GroupGoalStage,
  GroupGoalStageStatus,
  GroupGoalStatus,
  GroupStagnationReason,
} from '../../shared/bot-goals';

const STORE_FILE = 'group-goals.json';
const STORE_VERSION = 1;
// Every instance for a canonical directory shares one queue in this main process.
const queues = new Map<string, Promise<void>>();

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSequence(value: unknown): value is number {
  return isTimestamp(value) && Number.isSafeInteger(value);
}

function isGoal(value: unknown, roomId: string): value is GroupGoalRecord {
  if (!isObject(value)) return false;
  const stages = value.stages;
  const reason = value.stagnationReason;
  const progress = value.logProgress;
  return (
    isSequence(value.version) &&
    isText(value.goalId) &&
    value.roomId === roomId &&
    isText(value.title) &&
    Array.isArray(value.criteria) &&
    value.criteria.every((item) => typeof item === 'string') &&
    Array.isArray(stages) &&
    stages.every(
      (stage) =>
        isObject(stage) &&
        isText(stage.id) &&
        isText(stage.title) &&
        ['pending', 'in_progress', 'done', 'blocked'].includes(stage.status as string) &&
        isTimestamp(stage.updatedAt) &&
        (stage.ownerBot === undefined ||
          stage.ownerBot === null ||
          typeof stage.ownerBot === 'string') &&
        (stage.note === undefined || typeof stage.note === 'string')
    ) &&
    new Set(stages.map((stage) => stage.id)).size === stages.length &&
    ['aligning', 'active', 'stagnated', 'completed'].includes(value.status as string) &&
    isSequence(value.stagnationCount) &&
    isTimestamp(value.lastProgressAt) &&
    isTimestamp(value.updatedAt) &&
    (reason === undefined ||
      (isObject(reason) &&
        reason.code === 'attempts_without_progress' &&
        isObject(reason.params) &&
        isSequence(reason.params.count) &&
        (reason.params.latestResult === undefined ||
          typeof reason.params.latestResult === 'string'))) &&
    (progress === undefined ||
      (isObject(progress) &&
        ['goalBoundarySeq', 'lastConsumedSeq', 'stageRevision', 'consumedStageRevision'].every(
          (key) => isSequence(progress[key])
        ) &&
        (progress.lastAttemptId === undefined || typeof progress.lastAttemptId === 'string') &&
        (progress.attemptStageRevisions === undefined ||
          (isObject(progress.attemptStageRevisions) &&
            Object.values(progress.attemptStageRevisions).every(isSequence)))))
  );
}

function assertRoomId(roomId: unknown): asserts roomId is string {
  if (!isText(roomId)) throw new Error('A nonempty group goal roomId is required.');
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Atomic snapshots with version checks, serialized across instances in this process. */
export class BotGoalStore {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    if (!isText(rootDir)) throw new Error('A group goal store rootDir is required.');
    this.rootDir = resolve(rootDir);
  }

  async list(): Promise<GroupGoalRecord[]> {
    return this.exclusive(async (directory) => [...(await this.load(directory)).values()]);
  }

  async get(roomId: string): Promise<GroupGoalRecord | undefined> {
    assertRoomId(roomId);
    return this.exclusive(async (directory) => (await this.load(directory)).get(roomId));
  }

  async save(
    roomId: string,
    goal: GroupGoalRecord,
    expectedVersion?: number
  ): Promise<BotGoalSaveResult> {
    assertRoomId(roomId);
    if (!isGoal(goal, roomId)) throw new Error('Invalid group goal record.');
    if (expectedVersion !== undefined && !isSequence(expectedVersion))
      throw new Error('Group goal expectedVersion must be a nonnegative safe integer.');
    // Capture before awaiting the queue: callers cannot mutate a pending write.
    const snapshot = clone(goal);
    if (!isGoal(snapshot, roomId)) throw new Error('Invalid serialized group goal record.');
    return this.exclusive(async (directory) => {
      const goals = await this.load(directory);
      const current = goals.get(roomId);
      const version = current?.version ?? 0;
      if (expectedVersion !== undefined && expectedVersion !== version)
        return { ok: false, conflict: true, current };
      if (!Number.isSafeInteger(version + 1)) throw new Error('Group goal version is exhausted.');
      const next = { ...snapshot, version: version + 1 };
      goals.set(roomId, next);
      await this.write(directory, goals);
      return { ok: true, goal: clone(next) };
    });
  }

  async remove(roomId: string): Promise<void> {
    assertRoomId(roomId);
    return this.exclusive(async (directory) => {
      const goals = await this.load(directory);
      if (goals.delete(roomId)) await this.write(directory, goals);
    });
  }

  private async exclusive<T>(operation: (directory: string) => Promise<T>): Promise<T> {
    await mkdir(this.rootDir, { recursive: true });
    const directory = await realpath(this.rootDir);
    const previous = queues.get(directory) ?? Promise.resolve();
    const result = previous.then(() => operation(directory));
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    queues.set(directory, settled);
    void settled.then(() => {
      if (queues.get(directory) === settled) queues.delete(directory);
    });
    return result;
  }

  private async load(directory: string): Promise<Map<string, GroupGoalRecord>> {
    let raw: string;
    try {
      raw = await readFile(join(directory, STORE_FILE), 'utf8');
    } catch (error) {
      if (isObject(error) && error.code === 'ENOENT') return new Map();
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Malformed group goal store JSON; existing data was preserved.');
    }
    if (!isObject(parsed) || parsed.version !== STORE_VERSION || !isObject(parsed.goals))
      throw new Error('Invalid group goal store format; existing data was preserved.');
    const goals = new Map<string, GroupGoalRecord>();
    for (const [roomId, goal] of Object.entries(parsed.goals)) {
      if (!isText(roomId) || !isGoal(goal, roomId))
        throw new Error('Invalid stored group goal record; existing data was preserved.');
      goals.set(roomId, goal);
    }
    return goals;
  }

  private async write(directory: string, goals: Map<string, GroupGoalRecord>): Promise<void> {
    const destination = join(directory, STORE_FILE);
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    const body = JSON.stringify({ version: STORE_VERSION, goals: Object.fromEntries(goals) });
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(body, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, destination);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
