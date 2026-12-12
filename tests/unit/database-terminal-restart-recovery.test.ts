import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { MIGRATIONS } from '@electron/services/database-migrations';
import * as projects from '@electron/services/database-projects';
import * as sessions from '@electron/services/database-sessions';
import type { DatabaseHelperContext } from '@electron/services/database-helpers';

function createFileContext(): DatabaseHelperContext {
  const fileBackend = {
    sessions: new Map(),
    subAgentTasks: new Map(),
    messages: new Map(),
    projects: new Map(),
    contextSummaries: new Map(),
    toolDigests: new Map(),
    runEvents: new Map(),
    runtimeEvents: new Map(),
    terminalSessions: new Map(),
    pluginExecutionAudit: new Map(),
    threadTodos: new Map(),
  };
  return {
    backend: 'file',
    fileBackend,
    ensureReady: async () => undefined,
    persistFileBackend: vi.fn(),
    sqlite: () => {
      throw new Error('SQLite is not active.');
    },
    warnReviewUnavailable: vi.fn(),
  } as unknown as DatabaseHelperContext;
}

describe('terminal restart descriptor persistence', () => {
  it('migrates ownership columns and persists task-scoped SQLite descriptors', async () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE terminal_sessions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL DEFAULT '',
          cwd TEXT NOT NULL,
          shell TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO terminal_sessions (id, name, cwd, shell, created_at)
        VALUES ('legacy', '', '/tmp', '/bin/sh', '2026-07-31T00:00:00.000Z');
      `);

      MIGRATIONS.find((migration) => migration.version === 9)!.up(db as never);

      const columns = db.prepare('PRAGMA table_info(terminal_sessions)').all() as Array<{
        name: string;
      }>;
      expect(columns.map((column) => column.name)).toEqual(
        expect.arrayContaining(['task_session_id', 'workspace_root'])
      );
      expect(db.prepare('SELECT id FROM terminal_sessions').all()).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_terminal_sessions_task_created'"
          )
          .get()
      ).toBeTruthy();
      const ctx = {
        backend: 'sqlite',
        fileBackend: createFileContext().fileBackend,
        ensureReady: async () => undefined,
        persistFileBackend: vi.fn(),
        sqlite: () => db,
        warnReviewUnavailable: vi.fn(),
      } as unknown as DatabaseHelperContext;
      await projects.createTerminalSession(ctx, {
        id: 'owned',
        taskSessionId: 'task-a',
        workspaceRoot: '/workspace',
        name: '',
        cwd: '/workspace',
        shell: '/bin/sh',
        createdAt: '2026-07-31T00:00:01.000Z',
      });
      await expect(projects.listTerminalSessions(ctx, 'task-a')).resolves.toMatchObject([
        {
          id: 'owned',
          task_session_id: 'task-a',
          workspace_root: '/workspace',
        },
      ]);
    } finally {
      db.close();
    }
  });

  it('scopes file descriptors by task and removes descendant descriptors with task deletion', async () => {
    const ctx = createFileContext();
    ctx.fileBackend.sessions.set('root', {
      id: 'root',
      title: '',
      description: '',
      updated_at: '',
      mode: 'code',
    });
    ctx.fileBackend.sessions.set('child', {
      id: 'child',
      title: '',
      description: '',
      updated_at: '',
      mode: 'code',
      parent_session_id: 'root',
    });
    await projects.createTerminalSession(ctx, {
      id: 'terminal-root',
      taskSessionId: 'root',
      workspaceRoot: '/workspace',
      name: '',
      cwd: '/workspace',
      shell: '/bin/sh',
      createdAt: '2026-07-31T00:00:00.000Z',
    });
    await projects.createTerminalSession(ctx, {
      id: 'terminal-child',
      taskSessionId: 'child',
      workspaceRoot: '/workspace',
      name: '',
      cwd: '/workspace',
      shell: '/bin/sh',
      createdAt: '2026-07-31T00:00:01.000Z',
    });
    await projects.createTerminalSession(ctx, {
      id: 'terminal-other',
      taskSessionId: 'other',
      workspaceRoot: '/workspace',
      name: '',
      cwd: '/workspace',
      shell: '/bin/sh',
      createdAt: '2026-07-31T00:00:02.000Z',
    });

    await expect(projects.listTerminalSessions(ctx, 'root')).resolves.toMatchObject([
      { id: 'terminal-root', task_session_id: 'root' },
    ]);

    await sessions.deleteSession(ctx, 'root');

    expect([...ctx.fileBackend.terminalSessions.keys()]).toEqual(['terminal-other']);
  });
});
