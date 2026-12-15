import type { BotTaskLedgerChange, BotTaskRecord, BotTaskStatus } from './types';

/**
 * OS notifications for Bot task ledger events.
 *
 * Ownership: this main-process listener is the single owner of notifications for
 * ledger-tracked tasks (completed / awaiting approval / paused / failed). The
 * renderer hook `useBotDesktopNotifications` only covers plain chat turns and
 * stays silent for threads that carry a ledger task, so the two never both fire.
 *
 * Only transitions observed live are announced. Events emitted by startup recovery
 * (`task.recovered`) are never replayed as individual notifications; tasks that
 * recovery parked as `interrupted_by_restart` are folded into one summary.
 */

export type BotTaskNotificationLanguage = 'zh' | 'en';
export type BotTaskNotificationKind = 'task-complete' | 'approval-request' | 'warning' | 'error';

export interface BotTaskNotificationPayload {
  title: string;
  body: string;
  type: BotTaskNotificationKind;
}

export interface BotTaskNotifierLedger {
  subscribe(listener: (change: BotTaskLedgerChange) => void): () => void;
  getTask(taskId: string): Promise<BotTaskRecord | undefined>;
  readonly approvalReminderDelaysMs: readonly number[];
}

/** What the renderer is looking at right now; reported over IPC. */
export interface BotTaskViewing {
  sessionId?: string | null;
  groupId?: string | null;
}

export interface BotTaskNotifierDeps {
  ledger: BotTaskNotifierLedger;
  /** Shows an OS notification; `onClick` runs in-process. Resolves false when not delivered. */
  show(payload: BotTaskNotificationPayload, onClick: () => void): Promise<boolean>;
  /** The user's system-notification preference. */
  isEnabled(): boolean;
  getLanguage(): BotTaskNotificationLanguage;
  isWindowFocused(): boolean;
  /** Never rejects or blocks long; callers fall back to the id on failure. */
  resolveBotName(botId: string): string | Promise<string>;
  /** Focus the main window and open the task inbox (optionally at a task). */
  openTaskInbox(taskId?: string): void;
  restartSummaryDelayMs?: number;
}

const MAX_TITLE_CHARS = 60;
const DEFAULT_RESTART_SUMMARY_DELAY_MS = 1_500;
const NOTIFY_STATUSES: ReadonlySet<BotTaskStatus> = new Set([
  'completed',
  'awaiting_approval',
  'paused',
  'failed',
]);

function shortTitle(task: BotTaskRecord): string {
  const text = (task.title || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > MAX_TITLE_CHARS ? `${text.slice(0, MAX_TITLE_CHARS - 1)}…` : text;
}

/** Pure mapping so tests (and UI copy review) do not need the listener. Never uses the prompt. */
export function buildBotTaskNotification(
  kind: 'completed' | 'awaiting_approval' | 'paused' | 'failed' | 'approval_reminder',
  task: BotTaskRecord,
  botName: string,
  language: BotTaskNotificationLanguage
): BotTaskNotificationPayload {
  const zh = language === 'zh';
  const title = shortTitle(task) || (zh ? '未命名任务' : 'Untitled task');
  const subject = `${botName} · ${title}`;
  switch (kind) {
    case 'completed':
      return {
        type: 'task-complete',
        title: zh ? '任务已完成' : 'Task completed',
        body: subject,
      };
    case 'awaiting_approval':
      return {
        type: 'approval-request',
        title: zh ? '任务等待你的授权' : 'Task needs your approval',
        body: subject,
      };
    case 'approval_reminder':
      return {
        type: 'approval-request',
        title: zh ? '提醒：任务仍在等待授权' : 'Reminder: task still needs approval',
        body: subject,
      };
    case 'paused':
      return {
        type: 'warning',
        title: zh ? '任务已暂停' : 'Task paused',
        body: subject,
      };
    case 'failed':
      return {
        type: 'error',
        title: zh ? '任务失败' : 'Task failed',
        body: subject,
      };
  }
}

export function buildRestartSummaryNotification(
  count: number,
  language: BotTaskNotificationLanguage
): BotTaskNotificationPayload {
  return language === 'zh'
    ? {
        type: 'warning',
        title: '有任务因重启而暂停',
        body: `${count} 个任务在应用重启后暂停，等待你恢复。`,
      }
    : {
        type: 'warning',
        title: 'Tasks paused by restart',
        body: `${count} task${count === 1 ? ' was' : 's were'} paused when the app restarted and await resume.`,
      };
}

export class BotTaskNotifier {
  private unsubscribe?: () => void;
  private viewing: BotTaskViewing = {};
  private readonly notified = new Set<string>();
  private readonly reminderTimers = new Map<string, Array<ReturnType<typeof setTimeout>>>();
  private restartPaused = new Set<string>();
  private restartTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly deps: BotTaskNotifierDeps) {}

  /** Subscribe to the ledger. Safe to call once; returns the unsubscribe function. */
  start(): () => void {
    if (!this.unsubscribe) {
      this.unsubscribe = this.deps.ledger.subscribe((change) => this.handle(change));
    }
    return () => this.dispose();
  }

  setViewing(viewing: BotTaskViewing | null | undefined): void {
    this.viewing = {
      sessionId: viewing?.sessionId || null,
      groupId: viewing?.groupId || null,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    for (const taskId of [...this.reminderTimers.keys()]) this.clearReminders(taskId);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    this.restartPaused.clear();
    this.notified.clear();
  }

  private handle({ event, task }: BotTaskLedgerChange): void {
    if (this.disposed) return;
    try {
      if (event.type === 'task.recovered') {
        // Recovery never produces per-task notifications. A flagged approval has no
        // live executor but still waits on the user, so keep reminding about it.
        if (event.data?.action === 'flagged' && task.status === 'awaiting_approval') {
          this.scheduleReminders(task.id);
        }
        return;
      }
      if (event.type !== 'task.transitioned') return;
      this.clearReminders(task.id);
      if (!NOTIFY_STATUSES.has(event.status)) return;
      if (event.fromStatus === event.status) return;

      if (event.status === 'paused') {
        if (task.resumeReason === 'interrupted_by_restart') {
          this.collectRestartPause(task.id);
          return;
        }
        // The user asked for this pause themselves.
        if (task.resumeReason === 'user_paused') return;
      }

      const key = `${task.id}:${event.status}:${event.seq}`;
      if (this.notified.has(key)) return;
      this.notified.add(key);

      if (event.status === 'awaiting_approval') this.scheduleReminders(task.id);
      if (this.isViewingTask(task)) return;
      void this.send(event.status as 'completed' | 'awaiting_approval' | 'paused' | 'failed', task);
    } catch (error) {
      console.error('[BotTaskNotifier] Failed to handle ledger change:', error);
    }
  }

  private isViewingTask(task: BotTaskRecord): boolean {
    if (!this.deps.isWindowFocused()) return false;
    if (task.groupId && this.viewing.groupId === task.groupId) return true;
    if (task.sessionId && !this.viewing.groupId && this.viewing.sessionId === task.sessionId) {
      return true;
    }
    return false;
  }

  private async send(
    kind: 'completed' | 'awaiting_approval' | 'paused' | 'failed' | 'approval_reminder',
    task: BotTaskRecord
  ): Promise<void> {
    if (!this.deps.isEnabled()) return;
    let botName: string;
    try {
      botName = await this.deps.resolveBotName(task.botId);
    } catch {
      botName = task.botId;
    }
    if (this.disposed) return;
    const payload = buildBotTaskNotification(kind, task, botName, this.deps.getLanguage());
    await this.deps.show(payload, () => this.deps.openTaskInbox(task.id)).catch(() => undefined);
  }

  // -- Restart summary ------------------------------------------------------

  private collectRestartPause(taskId: string): void {
    this.restartPaused.add(taskId);
    if (this.restartTimer) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      const count = this.restartPaused.size;
      this.restartPaused = new Set();
      if (this.disposed || count === 0 || !this.deps.isEnabled()) return;
      if (this.deps.isWindowFocused()) return;
      void this.deps
        .show(buildRestartSummaryNotification(count, this.deps.getLanguage()), () =>
          this.deps.openTaskInbox()
        )
        .catch(() => undefined);
    }, this.deps.restartSummaryDelayMs ?? DEFAULT_RESTART_SUMMARY_DELAY_MS);
    this.restartTimer.unref?.();
  }

  // -- Approval reminders ---------------------------------------------------

  private scheduleReminders(taskId: string): void {
    this.clearReminders(taskId);
    const timers = this.deps.ledger.approvalReminderDelaysMs
      .filter((delay) => Number.isFinite(delay) && delay > 0)
      .map((delay) => {
        const timer = setTimeout(() => void this.remind(taskId), delay);
        timer.unref?.();
        return timer;
      });
    if (timers.length) this.reminderTimers.set(taskId, timers);
  }

  private clearReminders(taskId: string): void {
    const timers = this.reminderTimers.get(taskId);
    if (!timers) return;
    for (const timer of timers) clearTimeout(timer);
    this.reminderTimers.delete(taskId);
  }

  /** A reminder never decides anything; it only fires while an approval is still undecided. */
  private async remind(taskId: string): Promise<void> {
    if (this.disposed) return;
    try {
      const task = await this.deps.ledger.getTask(taskId);
      if (this.disposed || !task || task.status !== 'awaiting_approval') return;
      if (!task.approvals.some((approval) => approval.decision === undefined)) return;
      if (this.isViewingTask(task)) return;
      await this.send('approval_reminder', task);
    } catch (error) {
      console.error('[BotTaskNotifier] Approval reminder failed:', error);
    }
  }
}
