import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: TestEvent, ...args: unknown[]) => unknown;

interface TestEvent {
  sender: {
    id: number;
    isDestroyed: () => boolean;
  };
}

const harness = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  database: {
    getAllSessions: vi.fn(async () => [{ id: 'session-owned' }]),
    getArchivedSessions: vi.fn(async () => []),
    getSessionById: vi.fn(async (sessionId: string) =>
      sessionId === 'session-managed-worktree'
        ? {
            id: sessionId,
            worktree_binding_id: '6d36f582-a575-42e8-a322-e95dbdf50f8d',
            session_kind: 'root',
            project_id: 'project-1',
            workspace_root: '/managed/worktree',
            workspace_kind: 'project',
            parent_session_id: null,
          }
        : sessionId === 'session-corrupt-binding'
          ? {
              id: sessionId,
              worktree_binding_id: 'd968376c-95b8-45bf-84be-7bcf2b3bc452',
              session_kind: 'subagent',
            }
          : { id: sessionId }
    ),
    createSession: vi.fn(async () => undefined),
    updateSession: vi.fn(async () => undefined),
    deleteSession: vi.fn(async () => undefined),
    archiveSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    getMessagesBySessionId: vi.fn(async (sessionId: string) =>
      sessionId === 'session-owned'
        ? [
            { id: 'message-owned', session_id: sessionId },
            { id: 'message-plan-owned', session_id: sessionId },
          ]
        : []
    ),
    createMessage: vi.fn(async () => undefined),
    deleteMessage: vi.fn(async () => undefined),
    deleteMessageForSession: vi.fn(async () => true),
    updateMessage: vi.fn(async () => undefined),
    updateMessageForSession: vi.fn(async () => true),
    updateMessagePlanSteps: vi.fn(async () => undefined),
    updateMessagePlanStepsForSession: vi.fn(async () => true),
    getRunEventsBySessionId: vi.fn(async () => []),
    replaceRunEvents: vi.fn(async () => undefined),
    appendRunEvents: vi.fn(async () => undefined),
    hasSessions: vi.fn(async () => true),
    getAllProjects: vi.fn(async () => [{ id: 'project-1' }]),
    getProjectByRootPath: vi.fn(async () => undefined),
    createProject: vi.fn(async (project: unknown) => project),
    touchProject: vi.fn(async () => undefined),
    deleteProject: vi.fn(async () => undefined),
  },
  getByWebContentsId: vi.fn(),
  isSessionAuthorized: vi.fn(),
  persistSessionWithClaim: vi.fn(async (_request: unknown, persist: () => Promise<void>) => {
    await persist();
    return { ok: true, sessionId: 'session-owned' };
  }),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: Handler) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/services/database', () => ({ databaseService: harness.database }));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: harness.getByWebContentsId,
    isSessionAuthorized: harness.isSessionAuthorized,
  },
}));

function event(senderId: number, destroyed = false): TestEvent {
  return { sender: { id: senderId, isDestroyed: () => destroyed } };
}

function handler(channel: string): Handler {
  const registered = harness.handlers.get(channel);
  if (!registered) throw new Error(`Missing handler: ${channel}`);
  return registered;
}

const session = {
  id: 'session-created',
  title: 'Created session',
  description: '',
  mode: 'code',
};

const project = {
  id: 'project-created',
  name: 'Created project',
  rootPath: '/repo',
};

describe('database IPC sender authorization', () => {
  beforeEach(async () => {
    harness.handlers.clear();
    vi.clearAllMocks();
    harness.getByWebContentsId.mockImplementation((senderId: number) => {
      if (senderId === 1) return { type: 'main' };
      if (senderId === 2) return { type: 'thread', sessionId: 'session-owned' };
      if (senderId === 3) return { type: 'thread', sessionId: 'session-other' };
      if (senderId === 4) return { type: 'quick', sessionId: 'quick' };
      return undefined;
    });
    harness.isSessionAuthorized.mockImplementation(
      (senderId: number, sessionId: string) =>
        senderId === 1 || (senderId === 2 && sessionId === 'session-owned')
    );

    const { registerDatabaseIpcHandlers } = await import('@electron/ipc/database.ipc');
    registerDatabaseIpcHandlers({
      persistSessionWithClaim: harness.persistSessionWithClaim,
    });
  });

  it.each([
    ['database:get-all-sessions', []],
    ['database:get-archived-sessions', []],
    ['database:has-sessions', []],
    ['database:create-session', [session]],
  ])('requires the main window for session collection operation %s', async (channel, args) => {
    await expect(handler(channel)(event(2), ...args)).rejects.toThrow(
      'Main window access required.'
    );
  });

  it.each([
    ['database:get-projects', []],
    ['database:create-project', [project]],
    ['database:touch-project', ['project-1']],
    ['database:delete-project', ['project-1']],
  ])('requires the main window for project operation %s', async (channel, args) => {
    await expect(handler(channel)(event(2), ...args)).rejects.toThrow(
      'Main window access required.'
    );
  });

  it.each([
    ['database:get-session-by-id', ['session-other']],
    ['database:update-session', ['session-other', { title: 'forged' }]],
    ['database:delete-session', ['session-other']],
    ['database:archive-session', ['session-other']],
    ['database:unarchive-session', ['session-other']],
  ])('rejects cross-session operation %s from a thread window', async (channel, args) => {
    await expect(handler(channel)(event(2), ...args)).rejects.toThrow(
      'Unauthorized session access.'
    );
  });

  it('allows a thread window to read and update its own session', async () => {
    await expect(handler('database:get-session-by-id')(event(2), 'session-owned')).resolves.toEqual(
      { id: 'session-owned' }
    );
    await expect(
      handler('database:update-session')(event(2), 'session-owned', { title: 'Owned' })
    ).resolves.toBe(true);
  });

  it('does not let the raw database delete channel bypass managed-worktree cleanup', async () => {
    await expect(
      handler('database:delete-session')(event(1), 'session-managed-worktree')
    ).rejects.toThrow('Managed worktree sessions must be deleted through the worktree task API.');
    expect(harness.database.deleteSession).not.toHaveBeenCalledWith('session-managed-worktree');
  });

  it.each([
    ['projectId', 'project-forged'],
    ['workspaceRoot', '/forged/worktree'],
    ['workspaceKind', 'projectless'],
    ['kind', 'subagent'],
    ['parentSessionId', 'session-parent-forged'],
  ])('rejects raw %s changes for a managed-worktree session', async (field, value) => {
    await expect(
      handler('database:update-session')(event(1), 'session-managed-worktree', {
        [field]: value,
      })
    ).rejects.toThrow('Managed worktree session ownership cannot be changed through database IPC.');
    expect(harness.database.updateSession).not.toHaveBeenCalledWith(
      'session-managed-worktree',
      expect.anything()
    );
  });

  it.each([
    ['projectId', 'project-forged'],
    ['workspaceRoot', '/known/project'],
    ['workspaceKind', 'project'],
    ['kind', 'subagent'],
    ['parentSessionId', 'session-parent-forged'],
  ])('rejects raw %s ownership changes for an ordinary owned session', async (field, value) => {
    await expect(
      handler('database:update-session')(event(2), 'session-owned', { [field]: value })
    ).rejects.toThrow('Session workspace ownership cannot be changed through database IPC.');
    expect(harness.database.updateSession).not.toHaveBeenCalledWith(
      'session-owned',
      expect.anything()
    );
  });

  it('fails closed when any session row carries a managed Worktree binding', async () => {
    await expect(
      handler('database:delete-session')(event(1), 'session-corrupt-binding')
    ).rejects.toThrow('Managed worktree sessions must be deleted through the worktree task API.');
    expect(harness.database.deleteSession).not.toHaveBeenCalledWith('session-corrupt-binding');
  });

  it('allows non-ownership metadata updates for a managed-worktree session', async () => {
    await expect(
      handler('database:update-session')(event(1), 'session-managed-worktree', {
        title: 'Renamed',
        description: 'Updated',
        mode: 'plan',
        archivedAt: '2026-07-29T00:00:00.000Z',
      })
    ).resolves.toBe(true);
  });

  it.each([
    ['database:get-messages', ['session-other']],
    [
      'database:create-message',
      [
        {
          id: 'message-forged',
          session_id: 'session-other',
          role: 'user',
          content: 'forged',
        },
      ],
    ],
    ['database:get-run-events', ['session-other']],
    ['database:replace-run-events', ['session-other', []]],
    ['database:append-run-events', ['session-other', []]],
  ])('rejects cross-session message or run-event operation %s', async (channel, args) => {
    await expect(handler(channel)(event(2), ...args)).rejects.toThrow(
      'Unauthorized session access.'
    );
  });

  it.each([
    ['database:delete-message', ['message-foreign']],
    ['database:update-message', ['message-foreign', 'forged']],
    ['database:update-message-plan-steps', ['message-foreign', '[]']],
  ])(
    'rejects message-id mutation %s unless the message belongs to the sender session',
    async (channel, args) => {
      await expect(handler(channel)(event(2), ...args)).rejects.toThrow(
        'Unauthorized session access.'
      );
    }
  );

  it('allows message-id mutations for messages in the sender session', async () => {
    await expect(
      handler('database:update-message')(event(2), 'message-owned', 'updated')
    ).resolves.toBe(true);
    await expect(
      handler('database:update-message-plan-steps')(event(2), 'message-plan-owned', '[]')
    ).resolves.toBe(true);
    expect(harness.database.updateMessageForSession).toHaveBeenCalledWith(
      'session-owned',
      'message-owned',
      'updated'
    );
    expect(harness.database.updateMessagePlanStepsForSession).toHaveBeenCalledWith(
      'session-owned',
      'message-plan-owned',
      '[]'
    );
    expect(harness.database.updateMessage).not.toHaveBeenCalled();
    expect(harness.database.updateMessagePlanSteps).not.toHaveBeenCalled();
  });

  it('fails closed if message ownership changes between authorization and the scoped write', async () => {
    harness.database.updateMessageForSession.mockResolvedValueOnce(false);

    await expect(
      handler('database:update-message')(event(2), 'message-owned', 'forged')
    ).rejects.toThrow('Unauthorized session access.');
    expect(harness.database.updateMessage).not.toHaveBeenCalled();
  });

  it('rejects destroyed and unregistered senders before database access', async () => {
    await expect(handler('database:get-all-sessions')(event(1, true))).rejects.toThrow(
      'Main window access required.'
    );
    await expect(handler('database:get-session-by-id')(event(99), 'session-owned')).rejects.toThrow(
      'Unauthorized session access.'
    );
  });

  it('keeps all database operations available to the registered main window', async () => {
    await expect(handler('database:get-all-sessions')(event(1))).resolves.toEqual([
      { id: 'session-owned' },
    ]);
    await expect(handler('database:create-session')(event(1), session)).resolves.toBe(true);
    await expect(handler('database:get-projects')(event(1))).resolves.toEqual([
      { id: 'project-1' },
    ]);
    await expect(handler('database:create-project')(event(1), project)).resolves.toEqual(project);
  });
});
