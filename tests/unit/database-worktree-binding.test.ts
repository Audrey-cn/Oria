import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initializeSchema } from '../../electron/services/database-schema';
import { FileBackend } from '../../electron/services/database-file-backend';
import {
  createSession,
  getSessionById,
  updateSession,
} from '../../electron/services/database-sessions';
import type { DatabaseHelperContext } from '../../electron/services/database-helpers';

const BINDING_ID = '6d36f582-a575-42e8-a322-e95dbdf50f8d';
const fileTestState = vi.hoisted(() => ({ userDataPath: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: () => fileTestState.userDataPath,
  },
}));

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

function sqliteContext(db: Database.Database): DatabaseHelperContext {
  return {
    backend: 'sqlite',
    ensureReady: async () => undefined,
    sqlite: () => db as never,
    persistFileBackend: () => undefined,
    warnReviewUnavailable: () => undefined,
    fileBackend: undefined as never,
  };
}

function fileContext(fileBackend: FileBackend): DatabaseHelperContext {
  return {
    backend: 'file',
    ensureReady: async () => undefined,
    sqlite: () => {
      throw new Error('SQLite is unavailable in this test.');
    },
    persistFileBackend: () => fileBackend.persist(),
    warnReviewUnavailable: () => undefined,
    fileBackend,
  };
}

function rootSession(id: string, worktreeBindingId: string) {
  return {
    id,
    title: `Session ${id}`,
    description: '',
    mode: 'code',
    workspace_root: `/managed/${worktreeBindingId}`,
    workspace_kind: 'project',
    session_kind: 'root',
    worktree_binding_id: worktreeBindingId,
  } as const;
}

describe('database worktree binding persistence', () => {
  it.each(['sqlite', 'file'] as const)(
    'rejects a duplicate session id without replacing its Worktree binding in %s',
    async (backend) => {
      const db = backend === 'sqlite' ? new Database(':memory:') : undefined;
      if (db) initializeSchema(db as never);
      if (backend === 'file') {
        fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-duplicate-session-'));
        temporaryDirectories.push(fileTestState.userDataPath);
      }
      const fileBackend = new FileBackend();
      if (backend === 'file') fileBackend.init();
      const context = db ? sqliteContext(db) : fileContext(fileBackend);
      const sessionId = `${backend}-duplicate`;
      await createSession(context, rootSession(sessionId, BINDING_ID));

      await expect(
        createSession(context, {
          id: sessionId,
          title: 'Replacement',
          description: '',
          mode: 'chat',
        })
      ).rejects.toThrow(`Session already exists: ${sessionId}`);
      await expect(getSessionById(context, sessionId)).resolves.toMatchObject({
        worktree_binding_id: BINDING_ID,
        title: `Session ${sessionId}`,
      });
      db?.close();
    }
  );

  it('round-trips one nullable binding owner and rejects a second root owner in SQLite', async () => {
    const db = new Database(':memory:');
    initializeSchema(db as never);
    const context = sqliteContext(db);

    await createSession(context, rootSession('root-one', BINDING_ID));

    expect(await getSessionById(context, 'root-one')).toMatchObject({
      workspace_kind: 'project',
      worktree_binding_id: BINDING_ID,
    });
    const bindingColumn = db
      .prepare('SELECT name, "notnull" FROM pragma_table_info(\'sessions\') WHERE name = ?')
      .get('worktree_binding_id');
    expect(bindingColumn).toEqual({ name: 'worktree_binding_id', notnull: 0 });

    await expect(createSession(context, rootSession('root-two', BINDING_ID))).rejects.toThrow(
      /worktree binding/i
    );
    db.close();
  });

  it('round-trips one binding owner and rejects a second root owner in the file backend', async () => {
    fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-session-binding-'));
    temporaryDirectories.push(fileTestState.userDataPath);
    const fileBackend = new FileBackend();
    fileBackend.init();
    const context = fileContext(fileBackend);

    await createSession(context, rootSession('file-root-one', BINDING_ID));

    await expect(createSession(context, rootSession('file-root-two', BINDING_ID))).rejects.toThrow(
      /worktree binding/i
    );
    const reloaded = new FileBackend();
    reloaded.init();
    expect(reloaded.sessions.get('file-root-one')).toMatchObject({
      workspace_kind: 'project',
      worktree_binding_id: BINDING_ID,
    });
  });

  it.each(['sqlite', 'file'] as const)(
    'never assigns a worktree binding to a subagent in the %s backend',
    async (backend) => {
      const db = backend === 'sqlite' ? new Database(':memory:') : undefined;
      if (db) initializeSchema(db as never);
      if (backend === 'file') {
        fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-subagent-binding-'));
        temporaryDirectories.push(fileTestState.userDataPath);
      }
      const fileBackend = new FileBackend();
      if (backend === 'file') fileBackend.init();
      const context = db ? sqliteContext(db) : fileContext(fileBackend);

      await createSession(context, {
        ...rootSession(`${backend}-child`, BINDING_ID),
        session_kind: 'subagent',
        parent_session_id: `${backend}-parent`,
      });

      expect(await getSessionById(context, `${backend}-child`)).toMatchObject({
        workspace_kind: 'project',
        workspace_root: `/managed/${BINDING_ID}`,
        worktree_binding_id: null,
        session_kind: 'subagent',
      });
      db?.close();
    }
  );

  it.each(['sqlite', 'file'] as const)(
    'clears a binding when a root becomes a subagent and refuses to restore it in the %s backend',
    async (backend) => {
      const db = backend === 'sqlite' ? new Database(':memory:') : undefined;
      if (db) initializeSchema(db as never);
      if (backend === 'file') {
        fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-binding-update-'));
        temporaryDirectories.push(fileTestState.userDataPath);
      }
      const fileBackend = new FileBackend();
      if (backend === 'file') fileBackend.init();
      const context = db ? sqliteContext(db) : fileContext(fileBackend);
      const sessionId = `${backend}-updated-child`;

      await createSession(context, rootSession(sessionId, BINDING_ID));
      await updateSession(context, sessionId, { session_kind: 'subagent' });
      await updateSession(context, sessionId, { worktree_binding_id: BINDING_ID });

      expect(await getSessionById(context, sessionId)).toMatchObject({
        session_kind: 'subagent',
        worktree_binding_id: null,
      });
      db?.close();
    }
  );
});
