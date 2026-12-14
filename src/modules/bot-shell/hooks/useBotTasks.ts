import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BotTaskApprovalDecision,
  BotTaskEvent,
  BotTaskRecord,
  BotTaskStatus,
  CreateBotTaskInput,
} from '../../../../electron/modules/bot-task-ledger/types';
import type { BotTaskResolveApprovalOptions } from '../../../../electron/shared/bot-task-ledger';

import { botProposalReferences } from '../model/botTaskOutcome';
import { formatBotUserError } from '../model/botErrorFormatting';
import type { BotLanguage } from '../model/types';

const ACTIVE_STATUSES: readonly BotTaskStatus[] = [
  'queued',
  'running',
  'retrying',
  'awaiting_approval',
];

function ledger() {
  return typeof window === 'undefined' ? undefined : window.electronAPI?.botTaskLedger;
}

function sortTasks(tasks: BotTaskRecord[]): BotTaskRecord[] {
  return [...tasks].sort((a, b) => b.updatedAt - a.updatedAt);
}

// Ledger records are durable; a delayed list or action receipt must not erase
// a newer event snapshot (or a task created while the list was in flight).
function mergeTasks(current: BotTaskRecord[], incoming: BotTaskRecord[]): BotTaskRecord[] {
  const records = new Map(current.map((task) => [task.id, task]));
  for (const task of incoming) {
    const previous = records.get(task.id);
    if (
      previous &&
      (previous.eventSeq > task.eventSeq ||
        (previous.eventSeq === task.eventSeq && previous.updatedAt > task.updatedAt))
    )
      continue;
    records.set(task.id, task);
  }
  return sortTasks([...records.values()]);
}

export function hasPendingApproval(task: BotTaskRecord): boolean {
  return (
    task.approvals.some((approval) => !approval.decision) ||
    botProposalReferences(task).some(
      (item) => item.status === 'awaiting_confirmation' || item.status === 'confirmed'
    )
  );
}

export function isInboxTask(task: BotTaskRecord): boolean {
  return !!task.delivery && task.delivery.acknowledgedAt == null;
}

/** Count tasks once even when a running task also has approvals or a delivery. */
export function botTaskAttentionCount(tasks: readonly BotTaskRecord[]): number {
  return new Set(
    tasks
      .filter(
        (task) =>
          ACTIVE_STATUSES.includes(task.status) ||
          task.status === 'paused' ||
          hasPendingApproval(task) ||
          isInboxTask(task)
      )
      .map((task) => task.id)
  ).size;
}

/**
 * Result of one explicit approval submission. `stale` means the main-process
 * ledger rejected it (already resolved elsewhere, or the approval is gone):
 * the UI must collapse the card without resubmitting.
 */
export type BotTaskApprovalOutcome = 'resolved' | 'stale' | 'failed' | 'unavailable';

function isStaleApprovalError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (
    code === 'APPROVAL_ALREADY_RESOLVED' ||
    code === 'APPROVAL_NOT_FOUND' ||
    code === 'APPROVAL_EXPIRED'
  )
    return true;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /already|not found|expired/i.test(message);
}

export interface BotTasksController {
  tasks: BotTaskRecord[];
  activeTasks: BotTaskRecord[];
  pendingApprovalTasks: BotTaskRecord[];
  inboxTasks: BotTaskRecord[];
  unacknowledgedCount: number;
  loading: boolean;
  error: string | null;
  recoveryBackupPath?: string | null;
  refresh: () => Promise<void>;
  createTask: (input: CreateBotTaskInput) => Promise<BotTaskRecord | undefined>;
  pauseTask: (taskId: string, reason?: string) => Promise<void>;
  resumeTask: (taskId: string) => Promise<void>;
  steerTask?: (taskId: string, text: string) => Promise<{ ok: boolean; deliveredLive: boolean }>;
  cancelTask: (taskId: string, reason?: string) => Promise<boolean | void>;
  resolveApproval: (
    taskId: string,
    approvalId: string,
    decision: BotTaskApprovalDecision,
    noteOrOptions?: string | BotTaskResolveApprovalOptions
  ) => Promise<BotTaskApprovalOutcome>;
  acknowledgeTask: (taskId: string) => Promise<void>;
  loadEvents: (taskId: string) => Promise<BotTaskEvent[]>;
}

/**
 * Mirrors the main-process task ledger. Unmounting only drops the IPC
 * subscription; tasks keep running in the main process.
 */
export function useBotTasks(language: BotLanguage = 'en', enabled = true): BotTasksController {
  const languageRef = useRef(language);
  languageRef.current = language;
  const [tasks, setTasks] = useState<BotTaskRecord[]>([]);
  const [loading, setLoading] = useState(() => enabled && !!ledger());
  const [error, setError] = useState<string | null>(null);

  const [recoveryBackupPath, setRecoveryBackupPath] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const api = ledger();
    if (!api) {
      setTasks([]);
      setLoading(false);
      return;
    }
    try {
      const overview = api.overview
        ? await api.overview()
        : { tasks: await api.list(), recoveryBackupPath: null };
      setTasks((previous) => mergeTasks(previous, overview.tasks ?? []));
      setRecoveryBackupPath(overview.recoveryBackupPath);
      setError(null);
    } catch (err) {
      setError(formatBotUserError(err, languageRef.current));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const api = ledger();
    if (!api) return;
    let alive = true;
    const unsubscribe = api.onChanged?.((change) => {
      if (!alive) return;
      setTasks((previous) => mergeTasks(previous, [change.task]));
    });
    void refresh();
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [enabled, refresh]);

  const run = useCallback(
    async <T>(action: (api: NonNullable<ReturnType<typeof ledger>>) => Promise<T>) => {
      const api = ledger();
      if (!api) return undefined;
      try {
        const result = await action(api);
        setError(null);
        return result;
      } catch (err) {
        setError(formatBotUserError(err, languageRef.current));
        return undefined;
      }
    },
    []
  );

  const createTask = useCallback(
    async (input: CreateBotTaskInput) => {
      const task = await run((api) => api.create(input));
      if (task) setTasks((previous) => mergeTasks(previous, [task]));
      return task;
    },
    [run]
  );
  // An idempotent retry may return the record without broadcasting another change.
  const applyTaskReceipt = useCallback(
    async (
      taskId: string,
      action: (api: NonNullable<ReturnType<typeof ledger>>) => Promise<BotTaskRecord>
    ) => {
      const receipt = await run(action);
      if (!receipt || receipt.id !== taskId) return false;
      setTasks((previous) => mergeTasks(previous, [receipt]));
      return true;
    },
    [run]
  );
  const pauseTask = useCallback(
    async (taskId: string, reason?: string) =>
      void (await applyTaskReceipt(taskId, (api) => api.pause(taskId, reason))),
    [applyTaskReceipt]
  );
  const resumeTask = useCallback(
    async (taskId: string) => void (await applyTaskReceipt(taskId, (api) => api.resume(taskId))),
    [applyTaskReceipt]
  );
  const steerTask = useCallback(
    async (taskId: string, text: string): Promise<{ ok: boolean; deliveredLive: boolean }> => {
      const api = ledger();
      if (!api?.steer) return { ok: false, deliveredLive: false };
      const receipt = await run((target) => target.steer!(taskId, text));
      if (!receipt?.task || receipt.task.id !== taskId) {
        return { ok: false, deliveredLive: false };
      }
      setTasks((previous) => mergeTasks(previous, [receipt.task]));
      return { ok: true, deliveredLive: receipt.deliveredLive };
    },
    [run]
  );
  const cancelTask = useCallback(
    (taskId: string, reason?: string) =>
      applyTaskReceipt(taskId, (api) => api.cancel(taskId, reason)),
    [applyTaskReceipt]
  );
  const resolveApproval = useCallback(
    async (
      taskId: string,
      approvalId: string,
      decision: BotTaskApprovalDecision,
      noteOrOptions?: string | BotTaskResolveApprovalOptions
    ): Promise<BotTaskApprovalOutcome> => {
      const api = ledger();
      if (!api) return 'unavailable';
      try {
        const task = await api.resolveApproval(taskId, approvalId, decision, noteOrOptions);
        if (task) setTasks((previous) => mergeTasks(previous, [task]));
        setError(null);
        return 'resolved';
      } catch (err) {
        // The main process validates taskId+approvalId; a rejection here means
        // the decision is stale (expired, or already made in another window).
        if (isStaleApprovalError(err)) return 'stale';
        setError(formatBotUserError(err, languageRef.current));
        return 'failed';
      }
    },
    []
  );
  const acknowledgeTask = useCallback(
    async (taskId: string) =>
      void (await applyTaskReceipt(taskId, (api) => api.acknowledge(taskId))),
    [applyTaskReceipt]
  );
  const loadEvents = useCallback(
    async (taskId: string) => (await run((api) => api.events(taskId))) ?? [],
    [run]
  );

  const derived = useMemo(() => {
    const activeTasks = tasks.filter((task) => ACTIVE_STATUSES.includes(task.status));
    const pendingApprovalTasks = tasks.filter(hasPendingApproval);
    const inboxTasks = tasks.filter(isInboxTask);
    return {
      activeTasks,
      pendingApprovalTasks,
      inboxTasks,
      unacknowledgedCount: new Set([...inboxTasks, ...pendingApprovalTasks].map((task) => task.id))
        .size,
    };
  }, [tasks]);

  return {
    tasks,
    ...derived,
    recoveryBackupPath,
    loading,
    error,
    refresh,
    createTask,
    pauseTask,
    resumeTask,
    steerTask,
    cancelTask,
    resolveApproval,
    acknowledgeTask,
    loadEvents,
  };
}
