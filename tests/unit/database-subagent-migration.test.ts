import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initializeSchema } from '../../electron/services/database-schema';

describe('sub-agent session migration', () => {
  it('upgrades an existing v5 database before indexing the new classification columns', () => {
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        updated_at TEXT NOT NULL,
        mode TEXT DEFAULT 'auto',
        project_id TEXT,
        workspace_root TEXT,
        workspace_kind TEXT DEFAULT 'projectless',
        archived_at TEXT
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        tool_call TEXT,
        plan_steps TEXT,
        source TEXT
      );
      CREATE TABLE run_events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        event_json TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations(version, name, applied_at)
      VALUES (5, 'message-source-column', '2026-07-28T00:00:00.000Z');
      INSERT INTO sessions(id, title, updated_at)
      VALUES ('parent', 'Parent task', '2026-07-28T00:00:00.000Z');
      INSERT INTO sessions(id, title, updated_at)
      VALUES ('subagent-sub-task-one', '', '2026-07-28T00:00:01.000Z');
      INSERT INTO sessions(id, title, updated_at)
      VALUES ('subagent-sub-task-two', '', '2026-07-28T00:00:02.000Z');
      INSERT INTO messages(id, session_id, role, content, timestamp)
      VALUES ('child-output', 'subagent-sub-task-one', 'assistant', 'Done', '2026-07-28T00:00:01.000Z');
      INSERT INTO messages(id, session_id, role, content, timestamp)
      VALUES ('child-two-input', 'subagent-sub-task-two', 'user', 'Scan workspace', '2026-07-28T00:00:01.500Z');
      INSERT INTO messages(id, session_id, role, content, timestamp)
      VALUES ('child-two-output', 'subagent-sub-task-two', 'assistant', 'Scanned', '2026-07-28T00:00:02.000Z');
      INSERT INTO run_events(id, session_id, event_json, timestamp, created_at)
      VALUES (
        'parent-agent-event',
        'parent',
        '{"runId":"subagent-sub-task-one","status":"complete","title":"Sub-agent: Inspect sidebar"}',
        '2026-07-28T00:00:01.000Z',
        '2026-07-28T00:00:01.000Z'
      );
      INSERT INTO run_events(id, session_id, event_json, timestamp, created_at)
      VALUES (
        'parent-delegation-event',
        'parent',
        '{"runId":"parent-run","toolName":"runSubagent","status":"running","input":{"description":"Workspace scan","prompt":"Scan workspace"}}',
        '2026-07-28T00:00:01.500Z',
        '2026-07-28T00:00:01.500Z'
      );
    `);

    expect(() => initializeSchema(db as never)).not.toThrow();
    expect(
      db
        .prepare('SELECT session_kind, parent_session_id FROM sessions WHERE id = ?')
        .get('subagent-sub-task-one')
    ).toEqual({ session_kind: 'subagent', parent_session_id: 'parent' });
    expect(db.prepare('SELECT id, parent_session_id, status FROM subagent_tasks').get()).toEqual({
      id: 'sub-task-one',
      parent_session_id: 'parent',
      status: 'complete',
    });
    expect(db.prepare('SELECT description FROM subagent_tasks').get()).toEqual({
      description: 'Inspect sidebar',
    });
    expect(
      db.prepare('SELECT parent_session_id FROM sessions WHERE id = ?').get('subagent-sub-task-two')
    ).toEqual({ parent_session_id: 'parent' });
    expect(
      db.prepare('SELECT description, status FROM subagent_tasks WHERE id = ?').get('sub-task-two')
    ).toEqual({ description: 'Workspace scan', status: 'complete' });
    db.close();
  });
});
