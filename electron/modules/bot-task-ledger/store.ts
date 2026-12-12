import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BOT_BACKEND_MODES,
  BOT_TASK_STATUSES,
  BOT_TASK_TIERS,
  BotTaskLedgerError,
  type BotTaskEvent,
  type BotTaskEventDraft,
  type BotTaskListFilter,
  type BotTaskRecord,
} from './types';

const INDEX_FILE = 'tasks.json';
const EVENTS_DIR = 'events';
const INDEX_VERSION = 1;
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface BotTaskMutation {
  record: BotTaskRecord;
  events?: BotTaskEventDraft[];
}

export interface BotTaskCommit {
  record: BotTaskRecord;
  events: BotTaskEvent[];
}

export interface BotTaskEventLog {
  events: BotTaskEvent[];
  /** Lines that could not be parsed (for example a torn final write). */
  corruptLines: number;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function errorCode(error: unknown): string | undefined {
  return isObject(error) && typeof error.code === 'string' ? error.code : undefined;
}

function isTokenUsage(value: unknown): boolean {
  return (
    isObject(value) && ['input', 'output', 'total'].every((key) => Number.isFinite(value[key]))
  );
}

function hasApprovals(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isObject(entry) && typeof entry.id === 'string' && typeof entry.summary === 'string'
    )
  );
}

function isDelivery(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.summary === 'string' &&
    Array.isArray(value.artifacts) &&
    value.artifacts.every((path) => typeof path === 'string') &&
    hasApprovals(value.pendingApprovals) &&
    Number.isFinite(value.deliveredAt) &&
    Number.isFinite(value.durationMs) &&
    (value.acknowledgedAt === null || Number.isFinite(value.acknowledgedAt)) &&
    isTokenUsage(value.tokenUsage)
  );
}

function isTaskRecord(value: unknown): value is BotTaskRecord {
  if (!isObject(value)) return false;
  return (
    typeof value.id === 'string' &&
    TASK_ID_PATTERN.test(value.id) &&
    typeof value.botId === 'string' &&
    typeof value.title === 'string' &&
    typeof value.prompt === 'string' &&
    Number.isSafeInteger(value.retryCount) &&
    typeof value.createdAt === 'number' &&
    typeof value.updatedAt === 'number' &&
    typeof value.eventSeq === 'number' &&
    Number.isSafeInteger(value.eventSeq) &&
    value.eventSeq >= 0 &&
    BOT_TASK_STATUSES.includes(value.status as never) &&
    BOT_TASK_TIERS.includes(value.tier as never) &&
    BOT_BACKEND_MODES.includes(value.backend as never) &&
    isObject(value.budget) &&
    Number.isFinite(value.budget.maxDurationMs) &&
    Number.isFinite(value.budget.maxRetries) &&
    Number.isFinite(value.budget.checkpointIntervalMs) &&
    isTokenUsage(value.tokenUsage) &&
    hasApprovals(value.approvals) &&
    (value.delivery === undefined || isDelivery(value.delivery))
  );
}

function isTaskEvent(value: unknown, taskId: string): value is BotTaskEvent {
  return (
    isObject(value) &&
    value.taskId === taskId &&
    typeof value.seq === 'number' &&
    Number.isSafeInteger(value.seq) &&
    value.seq > 0 &&
    typeof value.type === 'string' &&
    typeof value.at === 'number' &&
    BOT_TASK_STATUSES.includes(value.status as never)
  );
}

function matches<T>(value: T, filter: T | readonly T[] | undefined): boolean {
  if (filter === undefined) return true;
  return Array.isArray(filter) ? filter.includes(value) : value === filter;
}

export function assertValidBotTaskId(taskId: unknown): asserts taskId is string {
  if (typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId)) {
    throw new BotTaskLedgerError('INVALID_INPUT', 'Task id must be a short file-safe string.');
  }
}

/**
 * Durable storage for the task ledger.
 *
 * - `tasks.json` holds the current state of every task. It is replaced
 *   atomically (temporary file + rename), so a crash leaves either the old or
 *   the new snapshot, never a partial one.
 * - `events/<taskId>.jsonl` is an append-only trail per task. A crash can tear
 *   only its final line; readers skip lines that do not parse.
 * - Every read and write runs through one serial queue, so concurrent callers
 *   cannot overwrite each other's read-modify-write cycles.
 */
export class BotTaskLedgerStore {
  private queue: Promise<unknown> = Promise.resolve();
  private tasks: Map<string, BotTaskRecord> | null = null;
  private readonly repairedLogs = new Set<string>();
  private tempCounter = 0;
  private recoveryBackup: string | null = null;

  get recoveryBackupPath(): string | null {
    return this.recoveryBackup;
  }

  constructor(private readonly rootDir: string) {
    if (!rootDir) throw new BotTaskLedgerError('INVALID_INPUT', 'rootDir is required.');
  }

  /** Add a new task together with its first events. */
  insert(record: BotTaskRecord, events: BotTaskEventDraft[] = []): Promise<BotTaskCommit> {
    assertValidBotTaskId(record.id);
    return this.exclusive(async () => {
      const tasks = await this.load();
      if (tasks.has(record.id)) {
        throw new BotTaskLedgerError('TASK_EXISTS', `Task ${record.id} already exists.`);
      }
      return this.commit(tasks, { ...clone(record), eventSeq: 0 }, events);
    });
  }

  /**
   * Read-modify-write one task while holding the store lock. The mutator gets
   * a private copy; returning `null` leaves the task untouched, throwing
   * aborts without writing anything.
   */
  update(
    taskId: string,
    mutator: (current: BotTaskRecord) => BotTaskMutation | null
  ): Promise<BotTaskCommit> {
    assertValidBotTaskId(taskId);
    return this.exclusive(async () => {
      const tasks = await this.load();
      const current = tasks.get(taskId);
      if (!current) throw new BotTaskLedgerError('TASK_NOT_FOUND', `Task ${taskId} not found.`);
      const mutation = mutator(clone(current));
      if (!mutation) return { record: clone(current), events: [] };
      if (mutation.record.id !== taskId) {
        throw new BotTaskLedgerError('INVALID_INPUT', 'A task id cannot be changed.');
      }
      return this.commit(
        tasks,
        { ...clone(mutation.record), eventSeq: current.eventSeq },
        mutation.events ?? []
      );
    });
  }

  get(taskId: string): Promise<BotTaskRecord | undefined> {
    assertValidBotTaskId(taskId);
    return this.exclusive(async () => {
      const record = (await this.load()).get(taskId);
      return record ? clone(record) : undefined;
    });
  }

  /** Newest tasks first. */
  list(filter: BotTaskListFilter = {}): Promise<BotTaskRecord[]> {
    return this.exclusive(async () => {
      const tasks = [...(await this.load()).values()].filter(
        (task) =>
          (filter.botId === undefined || task.botId === filter.botId) &&
          (filter.groupId === undefined || task.groupId === filter.groupId) &&
          matches(task.status, filter.status) &&
          matches(task.tier, filter.tier) &&
          (!filter.unacknowledgedOnly || (!!task.delivery && task.delivery.acknowledgedAt === null))
      );
      tasks.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
      return tasks.map(clone);
    });
  }

  readEvents(taskId: string): Promise<BotTaskEventLog> {
    assertValidBotTaskId(taskId);
    return this.exclusive(async () => {
      const task = (await this.load()).get(taskId);
      if (!task) return { events: [], corruptLines: 0 };
      const { events, corruptLines } = await this.inspectLog(taskId, task.eventSeq);
      return { events, corruptLines };
    });
  }

  // The snapshot's sequence fences unfinished appends. In older logs a retry
  // could reuse a sequence, in which case the later entry is the committed one.
  private async inspectLog(taskId: string, committedSeq: number) {
    let raw = '';
    try {
      raw = await readFile(this.eventsPath(taskId), 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    const lines = raw.split('\n');
    const events: BotTaskEvent[] = [];
    const seen = new Set<number>();
    let corruptLines = 0;
    let needsRepair = false;
    for (let index = lines.length - 1; index >= 0; index--) {
      if (!lines[index].trim()) continue;
      let event: unknown;
      try {
        event = JSON.parse(lines[index]);
      } catch {
        corruptLines++;
        continue;
      }
      if (!isTaskEvent(event, taskId)) {
        corruptLines++;
      } else if (event.seq > committedSeq || seen.has(event.seq)) {
        lines[index] = '';
        needsRepair = true;
      } else {
        seen.add(event.seq);
        events.push(event);
      }
    }
    const repaired = needsRepair ? lines.filter(Boolean).join('\n') : undefined;
    return { events: events.reverse(), corruptLines, repaired, torn: !!raw && !raw.endsWith('\n') };
  }

  /** Resolves once every operation queued so far has settled. */
  async flush(): Promise<void> {
    await this.exclusive(async () => undefined);
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private indexPath(): string {
    return join(this.rootDir, INDEX_FILE);
  }

  private eventsPath(taskId: string): string {
    return join(this.rootDir, EVENTS_DIR, `${taskId}.jsonl`);
  }

  private async load(): Promise<Map<string, BotTaskRecord>> {
    if (this.tasks) return this.tasks;
    await mkdir(join(this.rootDir, EVENTS_DIR), { recursive: true });
    await this.removeStaleTempFiles();
    const tasks = new Map<string, BotTaskRecord>();
    let raw: string | undefined;
    try {
      raw = await readFile(this.indexPath(), 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    if (raw !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // Preserve the existing recovery behavior for a torn JSON snapshot.
        const backup = this.backupPath();
        await rename(this.indexPath(), backup);
        this.recoveryBackup = backup;
        parsed = { version: INDEX_VERSION, tasks: {} };
      }
      if (!isObject(parsed) || parsed.version !== INDEX_VERSION || !isObject(parsed.tasks)) {
        throw new Error(
          `Unsupported or malformed task ledger format. Original tasks.json preserved at ${this.indexPath()}. Open it with a compatible version or restore a known-good backup.`
        );
      }
      const entries = Object.entries(parsed.tasks);
      for (const [id, value] of entries) {
        // Normalize the engine ID from previously released ledgers before validation.
        if (isObject(value) && value.backend === 'hermes') value.backend = 'oriaCore';
        if (isTaskRecord(value) && value.id === id) tasks.set(id, value);
      }
      if (tasks.size !== entries.length) {
        // Keep healthy records usable, but preserve every original byte before
        // a later mutation can replace the snapshot. Abort if the backup fails.
        const backup = this.backupPath();
        await copyFile(this.indexPath(), backup);
        this.recoveryBackup = backup;
        console.warn(
          `[BotTaskLedger] Damaged task records found. Original snapshot saved to ${backup}`
        );
      }
    }
    this.tasks = tasks;
    return tasks;
  }

  /** A crash between write and rename leaves a temporary file behind. */
  private async removeStaleTempFiles(): Promise<void> {
    for (const name of await readdir(this.rootDir)) {
      if (name.startsWith(`${INDEX_FILE}.`) && name.endsWith('.tmp')) {
        await rm(join(this.rootDir, name), { force: true });
      }
    }
  }

  private async commit(
    tasks: Map<string, BotTaskRecord>,
    record: BotTaskRecord,
    drafts: BotTaskEventDraft[]
  ): Promise<BotTaskCommit> {
    const events = drafts.map<BotTaskEvent>((draft) => ({
      seq: ++record.eventSeq,
      taskId: record.id,
      type: draft.type,
      at: draft.at,
      status: record.status,
      ...(draft.fromStatus !== undefined ? { fromStatus: draft.fromStatus } : {}),
      ...(draft.data !== undefined ? { data: clone(draft.data) } : {}),
    }));
    const next = new Map(tasks);
    next.set(record.id, record);
    try {
      if (events.length)
        await this.appendEvents(record.id, tasks.get(record.id)?.eventSeq ?? 0, events);
      await this.writeAtomic(
        this.indexPath(),
        JSON.stringify({
          version: INDEX_VERSION,
          tasks: Object.fromEntries(next),
        })
      );
    } catch (error) {
      // A write can fail after some or all event bytes have reached disk.
      this.repairedLogs.delete(record.id);
      throw error;
    }
    this.tasks = next;
    return { record: clone(record), events };
  }

  private backupPath(): string {
    return `${this.indexPath()}.corrupt-${randomUUID()}`;
  }

  private async appendEvents(
    taskId: string,
    committedSeq: number,
    events: BotTaskEvent[]
  ): Promise<void> {
    const file = this.eventsPath(taskId);
    let prefix = '';
    if (!this.repairedLogs.has(taskId)) {
      const { repaired, torn } = await this.inspectLog(taskId, committedSeq);
      if (repaired !== undefined) {
        await this.writeAtomic(file, repaired ? repaired + '\n' : '');
      } else if (torn) {
        prefix = '\n';
      }
    }
    const handle = await open(file, 'a');
    try {
      await handle.writeFile(
        prefix + events.map((event) => JSON.stringify(event) + '\n').join(''),
        'utf8'
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
    this.repairedLogs.add(taskId);
  }

  private async writeAtomic(destination: string, body: string): Promise<void> {
    const temp = `${destination}.${process.pid}.${++this.tempCounter}.tmp`;
    try {
      const handle = await open(temp, 'w');
      try {
        await handle.writeFile(body, 'utf8');
        // Flush before rename so the renamed file cannot be empty after a power cut.
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, destination);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }
}
