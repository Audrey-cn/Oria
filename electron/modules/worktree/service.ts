import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  isPathWithinRoot,
  normalizePathForComparison,
  pathsReferToSameLocation,
} from '../../shared/path-identity';
import { ManagedWorktreeRegistry } from './registry';
import type {
  CreateManagedWorktreeRequest,
  OriaCoreManagedWorktreeOwner,
  OriaCoreManagedWorktreeProjectIdentity,
  ManagedWorktreeBinding,
  ManagedWorktreeServiceOptions,
} from './types';

const execFileAsync = promisify(execFile);
const BINDING_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_RECONCILE_SNAPSHOT_MAX_AGE_MS = 750;
const MAX_RECONCILE_SNAPSHOT_AGE_MS = 1_000;

async function runGit(repoRoot: string, args: string[]): Promise<string> {
  const config = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  const { stdout } = await execFileAsync('git', [...config, '-C', repoRoot, ...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30_000,
    windowsHide: true,
  });
  return stdout.trim();
}

async function canonicalGitPath(repoRoot: string, argument: string): Promise<string> {
  const output = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', argument]);
  return realpath(output);
}

function isStrictDescendant(parentPath: string, targetPath: string): boolean {
  return (
    !pathsReferToSameLocation(parentPath, targetPath) && isPathWithinRoot(parentPath, targetPath)
  );
}

function generatedWorktreeRoot(
  managedRoot: string,
  gitCommonDir: string,
  id: string,
  short = process.platform === 'win32'
): string {
  const repoIdentity = short ? normalizePathForComparison(gitCommonDir) : gitCommonDir;
  const hash = createHash('sha256').update(repoIdentity).digest('hex');
  return path.join(managedRoot, hash.slice(0, short ? 8 : 16), short ? id.slice(0, 8) : id);
}

function matchesGeneratedWorktreeRoot(
  worktreeRoot: string,
  managedRoot: string,
  gitCommonDir: string,
  id: string
): boolean {
  if (
    pathsReferToSameLocation(worktreeRoot, generatedWorktreeRoot(managedRoot, gitCommonDir, id))
  ) {
    return true;
  }
  // Existing Windows bindings can still use the original directory layout.
  return (
    process.platform === 'win32' &&
    pathsReferToSameLocation(
      worktreeRoot,
      generatedWorktreeRoot(managedRoot, gitCommonDir, id, false)
    )
  );
}

export class ManagedWorktreeService {
  private readonly managedRoot: string;
  // Registry reconciliation follows Git changes; rollback authority stays at creation.
  private readonly createdBindings = new Map<
    string,
    Pick<ManagedWorktreeBinding, 'repoRoot' | 'gitCommonDir' | 'worktreeRoot' | 'branch' | 'head'>
  >();
  private operationQueue: Promise<void> = Promise.resolve();
  private reconciledSnapshot?: {
    createdAt: number;
    operation: Promise<ManagedWorktreeBinding[]>;
  };
  private snapshotGeneration = 0;

  constructor(options: ManagedWorktreeServiceOptions) {
    this.managedRoot = path.resolve(options.managedRoot);
  }

  async create(request: CreateManagedWorktreeRequest): Promise<ManagedWorktreeBinding> {
    this.invalidateReconciledSnapshot();
    try {
      return await this.runExclusive(() => this.createExclusive(request));
    } finally {
      this.invalidateReconciledSnapshot();
    }
  }

  private async createExclusive(
    request: CreateManagedWorktreeRequest
  ): Promise<ManagedWorktreeBinding> {
    const repoRoot = await realpath(request.repoRoot);
    const topLevel = await canonicalGitPath(repoRoot, '--show-toplevel');
    if (!pathsReferToSameLocation(topLevel, repoRoot)) {
      throw new Error('repoRoot must be the Git worktree root.');
    }
    try {
      await runGit(repoRoot, ['check-ref-format', '--branch', request.branchName]);
    } catch {
      throw new Error('Invalid branch name.');
    }

    await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
    const managedRootStat = await lstat(this.managedRoot);
    if (!managedRootStat.isDirectory() || managedRootStat.isSymbolicLink()) {
      throw new Error('Managed worktree root must be a real directory.');
    }
    const managedRoot = await realpath(this.managedRoot);
    const registry = new ManagedWorktreeRegistry(managedRoot);
    const gitCommonDir = await canonicalGitPath(repoRoot, '--git-common-dir');
    if (
      !request.baseRef ||
      request.baseRef.startsWith('-') ||
      request.baseRef.length > 1024 ||
      /[\0\r\n]/.test(request.baseRef)
    ) {
      throw new Error('Invalid base ref.');
    }
    let baseHead: string;
    try {
      baseHead = await runGit(repoRoot, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${request.baseRef}^{commit}`,
      ]);
    } catch {
      throw new Error('Invalid base ref.');
    }
    const id = randomUUID();
    const worktreeRoot = generatedWorktreeRoot(managedRoot, gitCommonDir, id);
    if (
      process.platform === 'win32' &&
      (await registry.list()).some((binding) =>
        pathsReferToSameLocation(binding.worktreeRoot, worktreeRoot)
      )
    ) {
      throw new Error('Generated worktree path is already registered.');
    }
    await mkdir(path.dirname(worktreeRoot), { recursive: true, mode: 0o700 });
    let worktreeCreated = false;
    try {
      await runGit(repoRoot, ['worktree', 'add', '-b', request.branchName, worktreeRoot, baseHead]);
      worktreeCreated = true;

      const canonicalWorktreeRoot = await realpath(worktreeRoot);
      if (
        !pathsReferToSameLocation(canonicalWorktreeRoot, path.resolve(worktreeRoot)) ||
        !isStrictDescendant(managedRoot, canonicalWorktreeRoot)
      ) {
        throw new Error('Generated worktree escaped the managed root.');
      }
      const targetCommonDir = await canonicalGitPath(canonicalWorktreeRoot, '--git-common-dir');
      if (!pathsReferToSameLocation(targetCommonDir, gitCommonDir)) {
        throw new Error('Created worktree does not belong to the expected Git repository.');
      }
      const now = new Date().toISOString();
      const binding: ManagedWorktreeBinding = {
        id,
        repoRoot,
        gitCommonDir,
        worktreeRoot: canonicalWorktreeRoot,
        branch: request.branchName,
        baseRef: request.baseRef,
        baseHead,
        head: await runGit(canonicalWorktreeRoot, ['rev-parse', 'HEAD']),
        state: 'ready',
        createdAt: now,
        updatedAt: now,
      };
      await registry.add(binding);
      this.createdBindings.set(binding.id, {
        repoRoot: binding.repoRoot,
        gitCommonDir: binding.gitCommonDir,
        worktreeRoot: binding.worktreeRoot,
        branch: binding.branch,
        head: binding.head,
      });
      return binding;
    } catch (error) {
      if (worktreeCreated) {
        await runGit(repoRoot, ['worktree', 'remove', '--force', worktreeRoot]).catch(
          () => undefined
        );
        await runGit(repoRoot, ['branch', '-D', request.branchName]).catch(() => undefined);
      }
      throw error;
    }
  }

  async list(): Promise<ManagedWorktreeBinding[]> {
    await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
    const managedRoot = await realpath(this.managedRoot);
    return new ManagedWorktreeRegistry(managedRoot).list();
  }

  async bindOwner(
    bindingId: string,
    owner: OriaCoreManagedWorktreeOwner,
    project: OriaCoreManagedWorktreeProjectIdentity
  ): Promise<void> {
    if (!BINDING_ID_PATTERN.test(bindingId)) {
      throw new Error('Invalid managed worktree binding id.');
    }
    this.invalidateReconciledSnapshot();
    try {
      await this.runExclusive(async () => {
        await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
        const managedRoot = await realpath(this.managedRoot);
        await new ManagedWorktreeRegistry(managedRoot).bindOwner(bindingId, owner, project);
      });
    } finally {
      this.invalidateReconciledSnapshot();
    }
  }

  async rollbackCreation(
    bindingId: string
  ): Promise<{ worktreeRemoved: true; branchRemoved: boolean }> {
    if (!BINDING_ID_PATTERN.test(bindingId)) {
      throw new Error('Invalid managed worktree binding id.');
    }
    this.invalidateReconciledSnapshot();
    try {
      return await this.runExclusive(async () => {
        await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
        const managedRoot = await realpath(this.managedRoot);
        const registry = new ManagedWorktreeRegistry(managedRoot);
        const binding = (await registry.list()).find((candidate) => candidate.id === bindingId);
        if (!binding) throw new Error('Unmanaged worktree binding.');
        const created = this.createdBindings.get(bindingId);
        if (
          !created ||
          created.repoRoot !== binding.repoRoot ||
          created.gitCommonDir !== binding.gitCommonDir ||
          created.worktreeRoot !== binding.worktreeRoot ||
          created.branch !== binding.branch
        ) {
          throw new Error('Generated branch mismatch.');
        }
        await this.validateRemovableBinding(managedRoot, binding);
        const currentBranch = await runGit(binding.worktreeRoot, ['branch', '--show-current']);
        if (currentBranch !== created.branch) throw new Error('Generated branch mismatch.');
        const branchRef = `refs/heads/${created.branch}`;
        const registeredHead = await runGit(binding.repoRoot, [
          'rev-parse',
          '--verify',
          branchRef,
        ]).catch(() => '');
        await runGit(binding.repoRoot, ['worktree', 'remove', binding.worktreeRoot]);
        await registry.remove(bindingId);
        this.createdBindings.delete(bindingId);
        let branchRemoved = false;
        if (registeredHead === created.head) {
          branchRemoved = await runGit(binding.repoRoot, [
            'update-ref',
            '-d',
            branchRef,
            created.head,
          ])
            .then(() => true)
            .catch(() => false);
        }
        return { worktreeRemoved: true as const, branchRemoved };
      });
    } finally {
      this.invalidateReconciledSnapshot();
    }
  }

  async remove(bindingId: string): Promise<void> {
    if (!BINDING_ID_PATTERN.test(bindingId)) {
      throw new Error('Invalid managed worktree binding id.');
    }
    this.invalidateReconciledSnapshot();
    try {
      return await this.runExclusive(async () => {
        await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
        const managedRoot = await realpath(this.managedRoot);
        const registry = new ManagedWorktreeRegistry(managedRoot);
        const binding = (await registry.list()).find((candidate) => candidate.id === bindingId);
        if (!binding) throw new Error('Unmanaged worktree binding.');
        await this.validateRemovableBinding(managedRoot, binding);
        await runGit(binding.repoRoot, ['worktree', 'remove', binding.worktreeRoot]);
        await registry.remove(bindingId);
        this.createdBindings.delete(bindingId);
      });
    } finally {
      this.invalidateReconciledSnapshot();
    }
  }

  async finalizeMissingRemoval(bindingId: string, expectedWorktreeRoot: string): Promise<void> {
    if (!BINDING_ID_PATTERN.test(bindingId)) {
      throw new Error('Invalid managed worktree binding id.');
    }
    this.invalidateReconciledSnapshot();
    try {
      return await this.runExclusive(async () => {
        await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
        const managedRoot = await realpath(this.managedRoot);
        const registry = new ManagedWorktreeRegistry(managedRoot);
        const binding = (await registry.list()).find((candidate) => candidate.id === bindingId);
        if (!binding) return;

        const persistedRoot = path.resolve(binding.worktreeRoot);
        if (!pathsReferToSameLocation(persistedRoot, path.resolve(expectedWorktreeRoot))) {
          throw new Error('Managed worktree binding path mismatch.');
        }
        const persistedCommonDir = await realpath(binding.gitCommonDir);
        if (
          !matchesGeneratedWorktreeRoot(
            persistedRoot,
            managedRoot,
            persistedCommonDir,
            binding.id
          ) ||
          !isStrictDescendant(managedRoot, persistedRoot)
        ) {
          throw new Error('Managed worktree binding path mismatch.');
        }
        try {
          await lstat(persistedRoot);
          throw new Error('Managed worktree path still exists.');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        await registry.remove(bindingId);
        this.createdBindings.delete(bindingId);
      });
    } finally {
      this.invalidateReconciledSnapshot();
    }
  }

  async reconcile(): Promise<ManagedWorktreeBinding[]> {
    const generation = this.snapshotGeneration;
    const bindings = await this.runExclusive(() => this.reconcileExclusive());
    if (generation === this.snapshotGeneration) {
      this.reconciledSnapshot = {
        createdAt: Date.now(),
        operation: Promise.resolve(bindings),
      };
    }
    return bindings.map((binding) => ({ ...binding }));
  }

  async reconcileSnapshot(
    maxAgeMs = DEFAULT_RECONCILE_SNAPSHOT_MAX_AGE_MS
  ): Promise<ManagedWorktreeBinding[]> {
    const boundedMaxAge = Math.max(0, Math.min(maxAgeMs, MAX_RECONCILE_SNAPSHOT_AGE_MS));
    const snapshot = this.reconciledSnapshot;
    if (snapshot && Date.now() - snapshot.createdAt <= boundedMaxAge) {
      return (await snapshot.operation).map((binding) => ({ ...binding }));
    }

    const operation = this.runExclusive(() => this.reconcileExclusive());
    const nextSnapshot = { createdAt: Date.now(), operation };
    this.reconciledSnapshot = nextSnapshot;
    try {
      return (await operation).map((binding) => ({ ...binding }));
    } catch (error) {
      if (this.reconciledSnapshot === nextSnapshot) this.reconciledSnapshot = undefined;
      throw error;
    }
  }

  private async reconcileExclusive(): Promise<ManagedWorktreeBinding[]> {
    await mkdir(this.managedRoot, { recursive: true, mode: 0o700 });
    const managedRoot = await realpath(this.managedRoot);
    const registry = new ManagedWorktreeRegistry(managedRoot);
    const bindings = await registry.list();
    const reconciled = await Promise.all(
      bindings.map(async (binding) => {
        const updatedAt = new Date().toISOString();
        let worktreeStat;
        try {
          worktreeStat = await lstat(binding.worktreeRoot);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return {
              ...binding,
              state: 'missing' as const,
              updatedAt,
            };
          }
          throw error;
        }
        try {
          if (!worktreeStat.isDirectory() || worktreeStat.isSymbolicLink()) {
            throw new Error('Not a real worktree directory.');
          }
          const repoRoot = await realpath(binding.repoRoot);
          const worktreeRoot = await realpath(binding.worktreeRoot);
          if (
            pathsReferToSameLocation(repoRoot, worktreeRoot) ||
            !isStrictDescendant(managedRoot, worktreeRoot)
          ) {
            throw new Error('Worktree root is not managed.');
          }
          const persistedCommonDir = await realpath(binding.gitCommonDir);
          const repoCommonDir = await canonicalGitPath(repoRoot, '--git-common-dir');
          const worktreeCommonDir = await canonicalGitPath(worktreeRoot, '--git-common-dir');
          const topLevel = await canonicalGitPath(worktreeRoot, '--show-toplevel');
          if (
            !pathsReferToSameLocation(topLevel, worktreeRoot) ||
            !matchesGeneratedWorktreeRoot(
              worktreeRoot,
              managedRoot,
              persistedCommonDir,
              binding.id
            ) ||
            !pathsReferToSameLocation(persistedCommonDir, repoCommonDir) ||
            !pathsReferToSameLocation(persistedCommonDir, worktreeCommonDir)
          ) {
            throw new Error('Worktree identity mismatch.');
          }
          const status = await runGit(worktreeRoot, [
            'status',
            '--porcelain=v1',
            '--untracked-files=all',
          ]);
          return {
            ...binding,
            repoRoot,
            gitCommonDir: persistedCommonDir,
            worktreeRoot,
            state: status ? ('dirty' as const) : ('ready' as const),
            head: await runGit(worktreeRoot, ['rev-parse', 'HEAD']),
            branch: await runGit(worktreeRoot, ['branch', '--show-current']),
            updatedAt,
          };
        } catch {
          return { ...binding, state: 'orphaned' as const, updatedAt };
        }
      })
    );
    await registry.replace(reconciled);
    return reconciled;
  }

  private invalidateReconciledSnapshot(): void {
    this.snapshotGeneration += 1;
    this.reconciledSnapshot = undefined;
  }

  private async validateRemovableBinding(
    managedRoot: string,
    binding: ManagedWorktreeBinding
  ): Promise<void> {
    const worktreeStat = await lstat(binding.worktreeRoot);
    if (worktreeStat.isSymbolicLink()) {
      throw new Error('Managed worktree path cannot be a symbolic link.');
    }
    if (!worktreeStat.isDirectory()) throw new Error('Managed worktree path is not a directory.');
    const repoRoot = await realpath(binding.repoRoot);
    const worktreeRoot = await realpath(binding.worktreeRoot);
    if (pathsReferToSameLocation(worktreeRoot, repoRoot)) {
      throw new Error('Main worktree cannot be removed.');
    }
    if (!isStrictDescendant(managedRoot, worktreeRoot)) {
      throw new Error('Worktree is outside the managed root.');
    }
    const persistedCommonDir = await realpath(binding.gitCommonDir);
    const repoCommonDir = await canonicalGitPath(repoRoot, '--git-common-dir');
    const worktreeCommonDir = await canonicalGitPath(worktreeRoot, '--git-common-dir');
    if (
      !pathsReferToSameLocation(persistedCommonDir, repoCommonDir) ||
      !pathsReferToSameLocation(persistedCommonDir, worktreeCommonDir)
    ) {
      throw new Error('Git common directory mismatch.');
    }
    if (!matchesGeneratedWorktreeRoot(worktreeRoot, managedRoot, persistedCommonDir, binding.id)) {
      throw new Error('Managed worktree binding path mismatch.');
    }
    const status = await runGit(binding.worktreeRoot, [
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
    ]);
    if (status) throw new Error('Dirty managed worktree cannot be removed.');
  }

  private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.operationQueue;
    let release: () => void = () => undefined;
    this.operationQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
