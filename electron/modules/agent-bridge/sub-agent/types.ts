export type SubAgentRole = 'coordinator' | 'worker' | 'reviewer' | 'browser';

export type SubAgentStatus =
  | 'pending'
  | 'running'
  | 'idle'
  | 'paused_for_user'
  | 'complete'
  | 'error'
  | 'cancelled'
  | 'timeout';

export interface SubAgentTask {
  id: string;
  role: SubAgentRole;
  description: string;
  prompt: string;
  status: SubAgentStatus;
  result?: string;
  error?: string;
  parentTaskId?: string;
  parentSessionId?: string;
  childSessionId?: string;
  projectContext?: string;
  /** 0 for a top-level task; parent.depth + 1 for nested tasks. */
  depth: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

export type SubAgentEventType =
  'created' | 'started' | 'complete' | 'error' | 'cancelled' | 'timeout';

export interface SubAgentTaskEvent {
  type: SubAgentEventType;
  task: SubAgentTask;
}

export interface SubAgentConfig {
  /** Maximum sub-agent runs executing concurrently; extra tasks queue. */
  maxConcurrentWorkers: number;
  /** Per-task wall-clock budget in milliseconds before the run is cancelled. */
  timeout: number;
  /** Hard cap on nesting depth to stop runaway recursive delegation. */
  maxDepth: number;
}

export const DEFAULT_SUB_AGENT_CONFIG: SubAgentConfig = {
  maxConcurrentWorkers: 3,
  timeout: 60000,
  maxDepth: 2,
};

// ── Team (fan-out / fan-in) types ────────────────────────────────────────

/** A focused subtask handed to one sub-agent inside a fan-out. */
export interface TeamSubtask {
  /** Short label for this subtask (e.g. "review auth module"). */
  label: string;
  /** The full prompt to send to the sub-agent. */
  prompt: string;
  /** Optional role override; defaults to 'worker'. */
  role?: SubAgentRole;
  /** Optional project context root for the sub-agent. */
  projectContext?: string;
}

/** The status of an entire team (fan-out) operation. */
export type TeamStatus = 'pending' | 'running' | 'complete' | 'partial' | 'error' | 'cancelled';

/** Optional hard limits for one fan-out run. */
export interface TeamRunBudget {
  /** Maximum number of direct child runs admitted by this fan-out. */
  maxChildren?: number;
  /** Total wall-clock budget for the fan-out, including child setup and execution. */
  maxElapsedMs?: number;
}

/** Observable budget usage returned with the team result. */
export interface TeamRunBudgetUsage extends TeamRunBudget {
  childCount: number;
  elapsedMs: number;
  exceeded?: 'maxChildren' | 'maxElapsedMs';
}

/** Result from a single sub-agent within a team. */
export interface SubtaskResult {
  subtaskLabel: string;
  taskId: string;
  status: SubAgentStatus;
  result?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

/** Aggregated result returned by fanIn. */
export interface TeamResult {
  /** Correlation ID for this fan-out batch. */
  teamId: string;
  status: TeamStatus;
  subtasks: SubtaskResult[];
  /** Present when the caller supplied a run budget. */
  budget?: TeamRunBudgetUsage;
  /** Team-level failure reason, including fail-closed budget termination. */
  error?: string;
  synthesized?: string;
  startedAt: string;
  completedAt?: string;
}

/** Configuration for a fan-out request from the renderer. */
export interface TeamFanOutRequest {
  /** Correlation / parent task ID for this team. If omitted one is generated. */
  teamId?: string;
  /** The subtasks to run in parallel (2-5). */
  subtasks: TeamSubtask[];
  /** Optional parent session ID for run-event routing. */
  parentSessionId?: string;
  /** Optional hard limits for this fan-out run. */
  budget?: TeamRunBudget;
  /** If true, wait for all sub-agents and synthesize before returning. */
  waitForAll?: boolean;
}
