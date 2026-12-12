/**
 * Versioned schema migration system.
 *
 * Each migration has a monotonically increasing `version` number and an `up`
 * function.  On startup the runner compares the max applied version stored in
 * `schema_migrations` with the registered list and applies only the pending
 * ones inside a transaction.
 *
 * To add a new migration, append an entry to the `MIGRATIONS` array with the
 * next version number.  Never reorder or remove existing entries.
 *
 * The `schema_migrations` table tracks applied versions:
 *   - `version`      INTEGER PRIMARY KEY
 *   - `name`         TEXT NOT NULL  (short identifier)
 *   - `description`  TEXT           (optional longer description)
 *   - `applied_at`   TEXT NOT NULL  (ISO-8601 timestamp)
 */

import type { SQLiteDatabase } from './database-types';

export interface SchemaMigration {
  version: number;
  name: string;
  description?: string;
  up: (db: SQLiteDatabase) => void;
}

// ---------------------------------------------------------------------------
// Migration registry — append-only
// ---------------------------------------------------------------------------

export const MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    name: 'session-workspace-columns',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      if (!columns.has('project_id')) db.exec('ALTER TABLE sessions ADD COLUMN project_id TEXT');
      if (!columns.has('workspace_root'))
        db.exec('ALTER TABLE sessions ADD COLUMN workspace_root TEXT');
      if (!columns.has('workspace_kind'))
        db.exec("ALTER TABLE sessions ADD COLUMN workspace_kind TEXT DEFAULT 'projectless'");
      db.exec(`
        UPDATE sessions SET workspace_kind = 'projectless'
        WHERE workspace_kind IS NULL OR workspace_kind = '';
        CREATE INDEX IF NOT EXISTS idx_sessions_project_id ON sessions(project_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_workspace_kind ON sessions(workspace_kind);
      `);
    },
  },
  {
    version: 2,
    name: 'session-archive-columns',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      if (!columns.has('archived_at')) db.exec('ALTER TABLE sessions ADD COLUMN archived_at TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_archived_at ON sessions(archived_at)');
    },
  },
  {
    version: 3,
    name: 'session-goal-columns',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      const additions: Array<[string, string]> = [
        ['goal_objective', 'TEXT'],
        ['goal_status', 'TEXT'],
        ['goal_token_budget', 'INTEGER'],
        ['goal_tokens_used', 'INTEGER NOT NULL DEFAULT 0'],
        ['goal_time_used_seconds', 'REAL NOT NULL DEFAULT 0'],
        ['goal_created_at', 'TEXT'],
        ['goal_updated_at', 'TEXT'],
      ];
      for (const [colName, colType] of additions) {
        if (!columns.has(colName)) db.exec(`ALTER TABLE sessions ADD COLUMN ${colName} ${colType}`);
      }
    },
  },
  {
    version: 4,
    name: 'review-tables',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS review_sessions (
          id TEXT PRIMARY KEY,
          title TEXT,
          scope_description TEXT,
          model_id TEXT,
          status TEXT DEFAULT 'running',
          total_findings INTEGER DEFAULT 0,
          fixed_findings INTEGER DEFAULT 0,
          created_at TEXT NOT NULL,
          completed_at TEXT
        );
        CREATE TABLE IF NOT EXISTS review_findings (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          file_path TEXT NOT NULL,
          line_start INTEGER,
          line_end INTEGER,
          severity TEXT NOT NULL,
          checker TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          suggestion TEXT,
          status TEXT DEFAULT 'open',
          fixed_at TEXT,
          confidence TEXT,
          FOREIGN KEY (session_id) REFERENCES review_sessions(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_review_findings_session ON review_findings(session_id);
        CREATE INDEX IF NOT EXISTS idx_review_findings_status ON review_findings(status);
        CREATE INDEX IF NOT EXISTS idx_review_sessions_created ON review_sessions(created_at DESC);
      `);
    },
  },
  {
    version: 5,
    name: 'message-source-column',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      if (!columns.has('source')) db.exec('ALTER TABLE messages ADD COLUMN source TEXT');
    },
  },
  {
    version: 6,
    name: 'session-kind-and-subagent-tasks',
    description: 'Classify child execution sessions and persist their parent-scoped lifecycle.',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map(
          (column) => column.name
        )
      );
      if (!columns.has('session_kind'))
        db.exec("ALTER TABLE sessions ADD COLUMN session_kind TEXT DEFAULT 'root'");
      if (!columns.has('parent_session_id'))
        db.exec('ALTER TABLE sessions ADD COLUMN parent_session_id TEXT');

      db.exec(`
        UPDATE sessions
        SET session_kind = CASE
          WHEN id LIKE 'subagent-%' THEN 'subagent'
          ELSE 'root'
        END
        WHERE session_kind IS NULL OR session_kind = '' OR id LIKE 'subagent-%';

        UPDATE sessions AS child
        SET parent_session_id = (
          SELECT events.session_id
          FROM run_events AS events
          WHERE events.session_id <> child.id
            AND events.event_json LIKE '%"runId":"' || child.id || '"%'
          ORDER BY events.timestamp ASC
          LIMIT 1
        )
        WHERE child.session_kind = 'subagent'
          AND child.parent_session_id IS NULL;

        CREATE INDEX IF NOT EXISTS idx_sessions_kind_parent
          ON sessions(session_kind, parent_session_id);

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

        INSERT OR IGNORE INTO subagent_tasks (
          id, role, description, prompt, status, result, error,
          parent_task_id, parent_session_id, child_session_id, project_context,
          depth, created_at, started_at, completed_at
        )
        SELECT
          substr(child.id, length('subagent-') + 1),
          'worker',
          COALESCE(
            NULLIF(child.title, ''),
            NULLIF((
              SELECT replace(json_extract(events.event_json, '$.title'), 'Sub-agent: ', '')
              FROM run_events AS events
              WHERE events.session_id = child.parent_session_id
                AND json_valid(events.event_json)
                AND json_extract(events.event_json, '$.runId') = child.id
              ORDER BY events.timestamp ASC
              LIMIT 1
            ), ''),
            'Recovered sub-agent'
          ),
          COALESCE((
            SELECT content FROM messages
            WHERE session_id = child.id AND role = 'user'
            ORDER BY timestamp ASC LIMIT 1
          ), ''),
          CASE
            WHEN EXISTS (
              SELECT 1 FROM run_events
              WHERE session_id = child.id AND event_json LIKE '%"status":"error"%'
            ) THEN 'error'
            WHEN EXISTS (
              SELECT 1 FROM messages WHERE session_id = child.id AND role = 'assistant'
            ) THEN 'complete'
            ELSE 'error'
          END,
          (SELECT content FROM messages
           WHERE session_id = child.id AND role = 'assistant'
           ORDER BY timestamp DESC LIMIT 1),
          CASE
            WHEN NOT EXISTS (
              SELECT 1 FROM messages WHERE session_id = child.id AND role = 'assistant'
            ) THEN 'Sub-agent run ended before producing a result.'
            ELSE NULL
          END,
          NULL,
          child.parent_session_id,
          child.id,
          child.workspace_root,
          0,
          child.updated_at,
          child.updated_at,
          child.updated_at
        FROM sessions AS child
        WHERE child.session_kind = 'subagent'
          AND child.parent_session_id IS NOT NULL;
      `);
    },
  },
  {
    version: 7,
    name: 'recover-orphan-subagent-links',
    description:
      'Recover legacy child sessions whose coordinator lifecycle event was not persisted.',
    up(db) {
      db.exec(`
        UPDATE sessions AS child
        SET parent_session_id = (
          SELECT events.session_id
          FROM run_events AS events
          WHERE events.session_id <> child.id
            AND json_valid(events.event_json)
            AND json_extract(events.event_json, '$.toolName') IN ('runSubagent', 'runSubagentTeam')
            AND json_extract(events.event_json, '$.input.prompt') = (
              SELECT content
              FROM messages
              WHERE session_id = child.id AND role = 'user'
              ORDER BY timestamp ASC
              LIMIT 1
            )
          ORDER BY events.timestamp ASC
          LIMIT 1
        )
        WHERE child.session_kind = 'subagent'
          AND child.parent_session_id IS NULL;

        INSERT OR IGNORE INTO subagent_tasks (
          id, role, description, prompt, status, result, error,
          parent_task_id, parent_session_id, child_session_id, project_context,
          depth, created_at, started_at, completed_at
        )
        SELECT
          substr(child.id, length('subagent-') + 1),
          'worker',
          COALESCE(
            NULLIF(child.title, ''),
            NULLIF((
              SELECT json_extract(events.event_json, '$.input.description')
              FROM run_events AS events
              WHERE events.session_id = child.parent_session_id
                AND json_valid(events.event_json)
                AND json_extract(events.event_json, '$.toolName') IN ('runSubagent', 'runSubagentTeam')
                AND json_extract(events.event_json, '$.input.prompt') = (
                  SELECT content
                  FROM messages
                  WHERE session_id = child.id AND role = 'user'
                  ORDER BY timestamp ASC
                  LIMIT 1
                )
              ORDER BY events.timestamp ASC
              LIMIT 1
            ), ''),
            'Recovered sub-agent'
          ),
          COALESCE((
            SELECT content FROM messages
            WHERE session_id = child.id AND role = 'user'
            ORDER BY timestamp ASC LIMIT 1
          ), ''),
          CASE
            WHEN EXISTS (
              SELECT 1 FROM run_events
              WHERE session_id = child.id AND event_json LIKE '%"status":"error"%'
            ) THEN 'error'
            WHEN EXISTS (
              SELECT 1 FROM messages WHERE session_id = child.id AND role = 'assistant'
            ) THEN 'complete'
            ELSE 'error'
          END,
          (SELECT content FROM messages
           WHERE session_id = child.id AND role = 'assistant'
           ORDER BY timestamp DESC LIMIT 1),
          CASE
            WHEN NOT EXISTS (
              SELECT 1 FROM messages WHERE session_id = child.id AND role = 'assistant'
            ) THEN 'Sub-agent run ended before producing a result.'
            ELSE NULL
          END,
          NULL,
          child.parent_session_id,
          child.id,
          child.workspace_root,
          0,
          child.updated_at,
          child.updated_at,
          child.updated_at
        FROM sessions AS child
        WHERE child.session_kind = 'subagent'
          AND child.parent_session_id IS NOT NULL;
      `);
    },
  },
  {
    version: 8,
    name: 'session-worktree-binding',
    description: 'Persist one managed worktree binding owner per root session.',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map(
          (column) => column.name
        )
      );
      if (!columns.has('worktree_binding_id')) {
        db.exec('ALTER TABLE sessions ADD COLUMN worktree_binding_id TEXT');
      }
      db.exec(`
        UPDATE sessions
        SET worktree_binding_id = NULL
        WHERE session_kind = 'subagent';

        CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_worktree_binding
          ON sessions(worktree_binding_id)
          WHERE worktree_binding_id IS NOT NULL;
      `);
    },
  },
  {
    version: 9,
    name: 'terminal-restart-ownership',
    description: 'Scope terminal restart descriptors to one task and canonical workspace.',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(terminal_sessions)').all() as Array<{ name: string }>).map(
          (column) => column.name
        )
      );
      if (!columns.has('task_session_id')) {
        db.exec('ALTER TABLE terminal_sessions ADD COLUMN task_session_id TEXT');
      }
      if (!columns.has('workspace_root')) {
        db.exec('ALTER TABLE terminal_sessions ADD COLUMN workspace_root TEXT');
      }
      db.exec(`
        DELETE FROM terminal_sessions
        WHERE task_session_id IS NULL OR task_session_id = ''
           OR workspace_root IS NULL OR workspace_root = '';

        CREATE INDEX IF NOT EXISTS idx_terminal_sessions_task_created
          ON terminal_sessions(task_session_id, created_at DESC);
      `);
    },
  },
  {
    version: 10,
    name: 'durable-thread-composer-state',
    description: 'Persist pin, composer draft revision, attachments and queued turns.',
    up(db) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map(
          (column) => column.name
        )
      );
      if (!columns.has('pinned')) {
        db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
      }
      db.exec(`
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
      `);
    },
  },
];

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export function runMigrations(db: SQLiteDatabase): void {
  // Bootstrap: create schema_migrations table if absent (first launch)
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  // Add description column for upgrades from older installs (v1–v5 tables)
  const cols = new Set(
    (db.prepare('PRAGMA table_info(schema_migrations)').all() as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  if (!cols.has('description')) {
    db.exec('ALTER TABLE schema_migrations ADD COLUMN description TEXT');
  }

  const currentVersion = getSchemaVersion(db);
  const pending = MIGRATIONS.filter((m) => m.version > currentVersion);
  if (pending.length === 0) return;

  for (const migration of pending) {
    migration.up(db);
    db.prepare(
      'INSERT INTO schema_migrations (version, name, description, applied_at) VALUES (?, ?, ?, ?)'
    ).run(
      migration.version,
      migration.name,
      migration.description ?? null,
      new Date().toISOString()
    );

    console.log(
      `[DatabaseMigrations] Applying migration v${migration.version}: ${migration.name}... done`
    );
  }

  console.log(
    `[DatabaseMigrations] ${pending.length} migration(s) applied (now at v${pending[pending.length - 1].version})`
  );
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Returns the highest applied migration version, or 0 when none exist. */
export function getSchemaVersion(db: SQLiteDatabase): number {
  try {
    const row = db.prepare('SELECT MAX(version) as v FROM schema_migrations').get() as
      { v: number | null } | undefined;
    return row?.v ?? 0;
  } catch {
    // Table does not exist yet (bootstrap path)
    return 0;
  }
}
