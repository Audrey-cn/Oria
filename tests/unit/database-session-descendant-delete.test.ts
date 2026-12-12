import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileBackend } from '../../electron/services/database-file-backend';
import type { DatabaseHelperContext } from '../../electron/services/database-helpers';
import { initializeSchema } from '../../electron/services/database-schema';
import {
  createSession,
  deleteSession,
  getSessionById,
} from '../../electron/services/database-sessions';

const fileTestState = vi.hoisted(() => ({ userDataPath: '' }));

vi.mock('electron', () => ({
  app: { getPath: () => fileTestState.userDataPath },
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

async function seedSessionTree(context: DatabaseHelperContext) {
  await createSession(context, {
    id: 'root',
    title: 'Root',
    description: '',
    mode: 'code',
    session_kind: 'root',
  });
  await createSession(context, {
    id: 'child',
    title: 'Child',
    description: '',
    mode: 'code',
    session_kind: 'subagent',
    parent_session_id: 'root',
  });
  await createSession(context, {
    id: 'grandchild',
    title: 'Grandchild',
    description: '',
    mode: 'code',
    session_kind: 'subagent',
    parent_session_id: 'child',
  });
  await createSession(context, {
    id: 'unrelated',
    title: 'Unrelated',
    description: '',
    mode: 'code',
    session_kind: 'root',
  });
}

describe('database session tree deletion', () => {
  it.each(['sqlite', 'file'] as const)(
    'deletes every nested descendant without touching unrelated sessions in %s',
    async (backend) => {
      const db = backend === 'sqlite' ? new Database(':memory:') : undefined;
      if (db) initializeSchema(db as never);
      if (backend === 'file') {
        fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-session-tree-'));
        temporaryDirectories.push(fileTestState.userDataPath);
      }
      const fileBackend = new FileBackend();
      if (backend === 'file') fileBackend.init();
      const context = db ? sqliteContext(db) : fileContext(fileBackend);

      await seedSessionTree(context);
      await deleteSession(context, 'root');

      await expect(getSessionById(context, 'root')).resolves.toBeUndefined();
      await expect(getSessionById(context, 'child')).resolves.toBeUndefined();
      await expect(getSessionById(context, 'grandchild')).resolves.toBeUndefined();
      await expect(getSessionById(context, 'unrelated')).resolves.toMatchObject({
        id: 'unrelated',
      });
      db?.close();
    }
  );

  it('restores every in-memory file-backend session when persistence fails', async () => {
    fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-session-rollback-'));
    temporaryDirectories.push(fileTestState.userDataPath);
    const fileBackend = new FileBackend();
    fileBackend.init();
    const context = fileContext(fileBackend);
    await seedSessionTree(context);
    const before = Array.from(fileBackend.sessions.entries());
    context.persistFileBackend = () => {
      throw new Error('simulated persistence failure');
    };

    await expect(deleteSession(context, 'root')).rejects.toThrow('simulated persistence failure');
    expect(Array.from(fileBackend.sessions.entries())).toEqual(before);
  });
});
