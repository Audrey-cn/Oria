import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileBackend } from '../../electron/services/database-file-backend';
import type { DatabaseHelperContext } from '../../electron/services/database-helpers';
import { initializeSchema } from '../../electron/services/database-schema';
import {
  appendRunEvents,
  createMessage,
  createSession,
  deleteMessageForSession,
  getMessagesBySessionId,
  getRunEventsBySessionId,
  replaceRunEvents,
  updateMessageForSession,
  updateMessagePlanStepsForSession,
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

async function contextFor(backend: 'sqlite' | 'file') {
  const db = backend === 'sqlite' ? new Database(':memory:') : undefined;
  if (db) initializeSchema(db as never);
  if (backend === 'file') {
    fileTestState.userDataPath = await mkdtemp(path.join(tmpdir(), 'newcc-run-event-owner-'));
    temporaryDirectories.push(fileTestState.userDataPath);
  }
  const fileBackend = new FileBackend();
  if (backend === 'file') fileBackend.init();
  const context = db ? sqliteContext(db) : fileContext(fileBackend);
  for (const id of ['session-a', 'session-b']) {
    await createSession(context, { id, title: id, description: '', mode: 'code' });
  }
  return { context, db };
}

function event(id: string, sessionId: string, detail: string) {
  return {
    id,
    session_id: sessionId,
    event_json: JSON.stringify({ detail }),
    timestamp: '2026-07-29T00:00:00.000Z',
    created_at: '2026-07-29T00:00:00.000Z',
  };
}

describe('run-event session ownership', () => {
  it.each(['sqlite', 'file'] as const)(
    'rejects append attempts that reuse another session event id in %s',
    async (backend) => {
      const { context, db } = await contextFor(backend);
      await appendRunEvents(context, 'session-b', [event('shared-id', 'session-b', 'owned-b')]);

      await expect(
        appendRunEvents(context, 'session-a', [event('shared-id', 'session-a', 'forged-a')])
      ).rejects.toThrow('Run event id "shared-id" belongs to another session.');

      await expect(getRunEventsBySessionId(context, 'session-a')).resolves.toEqual([]);
      await expect(getRunEventsBySessionId(context, 'session-b')).resolves.toEqual([
        expect.objectContaining({
          id: 'shared-id',
          event_json: JSON.stringify({ detail: 'owned-b' }),
        }),
      ]);
      db?.close();
    }
  );

  it.each(['sqlite', 'file'] as const)(
    'keeps both sessions unchanged when replace reuses another session event id in %s',
    async (backend) => {
      const { context, db } = await contextFor(backend);
      await appendRunEvents(context, 'session-a', [event('owned-a', 'session-a', 'keep-a')]);
      await appendRunEvents(context, 'session-b', [event('shared-id', 'session-b', 'keep-b')]);

      await expect(
        replaceRunEvents(context, 'session-a', [event('shared-id', 'session-a', 'forged-a')])
      ).rejects.toThrow('Run event id "shared-id" belongs to another session.');

      await expect(getRunEventsBySessionId(context, 'session-a')).resolves.toEqual([
        expect.objectContaining({
          id: 'owned-a',
          event_json: JSON.stringify({ detail: 'keep-a' }),
        }),
      ]);
      await expect(getRunEventsBySessionId(context, 'session-b')).resolves.toEqual([
        expect.objectContaining({
          id: 'shared-id',
          event_json: JSON.stringify({ detail: 'keep-b' }),
        }),
      ]);
      db?.close();
    }
  );

  it.each(['sqlite', 'file'] as const)(
    'binds message-id writes to the authorized session in %s',
    async (backend) => {
      const { context, db } = await contextFor(backend);
      await createMessage(context, {
        id: 'message-b',
        session_id: 'session-b',
        role: 'assistant',
        content: 'owned-b',
        plan_steps: '[]',
      });

      await expect(
        updateMessageForSession(context, 'session-a', 'message-b', 'forged-a')
      ).resolves.toBe(false);
      await expect(
        updateMessagePlanStepsForSession(context, 'session-a', 'message-b', '[{"forged":true}]')
      ).resolves.toBe(false);
      await expect(deleteMessageForSession(context, 'session-a', 'message-b')).resolves.toBe(false);
      await expect(getMessagesBySessionId(context, 'session-b')).resolves.toEqual([
        expect.objectContaining({ id: 'message-b', content: 'owned-b', plan_steps: '[]' }),
      ]);
      db?.close();
    }
  );
});
