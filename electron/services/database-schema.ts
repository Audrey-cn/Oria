/**
 * SQLite schema creation & migration helpers.
 *
 * These are pure functions that accept an {@link SQLiteDatabase} handle and
 * apply the latest DDL / migration state.  The file-backend has no use for
 * this module, so keeping it separate trims the main service file and avoids
 * pulling SQLite concerns into in-memory paths.
 */

import type { SQLiteDatabase } from './database-types';
import { getSchemaVersion, MIGRATIONS } from './database-migrations';

interface MigrationDatabase extends SQLiteDatabase {
  transaction(body: () => void): { immediate(): void };
}

function applySchemaMigrations(db: MigrationDatabase): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT, applied_at TEXT NOT NULL
      )
    `);
    const columns = db.prepare('PRAGMA table_info(schema_migrations)').all() as { name: string }[];
    if (!columns.some(({ name }) => name === 'description')) {
      db.exec('ALTER TABLE schema_migrations ADD COLUMN description TEXT');
    }
  }).immediate();

  const currentVersion = getSchemaVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue;
    db.transaction(() => {
      // A second connection may have applied this migration while we waited for its write lock.
      if (migration.version <= getSchemaVersion(db)) return;
      migration.up(db);
      db.prepare(
        'INSERT INTO schema_migrations (version, name, description, applied_at) VALUES (?, ?, ?, ?)'
      ).run(
        migration.version,
        migration.name,
        migration.description ?? null,
        new Date().toISOString()
      );
    }).immediate();
  }
}

// ---------------------------------------------------------------------------
// Schema bootstrap (CREATE TABLE / INDEX)
// ---------------------------------------------------------------------------

export function initializeSchema(db: SQLiteDatabase): void {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      updated_at TEXT NOT NULL,
      mode TEXT DEFAULT 'auto',
      project_id TEXT,
      workspace_root TEXT,
      workspace_kind TEXT DEFAULT 'projectless',
      worktree_binding_id TEXT,
      session_kind TEXT DEFAULT 'root',
      parent_session_id TEXT,
      archived_at TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      tool_call TEXT,
      plan_steps TEXT,
      source TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id);

    CREATE TABLE IF NOT EXISTS subagent_tasks (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      description TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      error TEXT,
      parent_task_id TEXT,
      parent_session_id TEXT,
      child_session_id TEXT NOT NULL UNIQUE,
      project_context TEXT,
      depth INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (child_session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_subagent_tasks_parent_session
      ON subagent_tasks(parent_session_id, created_at);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_opened_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at DESC);

    CREATE TABLE IF NOT EXISTS context_summaries (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      range_start_message_id TEXT NOT NULL,
      range_end_message_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      decisions_json TEXT,
      todos_json TEXT,
      files_json TEXT,
      open_questions_json TEXT,
      tokens_before INTEGER,
      tokens_after INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_context_summaries_session_created
      ON context_summaries(session_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS tool_digests (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      run_id TEXT,
      step_id TEXT,
      tool_name TEXT NOT NULL,
      status TEXT NOT NULL,
      input_json TEXT,
      raw_result TEXT,
      digest TEXT NOT NULL,
      tokens_before INTEGER,
      tokens_after INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tool_digests_session_created
      ON tool_digests(session_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS run_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      event_json TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_run_events_session_timestamp
      ON run_events(session_id, timestamp ASC);

    CREATE TABLE IF NOT EXISTS runtime_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      event_json TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_runtime_events_session_timestamp
      ON runtime_events(session_id, timestamp ASC);

    CREATE TABLE IF NOT EXISTS thread_todos (
      thread_id TEXT PRIMARY KEY,
      todos_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS thread_composer_state (
      thread_id TEXT PRIMARY KEY,
      draft_text TEXT NOT NULL DEFAULT '',
      attachment_paths_json TEXT NOT NULL DEFAULT '[]',
      kernel_id TEXT,
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (thread_id) REFERENCES sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS thread_turn_queue (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      content TEXT NOT NULL,
      attachment_paths_json TEXT NOT NULL DEFAULT '[]',
      kernel_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'dispatching')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (thread_id) REFERENCES sessions(id) ON DELETE CASCADE,
      UNIQUE (thread_id, position)
    );

    CREATE INDEX IF NOT EXISTS idx_thread_turn_queue_thread_position
      ON thread_turn_queue(thread_id, position);

    CREATE TABLE IF NOT EXISTS terminal_sessions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      cwd TEXT NOT NULL,
      shell TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plugin_execution_audit (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      status TEXT NOT NULL,
      session_id TEXT,
      runner TEXT,
      command TEXT,
      script_path TEXT,
      exit_code INTEGER,
      message TEXT,
      error TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_plugin_execution_audit_timestamp
      ON plugin_execution_audit(timestamp DESC);

    CREATE INDEX IF NOT EXISTS idx_plugin_execution_audit_plugin
      ON plugin_execution_audit(plugin_id, timestamp DESC);

    CREATE TABLE IF NOT EXISTS permission_grants (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK (scope IN ('once', 'session', 'always', 'unattended')),
      session_id TEXT,
      run_id TEXT,
      request_id TEXT,
      tool_call_id TEXT,
      project_id TEXT,
      workspace_root TEXT,
      surfaces_json TEXT NOT NULL,
      rule_key TEXT NOT NULL,
      targets_json TEXT NOT NULL,
      network_origins_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      expires_at TEXT,
      revoked_at TEXT,
      policy_version TEXT NOT NULL,
      policy_fingerprint TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_permission_grants_match
      ON permission_grants(scope, rule_key, revoked_at, expires_at);
    CREATE INDEX IF NOT EXISTS idx_permission_grants_unattended
      ON permission_grants(project_id, workspace_root, policy_version, policy_fingerprint);

    CREATE TABLE IF NOT EXISTS permission_decision_audit (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      surface TEXT NOT NULL,
      action TEXT NOT NULL,
      target_summary_json TEXT NOT NULL,
      run_mode TEXT NOT NULL,
      source TEXT NOT NULL,
      rule_id TEXT NOT NULL,
      risk TEXT NOT NULL,
      decision TEXT NOT NULL,
      decision_source TEXT NOT NULL,
      grant_id TEXT,
      reviewer_outcome_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_permission_decision_audit_request
      ON permission_decision_audit(request_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_permission_decision_audit_session
      ON permission_decision_audit(session_id, created_at DESC);
  `);

  // The initial Task 2 table did not persist one-shot request/tool bindings.
  // Keep pre-release databases safe on upgrade instead of silently widening a
  // restored `once` grant when those columns are absent.
  const permissionGrantColumns = new Set(
    (db.prepare('PRAGMA table_info(permission_grants)').all() as Array<{ name: string }>).map(
      (column) => column.name
    )
  );
  if (!permissionGrantColumns.has('request_id')) {
    db.exec('ALTER TABLE permission_grants ADD COLUMN request_id TEXT');
  }
  if (!permissionGrantColumns.has('tool_call_id')) {
    db.exec('ALTER TABLE permission_grants ADD COLUMN tool_call_id TEXT');
  }
  if (!permissionGrantColumns.has('run_id')) {
    db.exec('ALTER TABLE permission_grants ADD COLUMN run_id TEXT');
  }

  // --- versioned migrations ---
  applySchemaMigrations(db as MigrationDatabase);
  // This index must be created after migrations: existing v1-v5 databases do
  // not have the classification columns when the bootstrap DDL first runs.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sessions_kind_parent
      ON sessions(session_kind, parent_session_id);
  `);
  reconcileInterruptedRuntimeTurns(db);
  reconcileCompletedRuntimeEvents(db);
}

/**
 * A process restart means a journaled start without a terminal event can no
 * longer be live. Persist that transition so every consumer sees the same
 * interrupted terminal state instead of deriving a renderer-only fallback.
 */
export function reconcileInterruptedRuntimeTurns(db: SQLiteDatabase): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `
      INSERT OR IGNORE INTO runtime_events (id, session_id, event_json, timestamp, created_at)
      SELECT
        'runtime:startup-interrupted:' || starts.session_id || ':' || json_extract(starts.event_json, '$.turnId'),
        starts.session_id,
        json_object(
          'type', 'turn.completed',
          'turnId', json_extract(starts.event_json, '$.turnId'),
          'at', ?,
          'stopReason', 'interrupted'
        ),
        ?,
        ?
      FROM runtime_events AS starts
      WHERE json_valid(starts.event_json)
        AND json_extract(starts.event_json, '$.type') IN ('turn.start', 'turn.started')
        AND json_extract(starts.event_json, '$.turnId') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM runtime_events AS terminal
          WHERE terminal.session_id = starts.session_id
            AND json_valid(terminal.event_json)
            AND json_extract(terminal.event_json, '$.turnId') = json_extract(starts.event_json, '$.turnId')
            AND json_extract(terminal.event_json, '$.type') IN (
              'turn.completed', 'turn.failed', 'turn.error'
            )
        )
      GROUP BY starts.session_id, json_extract(starts.event_json, '$.turnId')
    `
    )
    .run(now, now, now) as { changes?: number };
  return result.changes ?? 0;
}

/**
 * The raw runtime journal is the authoritative turn lifecycle. Older builds
 * persisted renderer-facing events on a best-effort path, so a completed turn
 * can legitimately be missing its display terminal event. Repair that split
 * brain on every startup; the query is idempotent and only closes the exact
 * run identified by `turnId`.
 */
export function reconcileCompletedRuntimeEvents(db: SQLiteDatabase): void {
  db.exec(`
    INSERT OR IGNORE INTO run_events (id, session_id, event_json, timestamp, created_at)
    SELECT
      'event:recovered-runtime-terminal:' || runtime.id,
      runtime.session_id,
      json_object(
        'schemaVersion', 1,
        'sessionId', runtime.session_id,
        'id', 'recovered-runtime-terminal:' || runtime.id,
        'timestamp', COALESCE(json_extract(runtime.event_json, '$.at'), runtime.timestamp),
        'eventType', CASE
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('aborted', 'interrupted')
            THEN 'run:cancelled'
          ELSE 'run:complete'
        END,
        'runId', json_extract(runtime.event_json, '$.turnId'),
        'stepId', json_extract(runtime.event_json, '$.turnId') || ':recovered-terminal',
        'kind', CASE
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('error', 'tool_storm') THEN 'error'
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('aborted', 'interrupted') THEN 'cancelled'
          ELSE 'done'
        END,
        'title', CASE
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('error', 'tool_storm')
            THEN 'Agent execution failed'
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('aborted', 'interrupted')
            THEN 'Agent execution interrupted'
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('max_steps', 'max_tokens')
            THEN 'Partial response ready'
          ELSE 'Response ready'
        END,
        'detail', 'Recovered from the authoritative runtime journal.',
        'status', CASE
          WHEN json_extract(runtime.event_json, '$.stopReason') IN (
            'error', 'tool_storm', 'aborted', 'interrupted'
          ) THEN 'error'
          ELSE 'complete'
        END,
        'executionStatus', CASE
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('aborted', 'interrupted') THEN 'interrupted'
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('error', 'tool_storm') THEN 'failed'
          ELSE 'completed'
        END,
        'outcomeStatus', CASE
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('aborted', 'interrupted') THEN 'partial'
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('max_steps', 'max_tokens') THEN 'budget_limited'
          WHEN json_extract(runtime.event_json, '$.stopReason') IN ('error', 'tool_storm') THEN 'partial'
          ELSE 'not_evaluated'
        END
      ),
      COALESCE(json_extract(runtime.event_json, '$.at'), runtime.timestamp),
      runtime.created_at
    FROM runtime_events AS runtime
    WHERE json_valid(runtime.event_json)
      AND json_extract(runtime.event_json, '$.type') = 'turn.completed'
      AND typeof(json_extract(runtime.event_json, '$.turnId')) = 'text'
      AND EXISTS (
        SELECT 1
        FROM run_events AS started
        WHERE started.session_id = runtime.session_id
          AND json_valid(started.event_json)
          AND json_extract(started.event_json, '$.runId') = json_extract(runtime.event_json, '$.turnId')
          AND json_extract(started.event_json, '$.eventType') = 'run:start'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM run_events AS terminal
        WHERE terminal.session_id = runtime.session_id
          AND json_valid(terminal.event_json)
          AND json_extract(terminal.event_json, '$.runId') = json_extract(runtime.event_json, '$.turnId')
          AND (
            json_extract(terminal.event_json, '$.eventType') IN ('run:complete', 'run:cancelled')
            OR json_extract(terminal.event_json, '$.kind') IN ('done', 'error', 'cancelled')
          )
      );
  `);
}
