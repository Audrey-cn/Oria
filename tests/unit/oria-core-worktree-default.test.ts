import { describe, expect, it, vi } from 'vitest';
import type { OriaCoreRuntimeService } from '../../electron/modules/oria-engine/service-types';

const worktreeService = vi.hoisted(() => ({
  create: vi.fn(async () => ({
    id: 'binding-1',
    repoRoot: '/repo',
    gitCommonDir: '/repo/.git',
    worktreeRoot: '/managed/worktree-1',
    branch: 'oria/task-ffffffff',
    baseRef: 'HEAD',
    baseHead: 'a'.repeat(40),
    head: 'a'.repeat(40),
    state: 'ready' as const,
    createdAt: '2026-08-13T00:00:00.000Z',
    updatedAt: '2026-08-13T00:00:00.000Z',
  })),
  bindOwner: vi.fn(async () => undefined),
  list: vi.fn(async () => []),
  reconcile: vi.fn(async () => []),
  remove: vi.fn(async () => undefined),
  rollbackCreation: vi.fn(async () => ({ worktreeRemoved: true as const, branchRemoved: true })),
  finalizeMissingRemoval: vi.fn(async () => undefined),
}));

const git = vi.hoisted(() => vi.fn(async () => ({ stdout: 'main\n', stderr: '' })));
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util');
  return {
    ...(await importOriginal<typeof import('node:child_process')>()),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: git }),
  };
});

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const patched = {
    ...actual,
    randomBytes: vi.fn((size: number) => Buffer.alloc(size, 255)),
    randomUUID: vi.fn(() => 'df97a15b-e40a-4387-81c7-c219bce058af'),
  };
  return { ...patched, default: patched };
});

vi.mock('../../electron/modules/worktree/default', () => ({
  getDefaultManagedWorktreeRoot: vi.fn(() => '/managed'),
  getDefaultManagedWorktreeService: vi.fn(() => worktreeService),
  getDefaultManagedWorktreeBranchPrefix: vi.fn(() => undefined),
}));

vi.mock('../../electron/modules/worktree/task-journal', () => ({
  FileWorktreeTaskCoordinatorJournalStore: class {
    async load() {
      return { version: 1 as const, creations: [], removals: [] };
    }

    async save() {}
  },
}));

vi.mock('../../electron/modules/worktree/task-gate', () => ({
  getDefaultWorktreeTaskGate: vi.fn(() => ({})),
}));

vi.mock('../../electron/modules/terminal/service', () => ({
  terminalService: { hasActiveSessionInWorkspace: vi.fn(async () => false) },
}));

describe('default Hermes worktree task coordinator', () => {
  it('creates a valid eight-character lowercase alphanumeric branch suffix from fixed random bytes', async () => {
    const { createDefaultOriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-default');
    const service = {
      resolveProject: vi.fn(async () => ({
        profile: 'work',
        projectId: 'p_repo',
        root: '/repo',
        isAuto: false,
      })),
      createManagedSession: vi.fn(async () => ({
        publicSessionId: 'public-1',
        storedSessionId: 'stored-1',
      })),
      deleteDurableSession: vi.fn(async () => undefined),
      resolveManagedSessionOwner: vi.fn(async () => ({
        profile: 'work',
        storedSessionId: 'stored-1',
      })),
      durableSessionExists: vi.fn(async () => true),
      hasActiveSessionTree: vi.fn(async () => false),
    } as unknown as OriaCoreRuntimeService;

    const result = await createDefaultOriaCoreWorktreeTaskCoordinator(service).createTask({
      ownerId: 41,
      project: { id: 'p_repo', path: '/repo', profile: 'work', isAuto: false },
    });

    expect(result).toMatchObject({ ok: true });
    expect(git).toHaveBeenCalledExactlyOnceWith(
      'git',
      ['-C', '/repo', 'rev-parse', '--abbrev-ref', 'HEAD'],
      expect.any(Object)
    );
    expect(worktreeService.create).toHaveBeenCalledWith(
      expect.objectContaining({ baseRef: 'main', branchName: 'oria/task-ffffffff' })
    );
  });
});
