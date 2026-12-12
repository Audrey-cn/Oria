import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatSession } from '../../src/entities/session';
import {
  deletePersistedSession,
  hydratePersistedSessions,
  mergeHydratedSessions,
  persistSessionWithMessages,
  renamePersistedSession,
  resolveAccessibleNotificationSessionId,
  resolveSessionsAfterHydration,
  runDatabaseWrite,
  importLegacyThreadState,
} from '../../src/modules/chat-shell/hooks/sessionPersistence';

function message(id: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: 'Persist me before exposing me.',
    timestamp: new Date('2026-07-28T00:00:00.000Z'),
  };
}

function session(id: string, messages: ChatMessage[] = [message(`${id}-welcome`)]): ChatSession {
  return {
    id,
    title: `Session ${id}`,
    description: '',
    updatedAt: new Date('2026-07-28T00:00:00.000Z'),
    mode: 'auto',
    messages,
  };
}

describe('session persistence trust', () => {
  it('accepts notification navigation only for a loaded accessible session', () => {
    const sessions = [session('allowed-session')];

    expect(
      resolveAccessibleNotificationSessionId(
        { kind: 'open-session', sessionId: 'allowed-session' },
        sessions
      )
    ).toBe('allowed-session');
    expect(
      resolveAccessibleNotificationSessionId(
        { kind: 'open-session', sessionId: 'missing-session' },
        sessions
      )
    ).toBeNull();
    expect(
      resolveAccessibleNotificationSessionId(
        { kind: 'open-url', url: 'https://attacker.example' },
        sessions
      )
    ).toBeNull();
  });

  it('removes legacy pin and queue keys only after durable import succeeds', async () => {
    const values = new Map<string, string>([
      ['new-cc:pinned-session-ids', JSON.stringify(['thread-1'])],
      [
        'new-cc-visible-turn-queue-v1',
        JSON.stringify({
          'thread-1': [
            {
              id: 'legacy-queue-1',
              content: 'send later',
              attachmentPaths: ['/workspace/input.txt'],
            },
          ],
        }),
      ],
    ]);
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      removeItem: vi.fn((key: string) => values.delete(key)),
    };
    const failedApi = { importLegacy: vi.fn(async () => Promise.reject(new Error('offline'))) };

    await expect(importLegacyThreadState(storage, failedApi)).resolves.toBe(false);
    expect(storage.removeItem).not.toHaveBeenCalled();

    const api = { importLegacy: vi.fn(async () => ({ ok: true as const })) };
    await expect(importLegacyThreadState(storage, api)).resolves.toBe(true);
    expect(api.importLegacy).toHaveBeenCalledWith({
      pinnedSessionIds: ['thread-1'],
      queues: [
        {
          threadId: 'thread-1',
          turns: [
            {
              id: 'legacy-queue-1',
              content: 'send later',
              attachmentPaths: ['/workspace/input.txt'],
            },
          ],
        },
      ],
    });
    expect(storage.removeItem).toHaveBeenCalledTimes(2);
  });

  it('persists a root worktree binding without introducing a new workspace kind', async () => {
    const db = {
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };
    const boundSession = {
      ...session('bound-root'),
      workspaceKind: 'project' as const,
      workspaceRoot: '/managed/worktree',
      worktreeBindingId: '6d36f582-a575-42e8-a322-e95dbdf50f8d',
      kind: 'root' as const,
    };

    await expect(persistSessionWithMessages(db, boundSession)).resolves.toBe(true);

    expect(db.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKind: 'project',
        workspaceRoot: '/managed/worktree',
        worktreeBindingId: '6d36f582-a575-42e8-a322-e95dbdf50f8d',
        kind: 'root',
      })
    );
  });

  it('does not forward worktree ownership from a subagent session', async () => {
    const db = {
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };
    const childSession: ChatSession = {
      ...session('child-with-inherited-root'),
      workspaceKind: 'project',
      workspaceRoot: '/managed/worktree',
      worktreeBindingId: '6d36f582-a575-42e8-a322-e95dbdf50f8d',
      kind: 'subagent',
      parentSessionId: 'bound-root',
    };

    await expect(persistSessionWithMessages(db, childSession)).resolves.toBe(true);

    expect(db.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKind: 'project',
        workspaceRoot: '/managed/worktree',
        worktreeBindingId: undefined,
        kind: 'subagent',
        parentSessionId: 'bound-root',
      })
    );
  });

  it('preserves a false result from an Electron write operation', async () => {
    const persisted = await runDatabaseWrite(async () => false);

    expect(persisted).toBe(false);
  });

  it('compensates for a welcome-message write failure before a new session can be exposed', async () => {
    const db = {
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => false),
      deleteSession: vi.fn(async () => true),
    };

    const persisted = await persistSessionWithMessages(db, session('new-session'));

    expect(persisted).toBe(false);
    expect(db.deleteSession).toHaveBeenCalledWith('new-session');
  });

  it('does not return a delete state when the database rejects the deletion', async () => {
    const current = session('current');
    const remaining = session('remaining');

    const result = await deletePersistedSession({
      db: { deleteSession: async () => false },
      id: current.id,
      sessions: [current, remaining],
      currentSessionId: current.id,
    });

    expect(result).toBeNull();
  });

  it('does not return a renamed session list when the database rejects the rename', async () => {
    const original = session('original');

    const result = await renamePersistedSession({
      db: { updateSession: async () => false },
      id: original.id,
      title: 'Renamed',
      sessions: [original],
    });

    expect(result).toBeNull();
  });

  it('does not initialize an empty database with a session whose write failed', async () => {
    const persisted = session('persisted');
    const rejected = session('rejected');
    const db = {
      hasSessions: vi.fn(async () => false),
      getAllSessions: vi.fn(async () => []),
      getArchivedSessions: vi.fn(async () => []),
      createSession: vi.fn(async (item: { id: string }) => item.id === 'persisted'),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => item,
      initialSessions: [persisted, rejected],
      requestedSessionId: 'rejected',
    });

    expect(result.error).toBeNull();
    expect(result.sessions.map((item) => item.id)).toEqual(['persisted']);
    expect(result.currentSessionId).toBe('persisted');
  });

  it('reports an error when every initial session fails to persist', async () => {
    const db = {
      hasSessions: vi.fn(async () => false),
      getAllSessions: vi.fn(async () => []),
      getArchivedSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => false),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => item,
      initialSessions: [session('first'), session('second')],
      requestedSessionId: '',
    });

    expect(result.sessions).toEqual([]);
    expect(result.error).toMatchObject({ message: 'Unable to persist initial sessions.' });
  });

  it('exposes an automatic session only after its persistence succeeds', async () => {
    const automatic = session('automatic');
    const db = {
      hasSessions: vi.fn(async () => true),
      getAllSessions: vi.fn(async () => []),
      getArchivedSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => item,
      initialSessions: [],
      requestedSessionId: '',
      createAutoSession: () => automatic,
    });

    expect(result.sessions.map((item) => item.id)).toEqual(['automatic']);
    expect(result.currentSessionId).toBe('automatic');
  });

  it('reports an error when an automatic session cannot be persisted', async () => {
    const db = {
      hasSessions: vi.fn(async () => true),
      getAllSessions: vi.fn(async () => []),
      getArchivedSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => false),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => item,
      initialSessions: [],
      requestedSessionId: '',
      createAutoSession: () => session('automatic'),
    });

    expect(result.sessions).toEqual([]);
    expect(result.error).toMatchObject({ message: 'Unable to persist an automatic session.' });
  });

  it('keeps sessions persisted while hydration was loading and preserves their newer state', () => {
    const stale = { ...session('existing'), updatedAt: new Date('2026-07-28T00:00:00.000Z') };
    const updated = {
      ...session('existing'),
      title: 'Updated while loading',
      updatedAt: new Date('2026-07-28T00:01:00.000Z'),
    };
    const createdWhileLoading = session('created-while-loading');

    const merged = mergeHydratedSessions([stale], [updated, createdWhileLoading]);

    expect(merged).toEqual([updated, createdWhileLoading]);
  });

  it('keeps sessions created while hydration was loading when a later read fails', () => {
    const createdWhileLoading = session('created-while-loading');

    const resolved = resolveSessionsAfterHydration(
      {
        sessions: [],
        archivedSessions: [],
        currentSessionId: '',
        error: new Error('database locked'),
      },
      [createdWhileLoading]
    );

    expect(resolved).toEqual([createdWhileLoading]);
  });

  it('returns an empty session state and a consumable error when database hydration fails', async () => {
    const db = {
      hasSessions: vi.fn(async () => {
        throw new Error('database locked');
      }),
      getAllSessions: vi.fn(async () => []),
      getArchivedSessions: vi.fn(async () => []),
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => item,
      initialSessions: [session('seed')],
      requestedSessionId: 'seed',
    });

    expect(result.sessions).toEqual([]);
    expect(result.archivedSessions).toEqual([]);
    expect(result.currentSessionId).toBe('');
    expect(result.error).toMatchObject({ message: 'database locked' });
  });

  it('hydrates a requested thread through its authorized session read without global collection access', async () => {
    const requested = session('requested-thread');
    const db = {
      getSessionById: vi.fn(async (sessionId: string) =>
        sessionId === requested.id ? requested : undefined
      ),
      hasSessions: vi.fn(async () => {
        throw new Error('global collection access denied');
      }),
      getAllSessions: vi.fn(async () => {
        throw new Error('global collection access denied');
      }),
      getArchivedSessions: vi.fn(async () => {
        throw new Error('global collection access denied');
      }),
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => ({ ...item, title: 'Hydrated requested thread' }),
      initialSessions: [],
      requestedSessionId: requested.id,
    });

    expect(result).toMatchObject({
      sessions: [{ id: requested.id, title: 'Hydrated requested thread' }],
      archivedSessions: [],
      currentSessionId: requested.id,
      error: null,
    });
    expect(db.getSessionById).toHaveBeenCalledWith(requested.id);
    expect(db.hasSessions).not.toHaveBeenCalled();
    expect(db.getAllSessions).not.toHaveBeenCalled();
    expect(db.getArchivedSessions).not.toHaveBeenCalled();
  });

  it('keeps sub-agent execution sessions out of the user conversation list', async () => {
    const root = session('root-task');
    const typedChild = Object.assign(session('child-task'), {
      kind: 'subagent' as const,
      parentSessionId: root.id,
    }) as ChatSession;
    const legacyChild = session('subagent-sub-task-legacy');
    const db = {
      hasSessions: vi.fn(async () => true),
      getAllSessions: vi.fn(async () => [typedChild, legacyChild, root]),
      getArchivedSessions: vi.fn(async () => [typedChild]),
      createSession: vi.fn(async () => true),
      createMessage: vi.fn(async () => true),
      deleteSession: vi.fn(async () => true),
    };

    const result = await hydratePersistedSessions({
      db,
      hydrateMessages: async (item) => item,
      initialSessions: [],
      requestedSessionId: typedChild.id,
    });

    expect(result.sessions.map((item) => item.id)).toEqual([root.id]);
    expect(result.archivedSessions).toEqual([]);
    expect(result.currentSessionId).toBe(root.id);
  });
});
