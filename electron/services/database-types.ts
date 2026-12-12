/**
 * Database type definitions.
 *
 * All row-shapes, backend discriminators, and the SQLite driver contract
 * live here so they can be shared across the service, file-backend, and
 * schema modules without circular imports.
 */

// ---------------------------------------------------------------------------
// Row types (one per database table)
// ---------------------------------------------------------------------------

export interface ChatMessageDB {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  tool_call?: string;
  plan_steps?: string;
  source?: string;
}

export interface ChatSessionDB {
  id: string;
  title: string;
  description: string;
  updated_at: string;
  mode: string;
  project_id?: string | null;
  workspace_root?: string | null;
  workspace_kind?: 'project' | 'projectless' | string | null;
  worktree_binding_id?: string | null;
  session_kind?: 'root' | 'subagent' | string | null;
  parent_session_id?: string | null;
  archived_at?: string | null;
  pinned?: number;
  goal_objective?: string | null;
  goal_status?:
    'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete' | null;
  goal_token_budget?: number | null;
  goal_tokens_used?: number;
  goal_time_used_seconds?: number;
  goal_created_at?: string | null;
  goal_updated_at?: string | null;
}

export interface ThreadComposerStateDB {
  thread_id: string;
  draft_text: string;
  attachment_paths_json: string;
  kernel_id?: string | null;
  revision: number;
  updated_at: string;
}

export interface ThreadTurnQueueDB {
  id: string;
  thread_id: string;
  position: number;
  content: string;
  attachment_paths_json: string;
  kernel_id?: string | null;
  status: 'queued' | 'dispatching';
  created_at: string;
  updated_at: string;
}

export interface SubAgentTaskDB {
  id: string;
  role: 'coordinator' | 'worker' | 'reviewer' | 'browser';
  description: string;
  prompt: string;
  status:
    | 'pending'
    | 'running'
    | 'idle'
    | 'paused_for_user'
    | 'complete'
    | 'error'
    | 'cancelled'
    | 'timeout';
  result?: string | null;
  error?: string | null;
  parent_task_id?: string | null;
  parent_session_id?: string | null;
  child_session_id: string;
  project_context?: string | null;
  depth: number;
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface ProjectDB {
  id: string;
  name: string;
  root_path: string;
  description: string;
  created_at: string;
  updated_at: string;
  last_opened_at?: string | null;
}

export interface ContextSummaryDB {
  id: string;
  session_id: string;
  range_start_message_id: string;
  range_end_message_id: string;
  summary: string;
  decisions_json?: string | null;
  todos_json?: string | null;
  files_json?: string | null;
  open_questions_json?: string | null;
  tokens_before?: number | null;
  tokens_after?: number | null;
  created_at: string;
}

export interface ToolDigestDB {
  id: string;
  session_id: string;
  run_id?: string | null;
  step_id?: string | null;
  tool_name: string;
  status: 'complete' | 'error';
  input_json?: string | null;
  raw_result?: string | null;
  digest: string;
  tokens_before?: number | null;
  tokens_after?: number | null;
  created_at: string;
}

export interface RunEventDB {
  id: string;
  session_id: string;
  event_json: string;
  timestamp: string;
  created_at: string;
}

export interface ThreadTodoDB {
  thread_id: string;
  todos_json: string;
  updated_at: string;
}

export interface TerminalSessionDB {
  id: string;
  task_session_id?: string;
  workspace_root?: string;
  name: string;
  cwd: string;
  shell: string;
  created_at: string;
}

export interface PluginExecutionAuditDB {
  id: string;
  timestamp: string;
  plugin_id: string;
  tool_name: string;
  status: 'attempt' | 'approved' | 'rejected' | 'completed' | 'error';
  session_id?: string | null;
  runner?: 'script' | 'command' | null;
  command?: string | null;
  script_path?: string | null;
  exit_code?: number | null;
  message?: string | null;
  error?: string | null;
}

export interface PermissionGrantDB {
  id: string;
  scope: 'once' | 'session' | 'always' | 'unattended';
  session_id?: string;
  run_id?: string;
  request_id?: string;
  tool_call_id?: string;
  project_id?: string;
  workspace_root?: string;
  surfaces_json: string;
  rule_key: string;
  targets_json: string;
  network_origins_json: string;
  created_by: string;
  granted_at: string;
  expires_at?: string;
  revoked_at?: string;
  policy_version: string;
  policy_fingerprint: string;
}

export interface PermissionDecisionAuditDB {
  id: string;
  request_id: string;
  session_id: string;
  run_id: string;
  tool_call_id: string;
  surface: string;
  action: string;
  target_summary_json: string;
  run_mode: string;
  source: string;
  rule_id: string;
  risk: string;
  decision: string;
  decision_source: string;
  grant_id?: string;
  reviewer_outcome_json?: string;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Backend & driver types
// ---------------------------------------------------------------------------

export type DatabaseBackend = 'sqlite' | 'file';

export interface SQLiteStatement {
  all: (...params: unknown[]) => unknown[];
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => unknown;
}

export interface SQLiteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SQLiteStatement;
  close: () => void;
}

export type SQLiteDatabaseConstructor = new (dbPath: string) => SQLiteDatabase;

// ---------------------------------------------------------------------------
// File-store serialisation shape
// ---------------------------------------------------------------------------

export interface DatabaseFileStore {
  sessions: ChatSessionDB[];
  subAgentTasks?: SubAgentTaskDB[];
  messages: ChatMessageDB[];
  projects: ProjectDB[];
  contextSummaries?: ContextSummaryDB[];
  toolDigests?: ToolDigestDB[];
  runEvents?: RunEventDB[];
  runtimeEvents?: RunEventDB[];
  terminalSessions?: TerminalSessionDB[];
  pluginExecutionAudit?: PluginExecutionAuditDB[];
  permissionGrants?: PermissionGrantDB[];
  permissionDecisionAudit?: PermissionDecisionAuditDB[];
  threadTodos?: ThreadTodoDB[];
  threadComposerStates?: ThreadComposerStateDB[];
  threadTurnQueue?: ThreadTurnQueueDB[];
}
