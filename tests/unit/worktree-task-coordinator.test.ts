import { describe, expect, it, vi } from 'vitest';
import type { ChatSessionDB, ProjectDB } from '../../electron/services/database-types';
import type { ManagedWorktreeBinding } from '../../electron/modules/worktree/types';
import {
  WorktreeTaskCoordinator,
  type WorktreeTaskCoordinatorJournal,
  type WorktreeTaskCoordinatorJournalStore,
  type WorktreeTaskCoordinatorStore,
} from '../../electron/modules/worktree/task-coordinator';
import { WorktreeTaskGate } from '../../electron/modules/worktree/task-gate';

const BINDING_ID = '91ee3467-a941-4709-87cb-a38e54d0aa0e';
const CREATION_ID = '3d330607-9442-48be-8323-83b88f9b6dab';

function binding(overrides: Partial<ManagedWorktreeBinding> = {}): ManagedWorktreeBinding {
  return {
    id: BINDING_ID,
    repoRoot: '/repo/main',
    gitCommonDir: '/repo/main/.git',
    worktreeRoot: '/managed/worktrees/task-1',
    branch: 'newcc/task-1',
    baseRef: 'HEAD',
    baseHead: 'a'.repeat(40),
    head: 'a'.repeat(40),
    state: 'ready',
    createdAt: '2026-07-29T00:00:00.000Z',
    updatedAt: '2026-07-29T00:00:00.000Z',
    ...overrides,
  };
}

function project(): ProjectDB {
  return {
    id: 'project-1',
    name: 'New CC',
    root_path: '/repo/main',
    description: '',
    created_at: '2026-07-29T00:00:00.000Z',
    updated_at: '2026-07-29T00:00:00.000Z',
  };
}

function session(overrides: Partial<ChatSessionDB> = {}): ChatSessionDB {
  return {
    id: 'session-1',
    title: 'Task',
    description: '',
    updated_at: '2026-07-29T00:00:00.000Z',
    mode: 'act',
    project_id: 'project-1',
    workspace_kind: 'project',
    workspace_root: '/managed/worktrees/task-1',
    worktree_binding_id: BINDING_ID,
    session_kind: 'root',
    ...overrides,
  };
}

function journalStore(
  initial: WorktreeTaskCoordinatorJournal = { version: 1, creations: [], removals: [] }
): WorktreeTaskCoordinatorJournalStore & { snapshot: () => WorktreeTaskCoordinatorJournal } {
  let value = structuredClone(initial);
  return {
    load: vi.fn(async () => structuredClone(value)),
    save: vi.fn(async (next) => {
      value = structuredClone(next);
    }),
    snapshot: () => structuredClone(value),
  };
}

function store(values: { sessions?: ChatSessionDB[]; archived?: ChatSessionDB[] } = {}) {
  const sessions = [...(values.sessions ?? [])];
  const archived = [...(values.archived ?? [])];
  const api: WorktreeTaskCoordinatorStore = {
    getAllProjects: vi.fn(async () => [project()]),
    getAllSessions: vi.fn(async () => [...sessions]),
    getArchivedSessions: vi.fn(async () => [...archived]),
    getSessionById: vi.fn(async (id) => [...sessions, ...archived].find((item) => item.id === id)),
    deleteSession: vi.fn(async (id) => {
      const activeIndex = sessions.findIndex((item) => item.id === id);
      if (activeIndex >= 0) sessions.splice(activeIndex, 1);
      const archivedIndex = archived.findIndex((item) => item.id === id);
      if (archivedIndex >= 0) archived.splice(archivedIndex, 1);
    }),
  };
  return api;
}

function lifecycle(initialBindings: ManagedWorktreeBinding[] = []) {
  let bindings = [...initialBindings];
  return {
    create: vi.fn(async () => {
      const created = binding();
      bindings.push(created);
      return created;
    }),
    list: vi.fn(async () => [...bindings]),
    reconcile: vi.fn(async () => [...bindings]),
    remove: vi.fn(async (bindingId: string) => {
      bindings = bindings.filter((item) => item.id !== bindingId);
    }),
    finalizeMissingRemoval: vi.fn(async (bindingId: string, worktreeRoot: string) => {
      const persisted = bindings.find((item) => item.id === bindingId);
      if (persisted && persisted.worktreeRoot !== worktreeRoot) {
        throw new Error('Managed worktree binding path mismatch.');
      }
      bindings = bindings.filter((item) => item.id !== bindingId);
    }),
    bindings: () => [...bindings],
  };
}

function coordinator(options: {
  sessions?: ChatSessionDB[];
  bindings?: ManagedWorktreeBinding[];
  journal?: ReturnType<typeof journalStore>;
  hasActiveAgent?: boolean;
  hasActiveTerminal?: boolean;
  pathExists?: boolean;
  gate?: WorktreeTaskGate;
}) {
  const database = store({ sessions: options.sessions });
  const worktrees = lifecycle(options.bindings);
  const journal = options.journal ?? journalStore();
  const usage = {
    hasActiveAgent: vi.fn(async () => options.hasActiveAgent ?? false),
    hasActiveTerminal: vi.fn(async () => options.hasActiveTerminal ?? false),
  };
  const gate = options.gate ?? new WorktreeTaskGate();
  const instance = new WorktreeTaskCoordinator({
    database,
    worktrees,
    journal,
    usage,
    gate,
    pathExists: vi.fn(async () => options.pathExists ?? false),
    createId: () => CREATION_ID,
  });
  return { instance, database, worktrees, journal, usage, gate };
}

describe('WorktreeTaskCoordinator create recovery', () => {
  it('creates a durable claim before renderer session persistence and finalizes only the matching owner', async () => {
    const harness = coordinator({});

    const begun = await harness.instance.beginCreate({
      projectId: 'project-1',
      baseRef: 'HEAD',
      branchName: 'newcc/task-1',
    });

    expect(begun).toMatchObject({ ok: true, creationId: CREATION_ID, binding: binding() });
    expect(harness.worktrees.create).toHaveBeenCalledWith({
      repoRoot: '/repo/main',
      baseRef: 'HEAD',
      branchName: 'newcc/task-1',
    });
    expect(harness.journal.snapshot().creations).toEqual([
      expect.objectContaining({
        id: CREATION_ID,
        bindingId: BINDING_ID,
        projectId: 'project-1',
      }),
    ]);

    await expect(
      harness.instance.finalizeCreate({ creationId: CREATION_ID, sessionId: 'missing-session' })
    ).resolves.toMatchObject({ ok: false, reason: 'session-missing' });
  });

  it('allows database persistence only while the exact pending binding claim is held', async () => {
    const harness = coordinator({});
    await harness.instance.beginCreate({
      projectId: 'project-1',
      baseRef: 'HEAD',
      branchName: 'newcc/task-1',
    });
    const persist = vi.fn(async () => undefined);

    await expect(
      harness.instance.persistSessionWithClaim(
        {
          sessionId: 'session-1',
          projectId: 'project-1',
          bindingId: BINDING_ID,
          workspaceRoot: '/managed/worktrees/task-1',
        },
        persist
      )
    ).resolves.toMatchObject({ ok: true, sessionId: 'session-1' });
    expect(persist).toHaveBeenCalledOnce();
    expect(harness.journal.snapshot().creations).toHaveLength(1);

    await expect(
      harness.instance.persistSessionWithClaim(
        {
          sessionId: 'forged-session',
          projectId: 'project-2',
          bindingId: BINDING_ID,
          workspaceRoot: '/managed/worktrees/task-1',
        },
        vi.fn()
      )
    ).resolves.toMatchObject({ ok: false, reason: 'session-mismatch' });
  });

  it('marks every unowned binding orphaned/recoverable after restart, even without a journal receipt', async () => {
    const harness = coordinator({ bindings: [binding()] });

    const result = await harness.instance.reconcile();
    expect(result).toMatchObject({
      ok: true,
      bindings: [
        {
          id: BINDING_ID,
          state: 'orphaned',
          recovery: 'unowned',
        },
      ],
    });
    expect(result.bindings?.[0]).not.toHaveProperty('ownerSessionId');
  });

  it('auto-finalizes a pending creation receipt when the persisted root owner exists after restart', async () => {
    const journal = journalStore({
      version: 1,
      creations: [
        {
          id: CREATION_ID,
          bindingId: BINDING_ID,
          projectId: 'project-1',
          worktreeRoot: '/managed/worktrees/task-1',
          createdAt: '2026-07-29T00:00:00.000Z',
        },
      ],
      removals: [],
    });
    const harness = coordinator({ sessions: [session()], bindings: [binding()], journal });

    const result = await harness.instance.reconcile();

    expect(result.bindings?.[0]).toMatchObject({
      state: 'ready',
      ownerSessionId: 'session-1',
    });
    expect(journal.snapshot().creations).toEqual([]);
  });

  it('clears a stale creation receipt and missing registry entry after abort side effects completed', async () => {
    const journal = journalStore({
      version: 1,
      creations: [
        {
          id: CREATION_ID,
          bindingId: BINDING_ID,
          projectId: 'project-1',
          worktreeRoot: '/managed/worktrees/task-1',
          createdAt: '2026-07-29T00:00:00.000Z',
        },
      ],
      removals: [],
    });
    const harness = coordinator({
      bindings: [binding({ state: 'missing' })],
      journal,
      pathExists: false,
    });

    await expect(harness.instance.reconcile()).resolves.toMatchObject({
      ok: true,
      bindings: [],
    });
    expect(harness.worktrees.finalizeMissingRemoval).toHaveBeenCalledWith(
      BINDING_ID,
      '/managed/worktrees/task-1'
    );
    expect(journal.snapshot().creations).toEqual([]);
  });

  it('preserves a failed create cleanup as recoverable instead of deleting evidence', async () => {
    const harness = coordinator({});
    harness.journal.save = vi.fn(async () => {
      throw new Error('journal unavailable');
    });
    harness.worktrees.remove.mockRejectedValueOnce(new Error('cleanup failed'));

    await expect(
      harness.instance.beginCreate({
        projectId: 'project-1',
        baseRef: 'HEAD',
        branchName: 'newcc/task-1',
      })
    ).resolves.toMatchObject({ ok: false, reason: 'cleanup-failed' });
    expect(harness.worktrees.bindings()).toHaveLength(1);
  });
});

describe('WorktreeTaskCoordinator authoritative delete', () => {
  it('publishes a durable fence before the active check and reopens creation only after rollback', async () => {
    let allowActiveCheck!: () => void;
    const activeCheckMayFinish = new Promise<void>((resolve) => {
      allowActiveCheck = resolve;
    });
    let activeCheckStarted!: () => void;
    const activeCheckDidStart = new Promise<void>((resolve) => {
      activeCheckStarted = resolve;
    });
    const harness = coordinator({ sessions: [session()], bindings: [binding()] });
    harness.usage.hasActiveAgent.mockImplementationOnce(async () => {
      activeCheckStarted();
      await activeCheckMayFinish;
      return true;
    });

    const deletion = harness.instance.deleteTask('session-1');
    await activeCheckDidStart;

    expect(harness.journal.snapshot().removals).toEqual([
      expect.objectContaining({ bindingId: BINDING_ID, stage: 'fenced' }),
    ]);
    expect(() => harness.gate.acquireRead(BINDING_ID)).toThrow(/removing/i);

    allowActiveCheck();
    await expect(deletion).resolves.toMatchObject({ ok: false, reason: 'task-active' });
    expect(harness.journal.snapshot().removals).toEqual([]);

    const lease = harness.gate.acquireRead(BINDING_ID);
    lease.release();
  });

  it('treats a workspace startup lease as active before the runtime registers itself', async () => {
    const gate = new WorktreeTaskGate();
    const startupLease = gate.acquireRead(BINDING_ID);
    const harness = coordinator({ sessions: [session()], bindings: [binding()], gate });

    await expect(harness.instance.deleteTask('session-1')).resolves.toMatchObject({
      ok: false,
      reason: 'task-active',
    });
    expect(harness.worktrees.remove).not.toHaveBeenCalled();

    startupLease.release();
    const nextLease = gate.acquireRead(BINDING_ID);
    nextLease.release();
  });

  it('keeps the gate closed until the durable active rollback finishes', async () => {
    const harness = coordinator({
      sessions: [session()],
      bindings: [binding()],
      hasActiveAgent: true,
    });
    const commitJournal = vi.mocked(harness.journal.save).getMockImplementation();
    let allowRollback!: () => void;
    const rollbackMayFinish = new Promise<void>((resolve) => {
      allowRollback = resolve;
    });
    let rollbackStarted!: () => void;
    const rollbackDidStart = new Promise<void>((resolve) => {
      rollbackStarted = resolve;
    });
    let saveCount = 0;
    vi.mocked(harness.journal.save).mockImplementation(async (next) => {
      saveCount += 1;
      if (saveCount === 2) {
        rollbackStarted();
        await rollbackMayFinish;
      }
      await commitJournal?.(next);
    });

    const deletion = harness.instance.deleteTask('session-1');
    await rollbackDidStart;

    expect(() => harness.gate.acquireRead(BINDING_ID)).toThrow(/removing/i);
    allowRollback();
    await expect(deletion).resolves.toMatchObject({ ok: false, reason: 'task-active' });

    const lease = harness.gate.acquireRead(BINDING_ID);
    lease.release();
  });

  it.each([
    ['Agent', { hasActiveAgent: true }],
    ['PTY', { hasActiveTerminal: true }],
  ] as const)('blocks removal in main while %s activity is present', async (_label, active) => {
    const harness = coordinator({ sessions: [session()], bindings: [binding()], ...active });

    await expect(harness.instance.deleteTask('session-1')).resolves.toMatchObject({
      ok: false,
      reason: 'task-active',
    });
    expect(harness.worktrees.remove).not.toHaveBeenCalled();
    expect(harness.database.deleteSession).not.toHaveBeenCalled();
  });

  it('persists removal authorization before directory deletion and keeps a receipt for DB cleanup retry', async () => {
    const harness = coordinator({ sessions: [session()], bindings: [binding()] });
    vi.mocked(harness.database.deleteSession).mockRejectedValueOnce(new Error('database locked'));
    harness.worktrees.remove.mockImplementationOnce(async () => {
      expect(harness.journal.snapshot().removals).toEqual([
        expect.objectContaining({ bindingId: BINDING_ID, stage: 'remove-authorized' }),
      ]);
    });

    const result = await harness.instance.deleteTask('session-1');

    expect(result).toMatchObject({
      ok: false,
      reason: 'partial-cleanup',
      worktreeRemoved: true,
    });
    expect(harness.worktrees.remove).toHaveBeenCalledWith(BINDING_ID);
    expect(harness.journal.snapshot().removals).toEqual([
      expect.objectContaining({
        sessionId: 'session-1',
        bindingId: BINDING_ID,
        stage: 'worktree-removed',
      }),
    ]);

    await expect(harness.instance.retryTaskRecordCleanup('session-1')).resolves.toEqual({
      ok: true,
      sessionId: 'session-1',
      worktreeRemoved: true,
    });
    expect(harness.journal.snapshot().removals).toEqual([]);
  });

  it('recovers a crash after remove but before receipt promotion without deleting a live path', async () => {
    const removal = {
      sessionId: 'session-1',
      bindingId: BINDING_ID,
      worktreeRoot: '/managed/worktrees/task-1',
      stage: 'fenced' as const,
      createdAt: '2026-07-29T00:00:00.000Z',
      updatedAt: '2026-07-29T00:00:00.000Z',
    };
    const missingPath = coordinator({
      sessions: [session()],
      journal: journalStore({ version: 1, creations: [], removals: [removal] }),
      pathExists: false,
    });
    await expect(missingPath.instance.retryTaskRecordCleanup('session-1')).resolves.toMatchObject({
      ok: true,
      worktreeRemoved: true,
    });

    const livePath = coordinator({
      sessions: [session()],
      journal: journalStore({ version: 1, creations: [], removals: [removal] }),
      pathExists: true,
    });
    await expect(livePath.instance.retryTaskRecordCleanup('session-1')).resolves.toMatchObject({
      ok: false,
      reason: 'removal-incomplete',
    });
    expect(livePath.database.deleteSession).not.toHaveBeenCalled();
  });

  it('keeps the tombstone and safely finishes when remove throws after deleting the path', async () => {
    const harness = coordinator({
      sessions: [session()],
      bindings: [binding()],
      pathExists: false,
    });
    harness.worktrees.remove.mockRejectedValueOnce(new Error('registry write failed'));

    await expect(harness.instance.deleteTask('session-1')).resolves.toEqual({
      ok: true,
      sessionId: 'session-1',
      worktreeRemoved: true,
    });
    expect(harness.worktrees.finalizeMissingRemoval).toHaveBeenCalledWith(
      BINDING_ID,
      '/managed/worktrees/task-1'
    );
    expect(harness.database.deleteSession).toHaveBeenCalledWith('session-1');
    expect(harness.journal.snapshot().removals).toEqual([]);
  });

  it('retains a failed removal tombstone and retries the side effect while the path remains', async () => {
    const harness = coordinator({
      sessions: [session()],
      bindings: [binding()],
      pathExists: true,
    });
    harness.worktrees.remove.mockRejectedValueOnce(new Error('git refused removal'));

    await expect(harness.instance.deleteTask('session-1')).resolves.toMatchObject({
      ok: false,
      reason: 'remove-failed',
    });
    expect(harness.journal.snapshot().removals).toEqual([
      expect.objectContaining({ sessionId: 'session-1', stage: 'remove-authorized' }),
    ]);

    await expect(harness.instance.deleteTask('session-1')).resolves.toEqual({
      ok: true,
      sessionId: 'session-1',
      worktreeRemoved: true,
    });
    expect(harness.worktrees.remove).toHaveBeenCalledTimes(2);
    expect(harness.journal.snapshot().removals).toEqual([]);
  });

  it('never replays an authorized removal for a mismatched binding', async () => {
    const journal = journalStore({
      version: 1,
      creations: [],
      removals: [
        {
          sessionId: 'session-1',
          bindingId: BINDING_ID,
          worktreeRoot: '/managed/worktrees/task-1',
          stage: 'remove-authorized',
          createdAt: '2026-07-29T00:00:00.000Z',
          updatedAt: '2026-07-29T00:01:00.000Z',
        },
      ],
    });
    const harness = coordinator({
      sessions: [session()],
      bindings: [binding({ worktreeRoot: '/managed/worktrees/other-task' })],
      journal,
      pathExists: true,
    });

    await expect(harness.instance.retryTaskRecordCleanup('session-1')).resolves.toMatchObject({
      ok: false,
      reason: 'removal-incomplete',
    });
    expect(harness.worktrees.remove).not.toHaveBeenCalled();
    expect(harness.database.deleteSession).not.toHaveBeenCalled();
  });
});
