/**
 * background-task-manager — Antigravity-aligned Sync-to-Async task promotion
 * and zero-polling reactive completion wakeup via AgentMailboxBus.
 *
 * Fast commands finish synchronously within `waitMsBeforeAsync` and return
 * immediately. Slow builds, test suites, or long-running daemons automatically
 * promote to background tasks, returning a `taskId` manageable via `manage_task`
 * (`list`, `status`, `send_input`, `kill`), and notify the caller reactively
 * upon completion without polling.
 */

import type { AgentMailboxBus } from './agent-mailbox';

export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'killed';

export interface BackgroundTaskExit {
  exitCode: number;
  output?: string;
  error?: string;
}

export interface BackgroundTaskRuntimeHandle {
  appendLog: (chunk: string) => void;
  setControls: (controls: {
    sendInput?: (input: string) => Promise<void> | void;
    kill?: () => Promise<void> | void;
  }) => void;
}

export interface LaunchBackgroundTaskSpec {
  label: string;
  runner: (handle: BackgroundTaskRuntimeHandle) => Promise<BackgroundTaskExit>;
  /** Milliseconds to wait synchronously before promoting to background (default 5000). */
  waitMsBeforeAsync?: number;
  /** True for indefinite support processes (dev servers, watchers). */
  isDaemon?: boolean;
  /** Optional still-running reminder timeout in seconds (ignored for daemons). */
  notificationTimeoutSeconds?: number;
  /** Optional agentId to wake via AgentMailboxBus when promoted task completes. */
  notifyAgentId?: string;
}

export type LaunchBackgroundTaskResult =
  | {
      promoted: false;
      taskId: string;
      status: 'completed' | 'failed';
      exitCode: number;
      output: string;
      durationMs: number;
    }
  | {
      promoted: true;
      taskId: string;
      status: 'running';
      isDaemon: boolean;
      recentLog: string;
      durationMs: number;
    };

export interface BackgroundTaskSummary {
  taskId: string;
  label: string;
  status: BackgroundTaskStatus;
  isDaemon: boolean;
  exitCode?: number;
  elapsedMs: number;
}

export interface BackgroundTaskStatusDetail extends BackgroundTaskSummary {
  recentLog: string;
}

export type ManageTaskAction = 'list' | 'status' | 'send_input' | 'kill';

export interface ManageTaskRequest {
  action: ManageTaskAction;
  taskId?: string;
  input?: string;
}

const DEFAULT_WAIT_MS = 5_000;
const MIN_WAIT_MS = 20;
const MAX_WAIT_MS = 10_000;
const MAX_LOG_CHARS = 16_000;

interface InternalTaskRecord {
  taskId: string;
  label: string;
  status: BackgroundTaskStatus;
  isDaemon: boolean;
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
  promoted: boolean;
  logBuffer: string;
  sendInput?: (input: string) => Promise<void> | void;
  kill?: () => Promise<void> | void;
  reminderTimer?: ReturnType<typeof setTimeout>;
}

export class BackgroundTaskManager {
  private readonly tasks = new Map<string, InternalTaskRecord>();
  private readonly mailbox?: AgentMailboxBus;
  private seq = 0;

  constructor(options: { mailbox?: AgentMailboxBus } = {}) {
    this.mailbox = options.mailbox;
  }

  async launch(spec: LaunchBackgroundTaskSpec): Promise<LaunchBackgroundTaskResult> {
    this.seq += 1;
    const taskId = `task-${this.seq}`;
    const waitMs = Math.min(
      MAX_WAIT_MS,
      Math.max(MIN_WAIT_MS, spec.waitMsBeforeAsync ?? DEFAULT_WAIT_MS)
    );
    const isDaemon = spec.isDaemon === true;

    const record: InternalTaskRecord = {
      taskId,
      label: spec.label.trim() || taskId,
      status: 'running',
      isDaemon,
      startedAt: Date.now(),
      promoted: false,
      logBuffer: '',
    };
    this.tasks.set(taskId, record);

    const appendLog = (chunk: string) => {
      if (!chunk) return;
      record.logBuffer += chunk;
      if (record.logBuffer.length > MAX_LOG_CHARS) {
        record.logBuffer = record.logBuffer.slice(record.logBuffer.length - MAX_LOG_CHARS);
      }
    };

    const handle: BackgroundTaskRuntimeHandle = {
      appendLog,
      setControls: (controls) => {
        if (controls.sendInput) record.sendInput = controls.sendInput;
        if (controls.kill) record.kill = controls.kill;
      },
    };

    const runPromise = (async (): Promise<BackgroundTaskExit> => {
      try {
        const res = await spec.runner(handle);
        if (res.output) appendLog(res.output);
        if (record.status === 'running') {
          record.status = res.exitCode === 0 ? 'completed' : 'failed';
          record.exitCode = res.exitCode;
          record.finishedAt = Date.now();
        }
        return res;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        appendLog(`\n${msg}`);
        if (record.status === 'running') {
          record.status = 'failed';
          record.exitCode = 1;
          record.finishedAt = Date.now();
        }
        return { exitCode: 1, error: msg };
      } finally {
        if (record.reminderTimer) {
          clearTimeout(record.reminderTimer);
          record.reminderTimer = undefined;
        }
        if (record.promoted && this.mailbox && spec.notifyAgentId) {
          this.mailbox.send({
            from: taskId,
            to: spec.notifyAgentId,
            priority: 'high',
            content: `Background task "${record.label}" (${taskId}) finished with status=${record.status}, exitCode=${record.exitCode ?? 'n/a'}.\nRecent output:\n${record.logBuffer.slice(-2000)}`,
          });
        }
      }
    })();

    const raceOutcome = await Promise.race([
      runPromise.then((exit) => ({ kind: 'finished' as const, exit })),
      new Promise<{ kind: 'timeout' }>((resolve) => {
        setTimeout(() => resolve({ kind: 'timeout' }), waitMs);
      }),
    ]);

    if (raceOutcome.kind === 'finished') {
      const status = record.status === 'completed' ? 'completed' : 'failed';
      return {
        promoted: false,
        taskId,
        status,
        exitCode: raceOutcome.exit.exitCode,
        output: record.logBuffer,
        durationMs: (record.finishedAt ?? Date.now()) - record.startedAt,
      };
    }

    record.promoted = true;

    if (
      !isDaemon &&
      spec.notificationTimeoutSeconds &&
      spec.notificationTimeoutSeconds > 0 &&
      this.mailbox &&
      spec.notifyAgentId
    ) {
      const notifyTarget = spec.notifyAgentId;
      record.reminderTimer = setTimeout(() => {
        if (record.status === 'running') {
          this.mailbox?.send({
            from: taskId,
            to: notifyTarget,
            priority: 'normal',
            content: `Background task "${record.label}" (${taskId}) is still running after ${spec.notificationTimeoutSeconds}s.`,
          });
        }
      }, spec.notificationTimeoutSeconds * 1000);
    }

    return {
      promoted: true,
      taskId,
      status: 'running',
      isDaemon,
      recentLog: record.logBuffer.slice(-2000),
      durationMs: Date.now() - record.startedAt,
    };
  }

  list(): BackgroundTaskSummary[] {
    return [...this.tasks.values()].map((t) => ({
      taskId: t.taskId,
      label: t.label,
      status: t.status,
      isDaemon: t.isDaemon,
      ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}),
      elapsedMs: (t.finishedAt ?? Date.now()) - t.startedAt,
    }));
  }

  status(taskId: string): BackgroundTaskStatusDetail {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Background task "${taskId}" not found.`);
    return {
      taskId: task.taskId,
      label: task.label,
      status: task.status,
      isDaemon: task.isDaemon,
      ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
      elapsedMs: (task.finishedAt ?? Date.now()) - task.startedAt,
      recentLog: task.logBuffer.slice(-8000),
    };
  }

  async sendInput(taskId: string, input: string): Promise<{ ok: boolean; taskId: string }> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Background task "${taskId}" not found.`);
    if (task.status !== 'running') {
      throw new Error(`Background task "${taskId}" is not running (status: ${task.status}).`);
    }
    if (!task.sendInput) {
      throw new Error(`Background task "${taskId}" does not accept interactive input.`);
    }
    await task.sendInput(input);
    return { ok: true, taskId };
  }

  async kill(
    taskId: string
  ): Promise<{ ok: boolean; taskId: string; status: BackgroundTaskStatus }> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Background task "${taskId}" not found.`);
    if (task.reminderTimer) {
      clearTimeout(task.reminderTimer);
      task.reminderTimer = undefined;
    }
    if (task.status === 'running') {
      task.status = 'killed';
      task.finishedAt = Date.now();
      await task.kill?.();
    }
    return { ok: true, taskId, status: task.status };
  }

  async manage(request: ManageTaskRequest): Promise<unknown> {
    if (request.action === 'list') return { tasks: this.list() };
    if (!request.taskId) {
      throw new Error(`manage_task action "${request.action}" requires "taskId".`);
    }
    if (request.action === 'status') return this.status(request.taskId);
    if (request.action === 'send_input') {
      if (typeof request.input !== 'string') {
        throw new Error('manage_task action "send_input" requires string "input".');
      }
      return this.sendInput(request.taskId, request.input);
    }
    return this.kill(request.taskId);
  }
}
