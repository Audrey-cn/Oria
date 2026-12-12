import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
  });
  return stdout.trim();
}

async function gitRefExists(cwd: string, ref: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['show-ref', '--verify', '--quiet', ref], { cwd, timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

async function createTemporaryRepository() {
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-service-'));
  temporaryRoots.push(temporaryRoot);
  const repoRoot = path.join(temporaryRoot, 'repo');
  const managedRoot = path.join(temporaryRoot, 'managed');
  await mkdir(repoRoot);
  await runGit(repoRoot, ['init', '-b', 'main']);
  await runGit(repoRoot, ['config', 'user.email', 'worktree-test@example.invalid']);
  await runGit(repoRoot, ['config', 'user.name', 'NewCC Worktree Test']);
  await runGit(repoRoot, ['config', 'core.autocrlf', 'false']);
  await runGit(repoRoot, ['config', 'core.eol', 'lf']);
  await writeFile(path.join(repoRoot, 'README.md'), 'initial\n', 'utf8');
  await runGit(repoRoot, ['add', 'README.md']);
  await runGit(repoRoot, ['commit', '-m', 'initial']);
  return { temporaryRoot, repoRoot, managedRoot };
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((temporaryRoot) => rm(temporaryRoot, { recursive: true, force: true }))
  );
});

describe('ManagedWorktreeService', () => {
  it('creates a managed worktree and persists a canonical binding', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });

    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/managed-one',
    });

    const canonicalRepoRoot = await realpath(repoRoot);
    const canonicalManagedRoot = await realpath(managedRoot);
    expect(binding).toMatchObject({
      repoRoot: canonicalRepoRoot,
      branch: 'codex/managed-one',
      baseRef: 'HEAD',
      state: 'ready',
    });
    expect(binding.worktreeRoot.startsWith(`${canonicalManagedRoot}${path.sep}`)).toBe(true);
    expect(await readFile(path.join(binding.worktreeRoot, 'README.md'), 'utf8')).toBe('initial\n');
    expect(await runGit(binding.worktreeRoot, ['branch', '--show-current'])).toBe(
      'codex/managed-one'
    );

    const restoredService = new ManagedWorktreeService({ managedRoot });
    await expect(restoredService.list()).resolves.toEqual([binding]);
  });

  it('migrates version 1 bindings without a Hermes durable owner', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/ownerless-v1',
    });

    const restored = await new ManagedWorktreeService({ managedRoot }).list();
    expect(restored).toHaveLength(1);
    expect(restored[0].id).toBe(binding.id);
    expect(restored[0].owner).toBeUndefined();
  });

  it('atomically binds and round-trips a Hermes durable owner', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/durable-owner',
    });

    await service.bindOwner(
      binding.id,
      { profile: 'work', storedSessionId: 'stored-1' },
      { profile: 'work', projectId: 'p_repo' }
    );

    await expect(new ManagedWorktreeService({ managedRoot }).list()).resolves.toEqual([
      {
        ...binding,
        owner: { profile: 'work', storedSessionId: 'stored-1' },
        project: { profile: 'work', projectId: 'p_repo' },
      },
    ]);
  });

  it.each([
    { profile: '', storedSessionId: 'stored-1' },
    { profile: 'work\u0000other', storedSessionId: 'stored-1' },
    { profile: 'work', storedSessionId: '' },
    { profile: 'work', storedSessionId: 'stored\nother' },
  ])('fails closed on an invalid persisted Hermes owner %#', async (owner) => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    await service.create({ repoRoot, baseRef: 'HEAD', branchName: 'codex/invalid-owner' });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ owner?: unknown }>;
    };
    registry.bindings[0].owner = owner;
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(new ManagedWorktreeService({ managedRoot }).list()).rejects.toThrow(
      'Invalid managed worktree registry.'
    );
  });

  it('fails closed when any raw binding field has an invalid type', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    await service.create({ repoRoot, baseRef: 'HEAD', branchName: 'codex/invalid-binding' });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ state: unknown }>;
    };
    registry.bindings[0].state = 41;
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(new ManagedWorktreeService({ managedRoot }).list()).rejects.toThrow(
      'Invalid managed worktree registry.'
    );
  });

  it('rejects an invalid branch before creating a worktree', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });

    await expect(
      service.create({ repoRoot, baseRef: 'HEAD', branchName: '--force' })
    ).rejects.toThrow('Invalid branch name.');
    await expect(service.list()).resolves.toEqual([]);
    expect(await runGit(repoRoot, ['worktree', 'list', '--porcelain'])).not.toContain(managedRoot);
  });

  it('rejects an option-like base ref before creating a worktree', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });

    await expect(
      service.create({ repoRoot, baseRef: '--help', branchName: 'codex/invalid-base' })
    ).rejects.toThrow('Invalid base ref.');
    await expect(service.list()).resolves.toEqual([]);
  });

  it('rolls back the worktree and new branch when registry persistence fails', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    await mkdir(path.join(managedRoot, 'registry.json'), { recursive: true });
    const service = new ManagedWorktreeService({ managedRoot });

    await expect(
      service.create({ repoRoot, baseRef: 'HEAD', branchName: 'codex/rollback' })
    ).rejects.toThrow();

    const worktreeList = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
    expect(worktreeList.match(/^worktree /gm)).toHaveLength(1);
    await expect(gitRefExists(repoRoot, 'refs/heads/codex/rollback')).resolves.toBe(false);
  });

  it('rolls back when a symlinked repository bucket escapes the managed root', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { temporaryRoot, repoRoot, managedRoot } = await createTemporaryRepository();
    await mkdir(managedRoot, { recursive: true });
    const gitCommonDir = await realpath(
      await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    );
    const repoKey = createHash('sha256').update(gitCommonDir).digest('hex').slice(0, 16);
    const escapedBucket = path.join(temporaryRoot, 'escaped-bucket');
    await mkdir(escapedBucket);
    await symlink(escapedBucket, path.join(managedRoot, repoKey), 'dir');
    const service = new ManagedWorktreeService({ managedRoot });

    await expect(
      service.create({ repoRoot, baseRef: 'HEAD', branchName: 'codex/symlink-escape' })
    ).rejects.toThrow('Generated worktree escaped the managed root.');
    expect(
      (await runGit(repoRoot, ['worktree', 'list', '--porcelain'])).match(/^worktree /gm)
    ).toHaveLength(1);
    await expect(gitRefExists(repoRoot, 'refs/heads/codex/symlink-escape')).resolves.toBe(false);
  });

  it('serializes concurrent creates without losing registry bindings', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });

    const bindings = await Promise.all([
      service.create({ repoRoot, baseRef: 'HEAD', branchName: 'codex/concurrent-one' }),
      service.create({ repoRoot, baseRef: 'HEAD', branchName: 'codex/concurrent-two' }),
    ]);

    const persisted = await service.list();
    expect(persisted.map((binding) => binding.id).sort()).toEqual(
      bindings.map((binding) => binding.id).sort()
    );
  });

  it('removes a clean managed worktree by binding id while preserving its branch', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/remove-clean',
    });

    await service.remove(binding.id);

    await expect(realpath(binding.worktreeRoot)).rejects.toThrow();
    await expect(service.list()).resolves.toEqual([]);
    await expect(gitRefExists(repoRoot, 'refs/heads/codex/remove-clean')).resolves.toBe(true);
  });

  it.each(['codex/rollback-untouched', 'team/rollback-untouched'])(
    'rolls back a new worktree and removes its untouched generated branch %s',
    async (branchName) => {
      const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
      const { repoRoot, managedRoot } = await createTemporaryRepository();
      const service = new ManagedWorktreeService({ managedRoot });
      const binding = await service.create({
        repoRoot,
        baseRef: 'HEAD',
        branchName,
      });

      await expect(service.rollbackCreation(binding.id)).resolves.toEqual({
        worktreeRemoved: true,
        branchRemoved: true,
      });
      await expect(realpath(binding.worktreeRoot)).rejects.toThrow();
      await expect(gitRefExists(repoRoot, `refs/heads/${branchName}`)).resolves.toBe(false);
      await expect(service.list()).resolves.toEqual([]);
    }
  );

  it.each([false, true])(
    'rolls back a new worktree but preserves a branch whose ref moved (reconcile: %s)',
    async (reconcile) => {
      const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
      const { repoRoot, managedRoot } = await createTemporaryRepository();
      const service = new ManagedWorktreeService({ managedRoot });
      const binding = await service.create({
        repoRoot,
        baseRef: 'HEAD',
        branchName: 'codex/rollback-moved',
      });
      const movedHead = await runGit(repoRoot, [
        'commit-tree',
        `${binding.head}^{tree}`,
        '-p',
        binding.head,
        '-m',
        'same tree moved ref',
      ]);
      await runGit(repoRoot, ['update-ref', 'refs/heads/codex/rollback-moved', movedHead]);
      expect(movedHead).not.toBe(binding.head);
      if (reconcile) await service.reconcile();

      await expect(service.rollbackCreation(binding.id)).resolves.toEqual({
        worktreeRemoved: true,
        branchRemoved: false,
      });
      await expect(realpath(binding.worktreeRoot)).rejects.toThrow();
      await expect(gitRefExists(repoRoot, 'refs/heads/codex/rollback-moved')).resolves.toBe(true);
    }
  );

  it.each([false, true])(
    'refuses rollback after switching to a branch not created by the service (reconcile: %s)',
    async (reconcile) => {
      const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
      const { repoRoot, managedRoot } = await createTemporaryRepository();
      const service = new ManagedWorktreeService({ managedRoot });
      const binding = await service.create({
        repoRoot,
        baseRef: 'HEAD',
        branchName: 'codex/rollback-original',
      });
      await runGit(binding.worktreeRoot, ['switch', '-c', 'codex/not-service-created']);
      if (reconcile) await service.reconcile();

      await expect(service.rollbackCreation(binding.id)).rejects.toThrow(
        'Generated branch mismatch.'
      );
      await expect(realpath(binding.worktreeRoot)).resolves.toBe(binding.worktreeRoot);
      await expect(gitRefExists(repoRoot, 'refs/heads/codex/rollback-original')).resolves.toBe(
        true
      );
      await expect(gitRefExists(repoRoot, 'refs/heads/codex/not-service-created')).resolves.toBe(
        true
      );
    }
  );

  it('refuses rollback when a binding names a branch created for another binding', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const first = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/rollback-source',
    });
    const second = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/rollback-target',
    });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ id: string; branch: string }>;
    };
    const firstEntry = registry.bindings.find((entry) => entry.id === first.id);
    if (!firstEntry) throw new Error('Expected first test binding.');
    firstEntry.branch = second.branch;
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(service.rollbackCreation(first.id)).rejects.toThrow('Generated branch mismatch.');
    await expect(realpath(first.worktreeRoot)).resolves.toBe(first.worktreeRoot);
    await expect(realpath(second.worktreeRoot)).resolves.toBe(second.worktreeRoot);
    await expect(gitRefExists(repoRoot, 'refs/heads/codex/rollback-source')).resolves.toBe(true);
    await expect(gitRefExists(repoRoot, 'refs/heads/codex/rollback-target')).resolves.toBe(true);
  });

  it('refuses branch rollback when this service instance did not create the binding', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const binding = await new ManagedWorktreeService({ managedRoot }).create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/rollback-restored',
    });
    const restored = new ManagedWorktreeService({ managedRoot });

    await expect(restored.rollbackCreation(binding.id)).rejects.toThrow(
      'Generated branch mismatch.'
    );
    await expect(realpath(binding.worktreeRoot)).resolves.toBe(binding.worktreeRoot);
    await expect(gitRefExists(repoRoot, 'refs/heads/codex/rollback-restored')).resolves.toBe(true);
    await expect(restored.list()).resolves.toEqual([binding]);
  });

  it('rejects a value that is not a managed binding id', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });

    await expect(service.remove('../../not-a-binding')).rejects.toThrow(
      'Invalid managed worktree binding id.'
    );
  });

  it('refuses an unknown binding id without touching Git', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const before = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);

    await expect(service.remove('00000000-0000-4000-8000-000000000000')).rejects.toThrow(
      'Unmanaged worktree binding.'
    );
    await expect(runGit(repoRoot, ['worktree', 'list', '--porcelain'])).resolves.toBe(before);
  });

  it('refuses to remove a dirty managed worktree', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/keep-dirty',
    });
    await writeFile(path.join(binding.worktreeRoot, 'dirty.txt'), 'do not delete\n', 'utf8');

    await expect(service.remove(binding.id)).rejects.toThrow(
      'Dirty managed worktree cannot be removed.'
    );
    await expect(realpath(binding.worktreeRoot)).resolves.toBe(binding.worktreeRoot);
    await expect(service.list()).resolves.toEqual([binding]);
  });

  it('refuses removal when the persisted Git common directory no longer matches', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const { repoRoot: otherRepoRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/common-dir-guard',
    });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ gitCommonDir: string }>;
    };
    registry.bindings[0].gitCommonDir = await realpath(
      await runGit(otherRepoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    );
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(service.remove(binding.id)).rejects.toThrow('Git common directory mismatch.');
    await expect(realpath(binding.worktreeRoot)).resolves.toBe(binding.worktreeRoot);
  });

  it('refuses removal when a corrupted binding points at the main worktree', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/main-guard',
    });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ worktreeRoot: string }>;
    };
    registry.bindings[0].worktreeRoot = await realpath(repoRoot);
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(service.remove(binding.id)).rejects.toThrow('Main worktree cannot be removed.');
    await expect(readFile(path.join(repoRoot, 'README.md'), 'utf8')).resolves.toBe('initial\n');
  });

  it('refuses removal when a corrupted binding points outside the managed root', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { temporaryRoot, repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/managed-original',
    });
    const externalRoot = path.join(temporaryRoot, 'external-worktree');
    await runGit(repoRoot, ['branch', 'codex/external-unmanaged']);
    await runGit(repoRoot, ['worktree', 'add', externalRoot, 'codex/external-unmanaged']);
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ worktreeRoot: string }>;
    };
    registry.bindings[0].worktreeRoot = await realpath(externalRoot);
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(service.remove(binding.id)).rejects.toThrow(
      'Worktree is outside the managed root.'
    );
    await expect(realpath(externalRoot)).resolves.toBe(await realpath(externalRoot));
  });

  it('refuses a symbolic-link binding instead of resolving it to another managed worktree', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const first = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/symlink-source',
    });
    const second = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/symlink-target',
    });
    const aliasPath = path.join(await realpath(managedRoot), 'worktree-alias');
    await symlink(second.worktreeRoot, aliasPath, 'dir');
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ id: string; worktreeRoot: string }>;
    };
    const firstEntry = registry.bindings.find((entry) => entry.id === first.id);
    if (!firstEntry) throw new Error('Expected first test binding.');
    firstEntry.worktreeRoot = aliasPath;
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(service.remove(first.id)).rejects.toThrow(
      'Managed worktree path cannot be a symbolic link.'
    );
    await expect(realpath(second.worktreeRoot)).resolves.toBe(second.worktreeRoot);
  });

  it('refuses a corrupted binding id that points at another managed worktree', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const first = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/binding-source',
    });
    const second = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/binding-target',
    });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ id: string; worktreeRoot: string }>;
    };
    const firstEntry = registry.bindings.find((entry) => entry.id === first.id);
    if (!firstEntry) throw new Error('Expected first test binding.');
    firstEntry.worktreeRoot = second.worktreeRoot;
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    await expect(service.remove(first.id)).rejects.toThrow(
      'Managed worktree binding path mismatch.'
    );
    await expect(realpath(second.worktreeRoot)).resolves.toBe(second.worktreeRoot);
  });

  it('reconciles a managed worktree to dirty and persists the state', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/reconcile-dirty',
    });
    await writeFile(path.join(binding.worktreeRoot, 'dirty.txt'), 'pending\n', 'utf8');

    await expect(service.reconcile()).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'dirty' }),
    ]);
    await expect(new ManagedWorktreeService({ managedRoot }).list()).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'dirty' }),
    ]);
  });

  it('reuses a short-lived reconcile snapshot and refreshes on an explicit reconcile', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/reconcile-snapshot',
    });

    await expect(service.reconcileSnapshot(1_000)).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'ready' }),
    ]);
    await writeFile(path.join(binding.worktreeRoot, 'dirty.txt'), 'pending\n', 'utf8');
    await expect(service.reconcileSnapshot(1_000)).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'ready' }),
    ]);
    await expect(service.reconcile()).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'dirty' }),
    ]);
  });

  it('reconciles a registry binding whose worktree disappeared to missing', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/reconcile-missing',
    });
    await runGit(repoRoot, ['worktree', 'remove', binding.worktreeRoot]);

    await expect(service.reconcile()).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'missing' }),
    ]);
  });

  it('finalizes only the exact missing managed binding after a partial removal', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/finalize-partial-removal',
    });
    await runGit(repoRoot, ['worktree', 'remove', binding.worktreeRoot]);

    await expect(
      service.finalizeMissingRemoval(binding.id, `${binding.worktreeRoot}-forged`)
    ).rejects.toThrow('Managed worktree binding path mismatch.');
    await expect(service.finalizeMissingRemoval(binding.id, binding.worktreeRoot)).resolves.toBe(
      undefined
    );
    await expect(service.list()).resolves.toEqual([]);
  });

  it('never prunes a registry binding while its managed path still exists', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/refuse-live-finalize',
    });

    await expect(service.finalizeMissingRemoval(binding.id, binding.worktreeRoot)).rejects.toThrow(
      'Managed worktree path still exists.'
    );
    await expect(service.list()).resolves.toEqual([binding]);
  });

  it('reconciles an existing path that is no longer the registered worktree to orphaned', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/reconcile-orphaned',
    });
    await runGit(repoRoot, ['worktree', 'remove', binding.worktreeRoot]);
    await mkdir(binding.worktreeRoot, { recursive: true });

    await expect(service.reconcile()).resolves.toEqual([
      expect.objectContaining({ id: binding.id, state: 'orphaned' }),
    ]);
  });

  it('reconciles a binding whose generated path identity changed to orphaned', async () => {
    const { ManagedWorktreeService } = await import('@electron/modules/worktree/service');
    const { repoRoot, managedRoot } = await createTemporaryRepository();
    const service = new ManagedWorktreeService({ managedRoot });
    const first = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/reconcile-binding-source',
    });
    const second = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'codex/reconcile-binding-target',
    });
    const registryPath = path.join(await realpath(managedRoot), 'registry.json');
    const registry = JSON.parse(await readFile(registryPath, 'utf8')) as {
      bindings: Array<{ id: string; worktreeRoot: string }>;
    };
    const firstEntry = registry.bindings.find((entry) => entry.id === first.id);
    if (!firstEntry) throw new Error('Expected first test binding.');
    firstEntry.worktreeRoot = second.worktreeRoot;
    await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    const reconciled = await service.reconcile();
    expect(reconciled.find((binding) => binding.id === first.id)?.state).toBe('orphaned');
    expect(reconciled.find((binding) => binding.id === second.id)?.state).toBe('ready');
  });
});
