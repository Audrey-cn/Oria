import { AsyncLocalStorage } from 'node:async_hooks';
import {
  DEFAULT_SUB_AGENT_CONFIG,
  type SubAgentConfig,
  type SubAgentEventType,
  type SubAgentRole,
  type SubAgentStatus,
  type SubAgentTask,
  type SubAgentTaskEvent,
  type TeamFanOutRequest,
  type TeamResult,
  type TeamRunBudget,
  type TeamRunBudgetUsage,
  type TeamStatus,
} from './types';
import type { ChatSessionDB, SubAgentTaskDB } from '../../../services/database-types';

/** Ambient context threaded through a running task so nested delegations can
 * discover their parent and depth without the caller passing it explicitly. */
interface TaskRunContext {
  taskId: string;
  depth: number;
}

type TaskEventListener = (event: SubAgentTaskEvent) => void;

interface AgentBridgeLike {
  sendMessage(request: {
    sessionId: string;
    message: string;
    projectContext?: { rootPath: string; name: string };
    subAgent?: { taskId: string };
  }): Promise<string | { content: string }>;
  cancelSubAgentRun(sessionId: string): Promise<unknown>;
  clearPendingSubAgentCancellation?(sessionId: string): void;
}

interface SubAgentPersistenceLike {
  createSession(session: Omit<ChatSessionDB, 'updated_at'>): Promise<void>;
  getSessionById?(sessionId: string): Promise<ChatSessionDB | undefined>;
  upsertSubAgentTask(task: SubAgentTaskDB): Promise<void>;
  getSubAgentTasksByParentSession(parentSessionId: string): Promise<SubAgentTaskDB[]>;
}

interface SubAgentCoordinatorOptions {
  config?: Partial<SubAgentConfig>;
  /** Injection seam for tests; defaults to the singleton agent bridge service. */
  loadAgentBridge?: () => Promise<AgentBridgeLike>;
  /** Durable task/session store. Unit tests remain in-memory unless explicitly injected. */
  loadPersistence?: () => Promise<SubAgentPersistenceLike | undefined>;
}

export const subAgentSessionId = (taskId: string): string => `subagent-${taskId}`;

export interface SubAgentCancellationResult {
  matched: number;
  cancelledTasks: number;
  runningCancelled: number;
}

export class SubAgentCoordinator {
  private tasks = new Map<string, SubAgentTask>();
  private readonly teams = new Map<string, TeamResult>();
  private listeners = new Set<TaskEventListener>();
  private readonly context = new AsyncLocalStorage<TaskRunContext>();
  private readonly loadAgentBridge: () => Promise<AgentBridgeLike>;
  private readonly loadPersistence: () => Promise<SubAgentPersistenceLike | undefined>;
  private readonly cancelledParentSessions = new Set<string>();
  private readonly cancelledTaskIds = new Set<string>();
  private readonly approvalPresentationOwners = new Map<string, string>();
  private readonly durableTaskReads = new Map<string, Promise<SubAgentTask[]>>();
  private currentParentSessionId: string | undefined;

  // Bounded concurrency: `active` counts in-use slots; waiters queue for a slot.
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private seq = 0;

  readonly config: SubAgentConfig;

  constructor(options: SubAgentCoordinatorOptions = {}) {
    this.config = { ...DEFAULT_SUB_AGENT_CONFIG, ...options.config };
    this.loadAgentBridge =
      options.loadAgentBridge ??
      (async () => {
        const { agentBridgeService } = await import('../service');
        return agentBridgeService as unknown as AgentBridgeLike;
      });
    this.loadPersistence =
      options.loadPersistence ??
      (async () => {
        if (process.env.NODE_ENV === 'test' && !process.versions.electron) return undefined;
        const { databaseService } = await import('../../../services/database');
        return databaseService;
      });
  }

  subscribe(listener: TaskEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Set the parent session ID for subsequent sub-agent tasks. */
  setParentSessionId(sessionId: string | undefined): void {
    if (sessionId) this.cancelledParentSessions.delete(sessionId);
    this.currentParentSessionId = sessionId;
  }

  getParentSessionId(): string | undefined {
    return this.currentParentSessionId;
  }

  getApprovalPresentationOwner(childSessionId: string): string {
    return this.approvalPresentationOwners.get(childSessionId) ?? childSessionId;
  }

  async resolveApprovalPresentationOwner(childSessionId: string): Promise<string | undefined> {
    const liveOwner = this.approvalPresentationOwners.get(childSessionId);
    const trustedLiveOwner = liveOwner && liveOwner !== childSessionId ? liveOwner : undefined;
    const persistence = await this.loadPersistence().catch(() => undefined);
    if (!persistence?.getSessionById) return trustedLiveOwner;

    let current: ChatSessionDB | undefined = await persistence
      .getSessionById(childSessionId)
      .catch(() => undefined);
    if (!current || current.session_kind !== 'subagent') return trustedLiveOwner;

    const visitedSessionIds = new Set([childSessionId]);
    for (let depth = 0; depth < 32; depth += 1) {
      const parentSessionId: string | null | undefined = current.parent_session_id;
      if (!parentSessionId || visitedSessionIds.has(parentSessionId)) return trustedLiveOwner;
      visitedSessionIds.add(parentSessionId);

      const parent: ChatSessionDB | undefined = await persistence
        .getSessionById(parentSessionId)
        .catch(() => undefined);
      if (!parent) return trustedLiveOwner;
      if (parent.session_kind === 'root') return parent.id;
      if (parent.session_kind !== 'subagent') return trustedLiveOwner;
      current = parent;
    }

    return trustedLiveOwner;
  }

  private emit(type: SubAgentEventType, task: SubAgentTask): void {
    const snapshot = { ...task };
    for (const listener of this.listeners) {
      try {
        listener({ type, task: snapshot });
      } catch {
        /* A misbehaving listener must not break task execution. */
      }
    }
  }

  createTask(
    role: SubAgentRole,
    description: string,
    prompt: string,
    parentTaskId?: string,
    projectContext?: string,
    parentSessionId?: string
  ): SubAgentTask {
    const normalizedPrompt = prompt.trim();
    if (!normalizedPrompt) {
      throw new Error('Sub-agent prompt is required.');
    }

    const ambient = this.context.getStore();
    const resolvedParentId = parentTaskId ?? ambient?.taskId;
    const parent = resolvedParentId ? this.tasks.get(resolvedParentId) : undefined;
    if (
      resolvedParentId &&
      (parent?.status === 'cancelled' || this.cancelledTaskIds.has(resolvedParentId))
    ) {
      throw new Error(
        `Cannot create a sub-agent task under cancelled parent "${resolvedParentId}".`
      );
    }
    const parentDepth = parent?.depth ?? ambient?.depth ?? -1;
    const depth = resolvedParentId ? parentDepth + 1 : 0;
    const resolvedParentSessionId =
      parent?.parentSessionId ?? parentSessionId ?? this.currentParentSessionId;
    if (resolvedParentSessionId && this.cancelledParentSessions.has(resolvedParentSessionId)) {
      throw new Error(`Sub-agent parent session "${resolvedParentSessionId}" is cancelled.`);
    }

    if (depth > this.config.maxDepth) {
      throw new Error(
        `Sub-agent recursion depth ${depth} exceeds the limit of ${this.config.maxDepth}.`
      );
    }

    const task: SubAgentTask = {
      id: `sub-task-${Date.now()}-${(this.seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      role,
      description,
      prompt: normalizedPrompt,
      status: 'pending',
      parentTaskId: resolvedParentId,
      parentSessionId: resolvedParentSessionId,
      depth,
      createdAt: new Date().toISOString(),
    };
    if (projectContext) task.projectContext = projectContext;
    this.tasks.set(task.id, task);
    this.emit('created', task);
    return task;
  }

  /**
   * Create the user-visible pending task and its child-thread record as one
   * acknowledged operation.  The synchronous `createTask` remains available
   * to the in-process coordinator, while renderer/API callers use this method
   * so a returned task is never merely an in-memory promise.
   */
  async createTaskDurable(
    role: SubAgentRole,
    description: string,
    prompt: string,
    parentTaskId?: string,
    projectContext?: string,
    parentSessionId?: string
  ): Promise<SubAgentTask> {
    const task = this.createTask(
      role,
      description,
      prompt,
      parentTaskId,
      projectContext,
      parentSessionId
    );
    task.childSessionId = subAgentSessionId(task.id);
    try {
      await this.ensureChildSession(task);
      await this.persistTask(task, true);
      return { ...task };
    } catch (error) {
      this.tasks.delete(task.id);
      throw error;
    }
  }

  async startTask(taskId: string): Promise<SubAgentTask> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Sub-agent task "${taskId}" not found.`);
    if (task.status !== 'pending')
      throw new Error(`Task ${taskId} is not pending (current: ${task.status}).`);

    await this.acquireSlot();
    // A cancel may have landed while we waited for a concurrency slot.
    // (status can change across the await, so widen before comparing)
    if ((task.status as SubAgentStatus) === 'cancelled') {
      this.releaseSlot();
      return task;
    }

    const sessionId = subAgentSessionId(taskId);
    task.childSessionId = sessionId;
    let bridge: AgentBridgeLike;
    try {
      await this.ensureChildSession(task);
      task.status = 'running';
      task.startedAt = new Date().toISOString();
      await this.persistTask(task, true);
      this.emit('started', task);
      bridge = await this.loadAgentBridge();
    } catch (error) {
      task.status = 'pending';
      task.startedAt = undefined;
      this.releaseSlot();
      throw error;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    if (task.parentSessionId) {
      this.approvalPresentationOwners.set(sessionId, task.parentSessionId);
    }

    try {
      const runPromise = this.context.run({ taskId, depth: task.depth }, () =>
        bridge.sendMessage({
          sessionId,
          message: this.composePrompt(task),
          projectContext: task.projectContext
            ? { rootPath: task.projectContext, name: task.description }
            : undefined,
          subAgent: { taskId },
        })
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          void bridge.cancelSubAgentRun(sessionId).catch(() => undefined);
          reject(new Error(`Sub-agent task timed out after ${this.config.timeout}ms.`));
        }, this.config.timeout);
      });

      const result = await Promise.race([runPromise, timeoutPromise]);

      // A late cancel wins over a completion that resolved in the same tick.
      if (task.status === 'running') {
        task.status = 'complete';
        task.completedAt = new Date().toISOString();
        task.result = typeof result === 'string' ? result : result.content;
        await this.persistTask(task);
        this.emit('complete', task);
      }
    } catch (err) {
      if (task.status === 'running') {
        task.status = timedOut ? 'timeout' : 'error';
        task.completedAt = new Date().toISOString();
        task.error = err instanceof Error ? err.message : String(err);
        await this.persistTask(task);
        this.emit(timedOut ? 'timeout' : 'error', task);
      }
    } finally {
      this.approvalPresentationOwners.delete(sessionId);
      if (timer) clearTimeout(timer);
      bridge.clearPendingSubAgentCancellation?.(sessionId);
      this.releaseSlot();
    }

    return task;
  }

  async cancelTask(taskId: string): Promise<SubAgentCancellationResult> {
    const root = this.tasks.get(taskId);
    if (!root) return { matched: 0, cancelledTasks: 0, runningCancelled: 0 };

    const taskIds = new Set([taskId]);
    let discovered = true;
    while (discovered) {
      discovered = false;
      for (const task of this.tasks.values()) {
        if (task.parentTaskId && taskIds.has(task.parentTaskId) && !taskIds.has(task.id)) {
          taskIds.add(task.id);
          discovered = true;
        }
      }
    }
    return this.cancelTasks([...taskIds].map((id) => this.tasks.get(id)!));
  }

  async cancelTasksForParentSession(parentSessionId: string): Promise<SubAgentCancellationResult> {
    this.cancelledParentSessions.add(parentSessionId);
    return this.cancelTasks(this.getTasksByParentSession(parentSessionId));
  }

  getTask(taskId: string): SubAgentTask | undefined {
    return this.tasks.get(taskId);
  }

  getTasksByParent(parentTaskId: string): SubAgentTask[] {
    return [...this.tasks.values()].filter((task) => task.parentTaskId === parentTaskId);
  }

  /** Return the full lifecycle history for one user-visible thread. */
  getTasksByParentSession(parentSessionId: string): SubAgentTask[] {
    return [...this.tasks.values()].filter((task) => task.parentSessionId === parentSessionId);
  }

  async getTasksByParentSessionDurable(parentSessionId: string): Promise<SubAgentTask[]> {
    const inFlight = this.durableTaskReads.get(parentSessionId);
    if (inFlight) return inFlight;

    const read = this.readTasksByParentSessionDurable(parentSessionId);
    this.durableTaskReads.set(parentSessionId, read);
    try {
      return await read;
    } finally {
      if (this.durableTaskReads.get(parentSessionId) === read) {
        this.durableTaskReads.delete(parentSessionId);
      }
    }
  }

  private async readTasksByParentSessionDurable(parentSessionId: string): Promise<SubAgentTask[]> {
    const liveTasks = this.getTasksByParentSession(parentSessionId);
    const persistence = await this.loadPersistence().catch(() => undefined);
    if (!persistence) return liveTasks;

    const rows = await persistence
      .getSubAgentTasksByParentSession(parentSessionId)
      .catch(() => [] as SubAgentTaskDB[]);
    const merged = new Map<string, SubAgentTask>();
    const liveTaskIds = new Set(liveTasks.map((task) => task.id));
    for (const row of rows) {
      let restored = taskFromDatabase(row);
      if (
        !liveTaskIds.has(restored.id) &&
        (restored.status === 'pending' || restored.status === 'running')
      ) {
        restored.status = 'error';
        restored.error = 'Sub-agent run was interrupted by an application restart.';
        restored.completedAt = new Date().toISOString();
        await persistence.upsertSubAgentTask(taskToDatabase(restored));
      }
      merged.set(restored.id, restored);
    }
    for (const task of liveTasks) merged.set(task.id, { ...task });
    return [...merged.values()].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt)
    );
  }

  getActiveTasks(): SubAgentTask[] {
    return [...this.tasks.values()].filter((task) => task.status === 'running');
  }

  // ── Team coordination (fan-out / fan-in / synthesize) ─────────────────

  /**
   * Spawn multiple sub-agents in parallel, one per subtask.
   * Returns a TeamResult with all subtask IDs; each sub-agent runs
   * independently with its own context.
   */
  async fanOut(request: TeamFanOutRequest): Promise<TeamResult> {
    const { subtasks } = request;
    if (!subtasks || subtasks.length === 0) {
      throw new Error('fanOut requires at least one subtask.');
    }
    if (subtasks.length > 5) {
      throw new Error('fanOut supports at most 5 subtasks.');
    }

    const budget = this.createTeamBudget(request.budget, subtasks.length);

    const teamId = request.teamId ?? `team-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const startedAt = new Date().toISOString();

    const previousParent = this.currentParentSessionId;
    if (request.parentSessionId) {
      this.currentParentSessionId = request.parentSessionId;
    }

    const team: TeamResult = {
      teamId,
      status: 'running',
      subtasks: [],
      startedAt,
      ...(budget ? { budget } : {}),
    };
    this.teams.set(teamId, team);

    const runners = await (async () => {
      try {
        // Create all tasks up-front so we have their IDs before they run.
        const created: Array<{ task: SubAgentTask; subtask: (typeof subtasks)[number] }> = [];
        for (const sub of subtasks) {
          const task = await this.createTaskDurable(
            sub.role ?? 'worker',
            sub.label,
            sub.prompt,
            undefined,
            sub.projectContext,
            request.parentSessionId
          );
          team.subtasks.push({
            subtaskLabel: sub.label,
            taskId: task.id,
            status: 'pending',
          });
          created.push({ task, subtask: sub });
        }

        // Fire all tasks in parallel (they queue internally via acquireSlot).
        return created.map(({ task }) =>
          this.startTask(task.id)
            .then((completed) => ({ taskId: task.id, completed }))
            .catch((err: unknown) => ({
              taskId: task.id,
              completed: {
                ...task,
                status: 'error' as SubAgentStatus,
                error: err instanceof Error ? err.message : String(err),
              },
            }))
        );
      } finally {
        this.currentParentSessionId = previousParent;
      }
    })();

    if (request.waitForAll !== false) {
      // Default: wait for all and merge results into the team.
      await this.mergeResults(teamId, runners);
    } else {
      // Fire-and-forget: results merge in the background.
      void this.mergeResults(teamId, runners);
    }

    return team;
  }

  /**
   * Wait for every sub-agent in a team to finish and return the aggregated
   * TeamResult with all subtask outcomes.
   */
  async fanIn(teamId: string): Promise<TeamResult> {
    const team = this.teams.get(teamId);
    if (!team) throw new Error(`Team "${teamId}" not found.`);

    // If already complete / errored, return immediately.
    if (team.status === 'complete' || team.status === 'error' || team.status === 'cancelled') {
      return team;
    }

    // Wait for all running subtasks to reach a terminal state.
    const pending = team.subtasks.filter((s) => s.status === 'pending' || s.status === 'running');
    await Promise.all(
      pending.map((s) => {
        const task = this.tasks.get(s.taskId);
        if (!task) return Promise.resolve();
        return this.waitForTask(task.id);
      })
    );

    // Re-read live task data after waiting so we pick up the latest results.
    return this.getTeamStatus(teamId) ?? team;
  }

  /**
   * Generate a synthesis prompt from all completed subtask results and
   * return it.  The caller (main agent) can feed this prompt into its own
   * context to produce a final combined answer.
   */
  synthesize(teamId: string): string {
    const team = this.teams.get(teamId);
    if (!team) throw new Error(`Team "${teamId}" not found.`);

    const parts: string[] = [
      'You are the coordinator of a multi-agent team.',
      'Below are the results from each sub-agent. Synthesize them into a single,',
      'coherent response. Resolve contradictions, merge overlapping findings,',
      'and highlight any unresolved items.\n',
    ];

    for (const sub of team.subtasks) {
      const task = this.tasks.get(sub.taskId);
      const result = task?.result ?? sub.result;
      const error = task?.error ?? sub.error;
      parts.push(`--- Subtask: ${sub.subtaskLabel} [${sub.status}] ---`);
      if (result) {
        parts.push(result);
      } else if (error) {
        parts.push(`ERROR: ${error}`);
      } else {
        parts.push('(no result)');
      }
      parts.push('');
    }

    const prompt = parts.join('\n');
    team.synthesized = prompt;
    return prompt;
  }

  /** Return a snapshot of a team's current status. */
  getTeamStatus(teamId: string): TeamResult | undefined {
    const team = this.teams.get(teamId);
    if (!team) return undefined;
    // Refresh individual subtask statuses from live task data.
    for (const sub of team.subtasks) {
      const task = this.tasks.get(sub.taskId);
      if (task) {
        sub.status = task.status;
        if (task.result) sub.result = task.result;
        if (task.error) sub.error = task.error;
        if (task.startedAt) sub.startedAt = task.startedAt;
        if (task.completedAt) sub.completedAt = task.completedAt;
      }
    }
    this.refreshTeamBudgetElapsed(team);
    team.status = this.resolveTeamStatus(team);
    return {
      ...team,
      ...(team.budget ? { budget: { ...team.budget } } : {}),
      subtasks: team.subtasks.map((s) => ({ ...s })),
    };
  }

  /** List all tracked teams. */
  getAllTeams(): TeamResult[] {
    return [...this.teams.keys()].map((id) => this.getTeamStatus(id)!);
  }

  // ── Private helpers ───────────────────────────────────────────────────

  private async ensureChildSession(task: SubAgentTask): Promise<void> {
    const persistence = await this.loadPersistence().catch(() => undefined);
    if (!persistence || !task.childSessionId) return;
    const existing = persistence.getSessionById
      ? await persistence.getSessionById(task.childSessionId).catch(() => undefined)
      : undefined;
    if (existing) return;
    const directParentSessionId = task.parentTaskId
      ? (this.tasks.get(task.parentTaskId)?.childSessionId ?? subAgentSessionId(task.parentTaskId))
      : task.parentSessionId;
    const directParent =
      persistence.getSessionById && directParentSessionId
        ? await persistence.getSessionById(directParentSessionId).catch(() => undefined)
        : undefined;
    const workspaceRoot = task.projectContext ?? directParent?.workspace_root ?? null;
    await persistence.createSession({
      id: task.childSessionId,
      title: task.description || 'Sub-agent task',
      description: task.prompt,
      mode: 'agent',
      project_id: directParent?.project_id ?? null,
      workspace_root: workspaceRoot,
      workspace_kind: workspaceRoot ? 'project' : 'projectless',
      session_kind: 'subagent',
      parent_session_id: directParentSessionId ?? null,
    });
  }

  private async persistTask(task: SubAgentTask, strict = false): Promise<void> {
    const persistence = strict
      ? await this.loadPersistence()
      : await this.loadPersistence().catch(() => undefined);
    if (!persistence) return;
    const pending = persistence.upsertSubAgentTask(taskToDatabase(task));
    if (strict) {
      await pending;
    } else {
      await pending.catch(() => undefined);
    }
  }

  private async cancelTasks(tasks: SubAgentTask[]): Promise<SubAgentCancellationResult> {
    const ordered = [...tasks].sort((left, right) => right.depth - left.depth);
    const cancellable = ordered.filter(
      (task) => task.status === 'pending' || task.status === 'running'
    );
    const running = cancellable.filter((task) => task.status === 'running');
    const completedAt = new Date().toISOString();

    for (const task of cancellable) {
      this.cancelledTaskIds.add(task.id);
      task.status = 'cancelled';
      task.error = 'Cancelled';
      task.completedAt = completedAt;
      if (task.childSessionId) this.approvalPresentationOwners.delete(task.childSessionId);
    }

    const cancellationFailures: string[] = [];
    if (running.length > 0) {
      try {
        const bridge = await this.loadAgentBridge();
        const results = await Promise.allSettled(
          running.map((task) => bridge.cancelSubAgentRun(subAgentSessionId(task.id)))
        );
        results.forEach((result, index) => {
          const value =
            result.status === 'fulfilled' && result.value && typeof result.value === 'object'
              ? (result.value as { ok?: boolean })
              : undefined;
          if (result.status === 'rejected' || value?.ok === false) {
            const task = running[index];
            task.status = 'error';
            task.error = 'Cancellation could not reach the active sub-agent kernel.';
            cancellationFailures.push(task.id);
          }
        });
      } catch {
        for (const task of running) {
          task.status = 'error';
          task.error = 'Cancellation could not reach the active sub-agent kernel.';
          cancellationFailures.push(task.id);
        }
      }
    }

    const persistenceResults = await Promise.allSettled(
      cancellable.map(async (task) => {
        task.childSessionId ??= subAgentSessionId(task.id);
        await this.ensureChildSession(task);
        await this.persistTask(task, true);
      })
    );
    for (const task of cancellable) {
      this.emit(task.status === 'cancelled' ? 'cancelled' : 'error', task);
    }
    const persistenceFailures = persistenceResults.flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            `${cancellable[index].id}: ${
              result.reason instanceof Error ? result.reason.message : String(result.reason)
            }`,
          ]
        : []
    );
    if (persistenceFailures.length > 0 || cancellationFailures.length > 0) {
      throw new Error(
        [
          persistenceFailures.length > 0
            ? `Cancellation state was not persisted for ${persistenceFailures.join(', ')}`
            : '',
          cancellationFailures.length > 0
            ? `${cancellationFailures.length} active sub-agent run(s) rejected cancellation`
            : '',
        ]
          .filter(Boolean)
          .join('; ')
      );
    }

    return {
      matched: ordered.length,
      cancelledTasks: cancellable.length,
      runningCancelled: running.length,
    };
  }

  /** Merge resolved task results back into the team's subtask entries. */
  private async mergeResults(
    teamId: string,
    runners: Array<Promise<{ taskId: string; completed: SubAgentTask }>>
  ): Promise<void> {
    const team = this.teams.get(teamId);
    if (!team) return;

    const outcomesPromise = Promise.all(runners);
    let outcomes: Array<{ taskId: string; completed: SubAgentTask }>;
    if (team.budget?.maxElapsedMs !== undefined) {
      const remainingMs = Math.max(0, team.budget.maxElapsedMs - this.teamElapsedMs(team));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        outcomesPromise.then((value) => ({ type: 'complete' as const, value })),
        new Promise<{ type: 'budgetExceeded' }>((resolve) => {
          timer = setTimeout(() => resolve({ type: 'budgetExceeded' }), remainingMs);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (outcome.type === 'budgetExceeded') {
        await this.failElapsedBudget(team);
        void outcomesPromise.catch(() => undefined);
        return;
      }
      outcomes = outcome.value;
    } else {
      outcomes = await outcomesPromise;
    }
    for (const { taskId, completed } of outcomes) {
      const entry = team.subtasks.find((s) => s.taskId === taskId);
      if (entry) {
        entry.status = completed.status;
        entry.result = completed.result;
        entry.error = completed.error;
        entry.startedAt = completed.startedAt;
        entry.completedAt = completed.completedAt;
      }
    }

    team.status = this.resolveTeamStatus(team);
    team.completedAt = new Date().toISOString();
    this.refreshTeamBudgetElapsed(team);
  }

  /** Derive the team-level status from individual subtask statuses. */
  private resolveTeamStatus(team: TeamResult): TeamStatus {
    if (team.budget?.exceeded) return 'error';
    const statuses = team.subtasks.map((s) => s.status);
    if (statuses.every((s) => s === 'complete')) return 'complete';
    if (statuses.every((s) => s === 'cancelled')) return 'cancelled';
    if (statuses.some((s) => s === 'running' || s === 'pending')) return 'running';
    if (statuses.some((s) => s === 'complete')) return 'partial';
    return 'error';
  }

  private createTeamBudget(
    budget: TeamRunBudget | undefined,
    childCount: number
  ): TeamRunBudgetUsage | undefined {
    if (!budget) return undefined;
    if (
      budget.maxChildren !== undefined &&
      (!Number.isSafeInteger(budget.maxChildren) || budget.maxChildren <= 0)
    ) {
      throw new Error('Delegation budget maxChildren must be a positive integer.');
    }
    if (
      budget.maxElapsedMs !== undefined &&
      (!Number.isSafeInteger(budget.maxElapsedMs) || budget.maxElapsedMs <= 0)
    ) {
      throw new Error('Delegation budget maxElapsedMs must be a positive integer.');
    }
    if (budget.maxChildren !== undefined && childCount > budget.maxChildren) {
      throw new Error(
        `Delegation budget exceeded: ${childCount} children requested, limit is ${budget.maxChildren}.`
      );
    }
    return {
      ...budget,
      childCount,
      elapsedMs: 0,
    };
  }

  private teamElapsedMs(team: TeamResult): number {
    const startedAtMs = Date.parse(team.startedAt);
    const endedAtMs = team.completedAt ? Date.parse(team.completedAt) : Date.now();
    return Math.max(0, endedAtMs - startedAtMs);
  }

  private refreshTeamBudgetElapsed(team: TeamResult): void {
    if (!team.budget) return;
    team.budget.elapsedMs = Math.max(team.budget.elapsedMs, this.teamElapsedMs(team));
  }

  private async failElapsedBudget(team: TeamResult): Promise<void> {
    const maxElapsedMs = team.budget?.maxElapsedMs;
    if (!team.budget || maxElapsedMs === undefined) return;

    team.budget.exceeded = 'maxElapsedMs';
    team.budget.elapsedMs = Math.max(maxElapsedMs, this.teamElapsedMs(team));
    team.status = 'error';
    team.error = `Delegation budget exceeded: elapsed time exceeded the ${maxElapsedMs}ms limit.`;

    const tasks = team.subtasks
      .map((subtask) => this.tasks.get(subtask.taskId))
      .filter((task): task is SubAgentTask => task !== undefined);
    try {
      await this.cancelTasks(tasks);
    } catch (error) {
      team.error = `${team.error} Cancellation failed: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }

    for (const subtask of team.subtasks) {
      const task = this.tasks.get(subtask.taskId);
      if (!task) continue;
      subtask.status = task.status;
      subtask.error = task.error;
      subtask.startedAt = task.startedAt;
      subtask.completedAt = task.completedAt;
    }
    team.completedAt = new Date().toISOString();
    team.budget.elapsedMs = Math.max(maxElapsedMs, this.teamElapsedMs(team));
  }

  /** Return a promise that resolves when a task reaches a terminal state. */
  private waitForTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return Promise.resolve();
    const terminal: SubAgentStatus[] = ['complete', 'error', 'cancelled', 'timeout'];
    if (terminal.includes(task.status)) return Promise.resolve();

    return new Promise<void>((resolve) => {
      const unsub = this.subscribe((event) => {
        if (event.task.id === taskId && terminal.includes(event.task.status)) {
          unsub();
          resolve();
        }
      });
    });
  }

  /** Reviewer tasks get a critical-review framing; workers run their prompt as-is. */
  private composePrompt(task: SubAgentTask): string {
    if (task.role === 'reviewer') {
      return [
        'You are a reviewer sub-agent. Critically review the material below.',
        'Report concrete correctness issues, risks, and specific fixes. Be terse.',
        '',
        task.prompt,
      ].join('\n');
    }
    return task.prompt;
  }

  private async acquireSlot(): Promise<void> {
    if (this.active < this.config.maxConcurrentWorkers) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) {
      // Hand the slot straight to the next waiter; `active` stays unchanged.
      next();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}

function taskToDatabase(task: SubAgentTask): SubAgentTaskDB {
  return {
    id: task.id,
    role: task.role,
    description: task.description,
    prompt: task.prompt,
    status: task.status,
    result: task.result ?? null,
    error: task.error ?? null,
    parent_task_id: task.parentTaskId ?? null,
    parent_session_id: task.parentSessionId ?? null,
    child_session_id: task.childSessionId ?? subAgentSessionId(task.id),
    project_context: task.projectContext ?? null,
    depth: task.depth,
    created_at: task.createdAt,
    started_at: task.startedAt ?? null,
    completed_at: task.completedAt ?? null,
  };
}

function taskFromDatabase(row: SubAgentTaskDB): SubAgentTask {
  return {
    id: row.id,
    role: row.role,
    description: row.description,
    prompt: row.prompt,
    status: row.status,
    result: row.result ?? undefined,
    error: row.error ?? undefined,
    parentTaskId: row.parent_task_id ?? undefined,
    parentSessionId: row.parent_session_id ?? undefined,
    childSessionId: row.child_session_id,
    projectContext: row.project_context ?? undefined,
    depth: row.depth,
    createdAt: row.created_at,
    startedAt: row.started_at ?? undefined,
    completedAt: row.completed_at ?? undefined,
  };
}

export const subAgentCoordinator = new SubAgentCoordinator();
