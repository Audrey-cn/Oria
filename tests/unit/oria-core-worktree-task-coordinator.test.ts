import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorktreeTaskGate } from '../../electron/modules/worktree/task-gate';
import type { OriaCoreProjectRef } from '../../electron/modules/oria-engine/service-types';
import type { CreateManagedWorktreeRequest } from '../../electron/modules/worktree/types';

// Only the synthetic roots lack a Git checkout. The rollback integration
// exercise below must still use the real child process for its temporary repo.
const currentBranch = vi.hoisted(() => vi.fn(async () => ({ stdout: 'HEAD\n', stderr: '' })));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const run = promisify(actual.execFile);
  return {
    ...actual,
    execFile: Object.assign(vi.fn(actual.execFile), {
      [promisify.custom]: (
        command: string,
        args: string[],
        options: import('node:child_process').ExecFileOptionsWithStringEncoding
      ) => {
        if (command === 'git' && ['/repo', '/canonical/repo'].includes(args[1])) {
          expect(args).toEqual(['-C', args[1], 'rev-parse', '--abbrev-ref', 'HEAD']);
          return currentBranch();
        }
        return run(command, args, options);
      },
    }),
  };
});

const settings = vi.hoisted(() => ({ gitBranchPrefix: undefined as unknown }));
vi.mock('../../electron/modules/session-store/service', () => ({
  sessionStore: { getSettings: () => ({ ...settings }) },
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/user-data' },
}));

const project: OriaCoreProjectRef = {
  id: 'p_repo',
  path: '/repo',
  profile: 'work',
  isAuto: false,
};
const binding = {
  id: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
  repoRoot: '/repo',
  gitCommonDir: '/repo/.git',
  worktreeRoot: '/managed/worktree-1',
  branch: 'oria/task-abcdefgh',
  baseRef: 'HEAD',
  baseHead: 'a'.repeat(40),
  head: 'a'.repeat(40),
  state: 'ready' as const,
  createdAt: '2026-08-13T00:00:00.000Z',
  updatedAt: '2026-08-13T00:00:00.000Z',
};
const owner = { profile: 'work', storedSessionId: 'stored-1' };
const bindingProject = { profile: 'work', projectId: 'p_repo' };

function setup(overrides: Record<string, unknown> = {}) {
  let journal = { version: 1 as const, creations: [] as any[], removals: [] as any[] };
  const worktrees = {
    create: vi.fn(async (_request: CreateManagedWorktreeRequest) => ({ ...binding })),
    bindOwner: vi.fn(async () => undefined),
    list: vi.fn(async () => [{ ...binding, owner }]),
    reconcile: vi.fn(async () => [{ ...binding, owner }]),
    remove: vi.fn(async () => undefined),
    rollbackCreation: vi.fn(async () => ({ worktreeRemoved: true as const, branchRemoved: true })),
    finalizeMissingRemoval: vi.fn(async () => undefined),
  };
  const oriaCore = {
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
    durableSessionExists: vi.fn(async () => true),
    hasActiveSessionTree: vi.fn(async () => false),
    resolveManagedSessionOwner: vi.fn(async () => owner),
  };
  const journalStore = {
    load: vi.fn(async () => structuredClone(journal)),
    save: vi.fn(async (next: typeof journal) => {
      journal = structuredClone(next);
    }),
  };
  const options = {
    oriaCore,
    worktrees,
    journal: journalStore,
    gate: new WorktreeTaskGate(),
    terminalUsage: { hasActiveTerminal: vi.fn(async () => false) },
    pathExists: vi.fn(async () => true),
    createId: vi.fn(() => 'df97a15b-e40a-4387-81c7-c219bce058af'),
    createBranchSuffix: vi.fn(() => 'abcdefgh'),
    now: () => '2026-08-13T00:00:00.000Z',
    ...overrides,
  };
  return {
    options,
    worktrees,
    oriaCore,
    journalStore,
    getJournal: () => journal,
    setJournal: (next: typeof journal) => {
      journal = structuredClone(next);
    },
  };
}

describe('OriaCoreWorktreeTaskCoordinator', () => {
  it('passes the requested curated guidance into managed session creation', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project,
      skillCreationMode: 'curated',
    });
    expect(context.oriaCore.createManagedSession).toHaveBeenCalledWith(
      41,
      expect.objectContaining({ workbenchStyle: true, skillCreationMode: 'curated' })
    );
  });
  beforeEach(() => {
    settings.gitBranchPrefix = undefined;
  });

  it('creates and durably binds one Hermes worktree task', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    const coordinator = new OriaCoreWorktreeTaskCoordinator(context.options);

    const created = await coordinator.createTask({ ownerId: 41, project });

    expect(context.worktrees.create).toHaveBeenCalledWith({
      repoRoot: '/repo',
      baseRef: 'HEAD',
      branchName: 'oria/task-abcdefgh',
    });
    expect(context.oriaCore.createManagedSession).toHaveBeenCalledWith(41, {
      workbenchStyle: true,
      cwd: '/managed/worktree-1',
      gitCommonDir: '/repo/.git',
      projectId: 'p_repo',
      profile: 'work',
    });
    expect(created).toMatchObject({
      ok: true,
      publicSessionId: 'public-1',
      owner,
      binding: { id: binding.id, owner },
    });
    expect(context.worktrees.bindOwner).toHaveBeenCalledWith(binding.id, owner, bindingProject);
    expect(context.getJournal().creations).toEqual([]);
  });

  it('fails before creating a worktree when reading the current branch fails', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    currentBranch.mockRejectedValueOnce(new Error('unreadable HEAD'));
    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project,
    });
    expect(result).toEqual({ ok: false, reason: 'create-failed', error: 'unreadable HEAD' });
    expect(context.worktrees.create).not.toHaveBeenCalled();
    expect(context.oriaCore.createManagedSession).not.toHaveBeenCalled();
  });

  it('creates from the canonical Hermes root when the visible project path is an alias', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.resolveProject.mockResolvedValue({
      profile: 'work',
      projectId: 'p_repo',
      root: '/canonical/repo',
      isAuto: false,
    });
    const coordinator = new OriaCoreWorktreeTaskCoordinator(context.options);

    currentBranch.mockResolvedValueOnce({ stdout: 'feature/base\n', stderr: '' });
    const created = await coordinator.createTask({
      ownerId: 41,
      project: { ...project, path: '/visible/repo-alias' },
    });

    expect(created).toMatchObject({ ok: true, publicSessionId: 'public-1' });
    expect(context.worktrees.create).toHaveBeenCalledWith({
      repoRoot: '/canonical/repo',
      baseRef: 'feature/base',
      branchName: 'oria/task-abcdefgh',
    });
  });

  it.each([
    ['newcc/', 'newcc/task-abcdefgh'],
    ['team/feature/', 'team/feature/task-abcdefgh'],
    [' release.v2/ ', 'release.v2/task-abcdefgh'],
    ['/team//bad name/../.hidden/ref.lock/', 'team/bad-name/-/hidden/ref/task-abcdefgh'],
    ['-team/unsafe~^:?*[\\branch/', 'team/unsafe-------branch/task-abcdefgh'],
    ['--/team/', 'team/task-abcdefgh'],
    ['team.lock.lock/', 'team/task-abcdefgh'],
    ['team/@{draft}/', 'team/--draft-/task-abcdefgh'],
    ['', 'oria/task-abcdefgh'],
    ['   ', 'oria/task-abcdefgh'],
    ['...///', 'oria/task-abcdefgh'],
    [null, 'oria/task-abcdefgh'],
  ])('uses a safe persisted prefix %j for Hermes task branches', async (prefix, branchName) => {
    settings.gitBranchPrefix = prefix;
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project,
    });

    expect(result).toMatchObject({ ok: true });
    expect(context.worktrees.create).toHaveBeenCalledWith({
      repoRoot: '/repo',
      baseRef: 'HEAD',
      branchName,
    });
    const actualBranch = context.worktrees.create.mock.calls[0][0].branchName;
    expect(
      execFileSync('git', ['check-ref-format', '--branch', actualBranch], {
        encoding: 'utf8',
      }).trim()
    ).toBe(branchName);
  });

  it('uses an injected branch prefix reader instead of the default desktop settings', async () => {
    settings.gitBranchPrefix = 'desktop/';
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup({ getGitBranchPrefix: () => 'injected/' });

    await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({ ownerId: 41, project });

    expect(context.worktrees.create).toHaveBeenCalledWith(
      expect.objectContaining({ branchName: 'injected/task-abcdefgh' })
    );
  });

  it('removes the real worktree and team branch after Hermes session creation fails', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const { ManagedWorktreeService } = await import('../../electron/modules/worktree/service');
    const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-prefix-rollback-'));
    try {
      const repoRoot = path.join(temporaryRoot, 'repo');
      const worktrees = new ManagedWorktreeService({
        managedRoot: path.join(temporaryRoot, 'managed'),
      });
      await mkdir(repoRoot);
      const git = (args: string[]) =>
        execFileSync('git', ['-C', repoRoot, ...args], {
          encoding: 'utf8',
          timeout: 15_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      git(['init', '-b', 'main']);
      git(['config', 'user.email', 'worktree-test@example.invalid']);
      git(['config', 'user.name', 'NewCC Worktree Test']);
      await writeFile(path.join(repoRoot, 'README.md'), 'initial\n', 'utf8');
      git(['add', 'README.md']);
      git(['commit', '-m', 'initial']);
      const context = setup({ worktrees, getGitBranchPrefix: () => 'team/' });
      context.oriaCore.resolveProject.mockResolvedValue({
        profile: 'work',
        projectId: 'p_repo',
        root: repoRoot,
        isAuto: false,
      });
      context.oriaCore.createManagedSession.mockRejectedValue(
        new Error('Oria Core session failed')
      );

      const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
        ownerId: 41,
        project,
      });

      expect(result).toMatchObject({
        ok: false,
        reason: 'create-failed',
        error: 'Oria Core session failed',
        worktreeRemoved: true,
      });
      await expect(worktrees.list()).resolves.toEqual([]);
      expect(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
      expect(git(['branch', '--list', 'team/task-abcdefgh'])).toBe('');
      expect(context.getJournal().creations).toEqual([]);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  it('reads updated branch settings for the next task without changing an existing binding', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    const coordinator = new OriaCoreWorktreeTaskCoordinator(context.options);

    await coordinator.createTask({ ownerId: 41, project });
    settings.gitBranchPrefix = 'updated/';
    await coordinator.createTask({ ownerId: 41, project });

    expect(context.worktrees.create.mock.calls.map(([request]) => request.branchName)).toEqual([
      'oria/task-abcdefgh',
      'updated/task-abcdefgh',
    ]);
  });

  it.each([
    ['project id', { projectId: 'p_other' }],
    ['profile', { profile: 'other' }],
    ['auto-project status', { isAuto: true }],
  ])('rejects a resolved project with a mismatched %s identity field', async (_label, mismatch) => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.resolveProject.mockResolvedValue({
      profile: 'work',
      projectId: 'p_repo',
      root: '/canonical/repo',
      isAuto: false,
      ...mismatch,
    });

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project: { ...project, path: '/visible/repo-alias' },
    });

    expect(result).toEqual({ ok: false, reason: 'project-missing' });
    expect(context.worktrees.create).not.toHaveBeenCalled();
  });

  it('serializes duplicate creates for the same project', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    let active = 0;
    let maxActive = 0;
    const context = setup();
    context.worktrees.create.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      return { ...binding, id: active ? `${binding.id.slice(0, -1)}1` : binding.id };
    });
    const coordinator = new OriaCoreWorktreeTaskCoordinator(context.options);

    await Promise.all([
      coordinator.createTask({ ownerId: 41, project }),
      coordinator.createTask({ ownerId: 41, project }),
    ]);

    expect(maxActive).toBe(1);
  });

  it('rolls back worktree creation when Hermes session creation fails', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.createManagedSession.mockRejectedValue(new Error('session failed'));
    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project,
    });

    expect(result).toMatchObject({ ok: false, reason: 'create-failed', worktreeRemoved: true });
    expect(context.worktrees.rollbackCreation).toHaveBeenCalledWith(binding.id);
  });

  it('deletes the created durable session when owner receipt persistence fails', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.journalStore.save
      .mockImplementationOnce(async (next: any) => {
        context
          .getJournal()
          .creations.splice(0, context.getJournal().creations.length, ...next.creations);
      })
      .mockRejectedValueOnce(new Error('owner receipt failed'))
      .mockImplementation(async () => undefined);

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project,
    });

    expect(result).toMatchObject({ ok: false, reason: 'create-failed', worktreeRemoved: true });
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledWith(41, owner);
    expect(context.worktrees.rollbackCreation).toHaveBeenCalledWith(binding.id);
  });

  it('persists cleanup-failed when owner binding and compensation both fail', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.worktrees.bindOwner.mockRejectedValue(new Error('registry full'));
    context.oriaCore.deleteDurableSession.mockRejectedValue(new Error('session cleanup failed'));
    context.worktrees.rollbackCreation.mockRejectedValue(new Error('worktree cleanup failed'));

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).createTask({
      ownerId: 41,
      project,
    });

    expect(result).toMatchObject({ ok: false, reason: 'cleanup-failed', owner });
    expect(context.getJournal().creations).toEqual([
      expect.objectContaining({ bindingId: binding.id, owner, cleanupFailed: true }),
    ]);
  });

  it.each([
    [
      'owner mismatch',
      { resolvedOwner: { profile: 'work', storedSessionId: 'other' } },
      'owner-mismatch',
    ],
    [
      'profile mismatch',
      { resolvedOwner: { profile: 'other', storedSessionId: 'stored-1' } },
      'owner-mismatch',
    ],
    ['active tree', { active: true }, 'task-active'],
    ['active terminal', { terminal: true }, 'task-active'],
    ['dirty binding', { state: 'dirty' }, 'binding-not-ready'],
    ['missing binding', { state: 'missing' }, 'binding-not-ready'],
    ['orphaned binding', { state: 'orphaned' }, 'binding-not-ready'],
  ])('rejects deletion for %s', async (_label, variant: any, expectedReason) => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.resolveManagedSessionOwner.mockResolvedValue(variant.resolvedOwner ?? owner);
    context.oriaCore.hasActiveSessionTree.mockResolvedValue(variant.active ?? false);
    context.options.terminalUsage.hasActiveTerminal.mockResolvedValue(variant.terminal ?? false);
    context.worktrees.reconcile.mockResolvedValue([
      { ...binding, state: variant.state ?? 'ready', owner },
    ]);

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 41,
      sessionId: 'public-1',
      bindingId: binding.id,
    });

    expect(result).toMatchObject({ ok: false, reason: expectedReason });
    expect(context.worktrees.remove).not.toHaveBeenCalled();
  });

  it('rejects a public session that does not map to the binding durable owner', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.resolveManagedSessionOwner.mockResolvedValue({
      profile: 'work',
      storedSessionId: 'stored-other',
    });

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 41,
      sessionId: 'authorized-but-unrelated-public-session',
      bindingId: binding.id,
    });

    expect(result).toMatchObject({ ok: false, reason: 'owner-mismatch' });
    expect(context.oriaCore.resolveManagedSessionOwner).toHaveBeenCalledWith(
      41,
      'authorized-but-unrelated-public-session'
    );
    expect(context.worktrees.remove).not.toHaveBeenCalled();
  });

  it('blocks deletion while a worktree reader lease is active', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const gate = new WorktreeTaskGate();
    const reader = gate.acquireRead(binding.id);
    const context = setup({ gate });
    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 41,
      sessionId: 'public-1',
      bindingId: binding.id,
    });
    reader.release();

    expect(result).toMatchObject({ ok: false, reason: 'task-active' });
  });

  it('persists worktree-removed before deleting the durable session and preserves the branch', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.deleteDurableSession.mockImplementation(async () => {
      expect(context.getJournal().removals[0]).toMatchObject({ stage: 'worktree-removed', owner });
    });

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 41,
      sessionId: 'public-1',
      bindingId: binding.id,
    });

    expect(result).toMatchObject({ ok: true, worktreeRemoved: true });
    expect(context.worktrees.remove).toHaveBeenCalledWith(binding.id);
    expect(context.worktrees.rollbackCreation).not.toHaveBeenCalled();
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledWith(41, owner);
  });

  it('deletes a clean recovered durable task after relaunch without a live owner map', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const recoveredOwner = { profile: null, storedSessionId: 'fake-stored-3' };
    const context = setup();
    context.oriaCore.resolveManagedSessionOwner.mockResolvedValue(recoveredOwner);
    context.worktrees.reconcile.mockResolvedValue([
      { ...binding, owner: recoveredOwner, project: { profile: null, projectId: 'p_repo' } },
    ]);

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 1,
      sessionId: 'fake-stored-3',
      bindingId: binding.id,
    });

    expect(result).toMatchObject({ ok: true, owner: recoveredOwner, worktreeRemoved: true });
    expect(context.oriaCore.resolveManagedSessionOwner).toHaveBeenCalledWith(1, 'fake-stored-3');
    expect(context.oriaCore.hasActiveSessionTree).toHaveBeenCalledWith(recoveredOwner);
    expect(context.worktrees.remove).toHaveBeenCalledWith(binding.id);
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledWith(1, recoveredOwner);
  });

  it.each([
    ['wrong profile', { profile: 'other', storedSessionId: 'fake-stored-3' }],
    ['wrong stored id', { profile: null, storedSessionId: 'fake-stored-other' }],
  ])('rejects recovered durable deletion with %s', async (_label, resolvedOwner) => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const recoveredOwner = { profile: null, storedSessionId: 'fake-stored-3' };
    const context = setup();
    context.oriaCore.resolveManagedSessionOwner.mockResolvedValue(resolvedOwner);
    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner: recoveredOwner }]);

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 1,
      sessionId: 'fake-stored-3',
      bindingId: binding.id,
    });

    expect(result).toMatchObject({ ok: false, reason: 'owner-mismatch' });
    expect(context.worktrees.remove).not.toHaveBeenCalled();
  });

  it('retries session deletion without removing the worktree twice', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.oriaCore.deleteDurableSession.mockRejectedValueOnce(new Error('session delete failed'));
    const coordinator = new OriaCoreWorktreeTaskCoordinator(context.options);
    const request = { ownerId: 41, sessionId: 'public-1', bindingId: binding.id };
    await expect(coordinator.deleteTask(request)).resolves.toMatchObject({
      ok: false,
      reason: 'partial-cleanup',
      worktreeRemoved: true,
    });

    await expect(coordinator.retryCleanup(request)).resolves.toMatchObject({ ok: true });
    expect(context.worktrees.remove).toHaveBeenCalledTimes(1);
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledTimes(2);
  });

  it('completes retry without a second delete when the durable session is already absent', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [],
      removals: [
        {
          sessionId: 'public-1',
          bindingId: binding.id,
          worktreeRoot: binding.worktreeRoot,
          owner,
          stage: 'worktree-removed',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:01:00.000Z',
        },
      ],
    });
    context.oriaCore.durableSessionExists.mockResolvedValue(false);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).retryCleanup({
        ownerId: 41,
        sessionId: 'public-1',
        bindingId: binding.id,
      })
    ).resolves.toMatchObject({ ok: true, worktreeRemoved: true });
    expect(context.oriaCore.deleteDurableSession).not.toHaveBeenCalled();
    expect(context.getJournal().removals).toEqual([]);
  });

  it('blocks cleanup and preserves its receipt when durable existence lookup fails', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    const removal = {
      sessionId: 'public-1',
      bindingId: binding.id,
      worktreeRoot: binding.worktreeRoot,
      owner,
      stage: 'worktree-removed' as const,
      createdAt: '2026-08-13T00:00:00.000Z',
      updatedAt: '2026-08-13T00:01:00.000Z',
    };
    context.setJournal({ version: 1, creations: [], removals: [removal] });
    context.oriaCore.durableSessionExists.mockRejectedValue(new Error('lookup failed'));

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).retryCleanup({
        ownerId: 41,
        sessionId: 'public-1',
        bindingId: binding.id,
      })
    ).resolves.toMatchObject({ ok: false, reason: 'partial-cleanup', error: 'lookup failed' });
    expect(context.oriaCore.deleteDurableSession).not.toHaveBeenCalled();
    expect(context.getJournal().removals).toEqual([removal]);
  });

  it('recovers remove-authorized when the binding and authorized worktree path are already gone', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [],
      removals: [
        {
          sessionId: 'public-1',
          bindingId: binding.id,
          worktreeRoot: binding.worktreeRoot,
          owner,
          stage: 'remove-authorized',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:01:00.000Z',
        },
      ],
    });
    context.worktrees.reconcile.mockResolvedValue([]);
    context.options.pathExists.mockResolvedValue(false);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).retryCleanup({
        ownerId: 41,
        sessionId: 'public-1',
        bindingId: binding.id,
      })
    ).resolves.toMatchObject({ ok: true, worktreeRemoved: true });
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledWith(41, owner);
  });

  it('startup reconcile completes an authorized missing removal without public-session retry auth', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [],
      removals: [
        {
          sessionId: 'stale-public-id',
          bindingId: binding.id,
          worktreeRoot: binding.worktreeRoot,
          owner,
          stage: 'remove-authorized',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:01:00.000Z',
        },
      ],
    });
    context.worktrees.reconcile.mockResolvedValue([]);
    context.options.pathExists.mockResolvedValue(false);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile(41)
    ).resolves.toMatchObject({ ok: true, bindings: [] });
    expect(context.worktrees.finalizeMissingRemoval).toHaveBeenCalledWith(
      binding.id,
      binding.worktreeRoot
    );
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledWith(41, owner);
    expect(context.oriaCore.resolveManagedSessionOwner).not.toHaveBeenCalled();
    expect(context.getJournal().removals).toEqual([]);
  });

  it('startup reconcile clears a worktree-removed receipt when its durable session is already absent', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [],
      removals: [
        {
          sessionId: 'stale-public-id',
          bindingId: binding.id,
          worktreeRoot: binding.worktreeRoot,
          owner,
          stage: 'worktree-removed',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:01:00.000Z',
        },
      ],
    });
    context.worktrees.reconcile.mockResolvedValue([]);
    context.oriaCore.durableSessionExists.mockResolvedValue(false);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile(41)
    ).resolves.toMatchObject({ ok: true, bindings: [] });
    expect(context.oriaCore.deleteDurableSession).not.toHaveBeenCalled();
    expect(context.getJournal().removals).toEqual([]);
  });

  it('never treats a fenced missing binding as an authorized completed removal', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [],
      removals: [
        {
          sessionId: 'public-1',
          bindingId: binding.id,
          worktreeRoot: binding.worktreeRoot,
          owner,
          stage: 'fenced',
          createdAt: '2026-08-13T00:00:00.000Z',
          updatedAt: '2026-08-13T00:01:00.000Z',
        },
      ],
    });
    context.worktrees.reconcile.mockResolvedValue([]);
    context.options.pathExists.mockResolvedValue(false);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).retryCleanup({
        ownerId: 41,
        sessionId: 'public-1',
        bindingId: binding.id,
      })
    ).resolves.toMatchObject({ ok: false, reason: 'stale-receipt' });
    expect(context.oriaCore.deleteDurableSession).not.toHaveBeenCalled();
  });

  it('finalizes a missing binding when worktree removal fails after deleting the path', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.worktrees.remove.mockRejectedValue(new Error('registry write failed'));
    context.options.pathExists.mockResolvedValue(false);

    const result = await new OriaCoreWorktreeTaskCoordinator(context.options).deleteTask({
      ownerId: 41,
      sessionId: 'public-1',
      bindingId: binding.id,
    });

    expect(result).toMatchObject({ ok: true, worktreeRemoved: true });
    expect(context.worktrees.finalizeMissingRemoval).toHaveBeenCalledWith(
      binding.id,
      binding.worktreeRoot
    );
    expect(context.oriaCore.deleteDurableSession).toHaveBeenCalledWith(41, owner);
  });

  it('reconciles unowned resources without deleting them', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner: undefined }]);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile()
    ).resolves.toMatchObject({
      ok: true,
      bindings: [
        expect.objectContaining({ id: binding.id, state: 'orphaned', recovery: 'unowned' }),
      ],
    });
    expect(context.worktrees.remove).not.toHaveBeenCalled();
  });

  it('surfaces a pending ownerless creation receipt as explicit cleanup-failed recovery', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [
        {
          id: 'df97a15b-e40a-4387-81c7-c219bce058af',
          bindingId: binding.id,
          projectId: 'p_repo',
          worktreeRoot: binding.worktreeRoot,
          createdAt: '2026-08-13T00:00:00.000Z',
        },
      ],
      removals: [],
    });
    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner: undefined }]);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile()
    ).resolves.toMatchObject({
      ok: false,
      reason: 'cleanup-failed',
      bindings: [
        expect.objectContaining({ id: binding.id, state: 'orphaned', recovery: 'unowned' }),
      ],
    });
    expect(context.getJournal().creations).toHaveLength(1);
    expect(context.worktrees.remove).not.toHaveBeenCalled();
  });

  it('consumes a creation receipt after exact owner binding and durable session both exist', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [
        {
          id: 'df97a15b-e40a-4387-81c7-c219bce058af',
          bindingId: binding.id,
          projectId: 'p_repo',
          worktreeRoot: binding.worktreeRoot,
          owner,
          createdAt: '2026-08-13T00:00:00.000Z',
        },
      ],
      removals: [],
    });

    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner, project: bindingProject }]);
    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile()
    ).resolves.toMatchObject({ ok: true, bindings: [expect.objectContaining({ id: binding.id })] });
    expect(context.getJournal().creations).toEqual([]);
  });

  it('preserves a creation receipt whose immutable worktree path mismatches its binding', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [
        {
          id: 'df97a15b-e40a-4387-81c7-c219bce058af',
          bindingId: binding.id,
          projectId: 'p_repo',
          worktreeRoot: '/managed/forged-path',
          owner,
          createdAt: '2026-08-13T00:00:00.000Z',
        },
      ],
      removals: [],
    });
    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner, project: bindingProject }]);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile()
    ).resolves.toMatchObject({
      ok: false,
      reason: 'cleanup-failed',
      bindings: [expect.objectContaining({ id: binding.id, state: 'orphaned' })],
    });
    expect(context.getJournal().creations).toHaveLength(1);
  });

  it('preserves an equivalent but noncanonical immutable worktree path as tampered', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [
        {
          id: 'df97a15b-e40a-4387-81c7-c219bce058af',
          bindingId: binding.id,
          projectId: 'p_repo',
          worktreeRoot: '/managed/x/../worktree-1',
          owner,
          createdAt: '2026-08-13T00:00:00.000Z',
        },
      ],
      removals: [],
    });
    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner, project: bindingProject }]);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile()
    ).resolves.toMatchObject({
      ok: false,
      reason: 'cleanup-failed',
      bindings: [
        expect.objectContaining({
          id: binding.id,
          state: 'orphaned',
          recovery: 'creation-mismatch',
        }),
      ],
    });
    expect(context.getJournal().creations).toHaveLength(1);
  });

  it('preserves a creation receipt whose project identity mismatches its binding', async () => {
    const { OriaCoreWorktreeTaskCoordinator } =
      await import('../../electron/modules/worktree/oria-core-task-coordinator');
    const context = setup();
    context.setJournal({
      version: 1,
      creations: [
        {
          id: 'df97a15b-e40a-4387-81c7-c219bce058af',
          bindingId: binding.id,
          projectId: 'p_stale',
          worktreeRoot: binding.worktreeRoot,
          owner,
          createdAt: '2026-08-13T00:00:00.000Z',
        },
      ],
      removals: [],
    });
    context.worktrees.reconcile.mockResolvedValue([{ ...binding, owner, project: bindingProject }]);

    await expect(
      new OriaCoreWorktreeTaskCoordinator(context.options).reconcile()
    ).resolves.toMatchObject({
      ok: false,
      reason: 'cleanup-failed',
      bindings: [expect.objectContaining({ id: binding.id, state: 'orphaned' })],
    });
    expect(context.getJournal().creations).toHaveLength(1);
  });
});
